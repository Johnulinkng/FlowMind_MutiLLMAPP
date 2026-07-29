import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const resultsDir = path.join(rootDir, "benchmarks", "results");

function parseArgs(values) {
  const args = {};
  for (let index = 0; index < values.length; index += 1) {
    const item = values[index];
    if (!item?.startsWith("--")) continue;
    const key = item.slice(2);
    const next = values[index + 1];
    if (!next || next.startsWith("--")) args[key] = "true";
    else {
      args[key] = next;
      index += 1;
    }
  }
  return args;
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: rootDir, stdio: "inherit", ...options });
    child.on("error", reject);
    child.on("exit", code => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
  });
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

async function sshRun({ host, user, key, command }) {
  await run("ssh", ["-i", key, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", `${user}@${host}`, command]);
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function standardDeviation(values) {
  if (values.length < 2) return null;
  const average = mean(values);
  return Math.sqrt(values.reduce((sum, value) => sum + ((value - average) ** 2), 0) / (values.length - 1));
}

function summarizeRuns(label, reports) {
  const scenarios = reports.map(report => report.scenarios.find(item => item.id === "translation")).filter(Boolean);
  const durations = scenarios.map(item => Number(item.durationMs || 0)).filter(value => value > 0);
  const extractionDurations = scenarios.flatMap(item => item.data?.uploadedDocuments || [])
    .map(document => Number(document.exactExtractionMs || 0)).filter(value => value > 0);
  const ocrRequests = scenarios.flatMap(item => item.data?.uploadedDocuments || [])
    .map(document => Number(document.exactExtractionAudit?.ocrRequestCount || 0));
  const ocrInputBytes = scenarios.flatMap(item => item.data?.uploadedDocuments || [])
    .map(document => Number(document.exactExtractionAudit?.ocrInputBytes || 0));
  const providerCalls = scenarios.map(item => Number(item.data?.providerUsage?.callCount || 0));
  const providerTokens = scenarios.map(item => Number(item.data?.providerUsage?.totalTokens || 0));
  const providerCosts = scenarios.map(item => Number(item.data?.providerUsage?.responseCost || 0));
  const reconciliationPassed = scenarios.every(item => item.data?.canvasAudit?.reconciliation?.status === "passed");
  return {
    label,
    samples: scenarios.length,
    conclusion: scenarios.length >= 3 ? "trend_only_compare_with_other_group" : "insufficient_samples",
    reconciliationPassed,
    totalDurationMs: { mean: mean(durations), standardDeviation: standardDeviation(durations), values: durations },
    exactExtractionMs: { mean: mean(extractionDurations), standardDeviation: standardDeviation(extractionDurations), values: extractionDurations },
    ocrRequestCount: { mean: mean(ocrRequests), values: ocrRequests },
    ocrInputBytes: { mean: mean(ocrInputBytes), values: ocrInputBytes },
    translationProviderCallCount: { mean: mean(providerCalls), values: providerCalls },
    translationProviderTotalTokens: { mean: mean(providerTokens), values: providerTokens },
    translationProviderResponseCost: { mean: mean(providerCosts), values: providerCosts },
  };
}

async function runBenchmark({ args, scenario, attachments, output, freshExtraction }) {
  const commandArgs = [
    path.join(rootDir, "scripts", "benchmark-flowmind.mjs"),
    "--no-docker-up",
    "--scenarios", scenario,
    "--api-base-url", args["api-base-url"],
    "--attachments", attachments,
    "--output", output,
    "--stream-timeout-ms", args["stream-timeout-ms"] || "1800000",
    ...(freshExtraction ? ["--fresh-extraction"] : []),
  ];
  await run(process.execPath, commandArgs, {
    env: {
      ...process.env,
      FLOWMIND_BENCH_IDENTIFIER: args.identifier || process.env.FLOWMIND_BENCH_IDENTIFIER,
      FLOWMIND_BENCH_PASSWORD: args.password || process.env.FLOWMIND_BENCH_PASSWORD,
    },
  });
  return JSON.parse(await fs.readFile(output, "utf8"));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  args["api-base-url"] ||= process.env.FLOWMIND_BENCH_API_BASE_URL || "https://test.flowmind.love";
  const translationFile = args["translation-file"];
  const structureFiles = args["structure-files"];
  if (!translationFile || !structureFiles) {
    throw new Error("Pass --translation-file and --structure-files with 2-3 comma-separated templates.");
  }
  if (!(args.identifier || process.env.FLOWMIND_BENCH_IDENTIFIER) || !(args.password || process.env.FLOWMIND_BENCH_PASSWORD)) {
    throw new Error("Set benchmark login credentials through args or FLOWMIND_BENCH_* environment variables.");
  }

  const ssh = {
    host: args["ssh-host"] || "47.237.195.61",
    user: args["ssh-user"] || "root",
    key: args["ssh-key"],
  };
  const remoteDir = args["remote-dir"] || "/root/FlowMind";
  if (args.deploy === "true") {
    if (!ssh.key) throw new Error("--deploy requires --ssh-key.");
    const deployCommand = [
      `cd ${shellQuote(remoteDir)}`,
      "git fetch origin dev",
      "git pull --ff-only origin dev",
      "cd deploy",
      "docker compose down",
      "docker system prune -f",
      "docker compose up -d --build web",
      "sleep 30",
      "docker compose up -d --build agent-orchestrator",
      "sleep 30",
      "docker compose up -d --build api-gateway",
      "sleep 30",
      "docker compose ps",
    ].join(" && ");
    await sshRun({ ...ssh, command: `bash -lc ${shellQuote(deployCommand)}` });
  }

  await fs.mkdir(resultsDir, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const structureOutput = path.join(resultsDir, `acceptance-${stamp}-structure.json`);
  const structureReport = await runBenchmark({
    args,
    scenario: "structure",
    attachments: structureFiles,
    output: structureOutput,
    freshExtraction: false,
  });

  const repeats = Math.max(1, Number(args.repeats || 3));
  const budgets = String(args["thinking-budgets"] || "current").split(",").map(value => value.trim()).filter(Boolean);
  const groups = [];
  for (const budget of budgets) {
    if (budget !== "current") {
      if (!ssh.key) throw new Error("Changing thinking budget requires --ssh-key.");
      const envValue = budget === "auto" ? "auto" : budget;
      const recreate = `cd ${shellQuote(remoteDir)}/deploy && GEMINI_OCR_THINKING_BUDGET=${shellQuote(envValue)} docker compose up -d --force-recreate api-gateway && sleep 30 && docker compose ps api-gateway`;
      await sshRun({ ...ssh, command: `bash -lc ${shellQuote(recreate)}` });
    }
    const reports = [];
    for (let runIndex = 0; runIndex < repeats; runIndex += 1) {
      const output = path.join(resultsDir, `acceptance-${stamp}-${budget}-run-${runIndex + 1}.json`);
      reports.push(await runBenchmark({
        args,
        scenario: "translation",
        attachments: translationFile,
        output,
        freshExtraction: true,
      }));
    }
    groups.push(summarizeRuns(budget, reports));
  }

  const aggregate = {
    generatedAt: new Date().toISOString(),
    apiBaseUrl: args["api-base-url"],
    structureReport: structureOutput,
    structurePassed: structureReport.summary.failed === 0,
    thinkingComparison: groups,
    validForThinkingAttribution: groups.length >= 2 && groups.every(group => group.samples >= 3),
  };
  const aggregatePath = path.join(resultsDir, `acceptance-${stamp}-summary.json`);
  await fs.writeFile(aggregatePath, JSON.stringify(aggregate, null, 2), "utf8");
  console.log(`Acceptance summary written to: ${aggregatePath}`);
  if (!aggregate.structurePassed || groups.some(group => !group.reconciliationPassed)) process.exitCode = 1;
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
