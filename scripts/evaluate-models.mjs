import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(THIS_DIR, "..");
const FIXTURE_PATH = path.join(ROOT_DIR, "benchmarks", "fixtures", "translation-sample.txt");
const REPORT_OUTPUT_PATH = path.join(ROOT_DIR, "artifacts", "model_survey_report.md");
const TEMPLATE_PATH = path.join(ROOT_DIR, "benchmarks", "fixtures", "report-template.md");

const API_KEY = process.env.NOVAI_API_KEY?.trim();
if (!API_KEY) {
  throw new Error("NOVAI_API_KEY is required to run the model evaluation script.");
}
const API_BASE = "https://us.novaiapi.com/v1";

const MODELS = [
  { name: "dsv4", id: "deepseek-v4-pro", provider: "deepseek", inputPrice: 0.435, outputPrice: 0.870 },
  { name: "dsv4flash", id: "deepseek-v4-flash", provider: "deepseek", inputPrice: 0.140, outputPrice: 0.280 },
  { name: "gpt5.4mini(中转站)", id: "gpt-5.4", provider: "openai", inputPrice: 0.750, outputPrice: 4.500 },
  { name: "gemini3.5flash(中转站)", id: "gemini-3.5-flash", provider: "google", inputPrice: 1.500, outputPrice: 9.000 },
  { name: "clade sonnet4.6（中转站）", id: "claude-sonnet-4-6", provider: "anthropic", inputPrice: 3.000, outputPrice: 15.000 }
];

async function callChatCompletion(modelId, systemPrompt, userPrompt) {
  const url = `${API_BASE}/chat/completions`;
  const body = {
    model: modelId,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt }
    ],
    temperature: 0.3
  };

  const startedAt = Date.now();
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${API_KEY}`
    },
    body: JSON.stringify(body)
  });

  const durationMs = Date.now() - startedAt;

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`API error (${response.status}): ${text}`);
  }

  const json = await response.json();
  const text = json.choices?.[0]?.message?.content || "";
  const usage = json.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

  return {
    text: text.trim(),
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens || (usage.prompt_tokens + usage.completion_tokens),
    durationMs
  };
}

const STANDARD_ANSWER_PATH = path.join(ROOT_DIR, "benchmarks", "fixtures", "standardanswer.txt");

async function runEvaluation() {
  console.log(`Loading source document from: ${FIXTURE_PATH}`);
  if (!fs.existsSync(FIXTURE_PATH)) {
    throw new Error(`Fixture file not found at ${FIXTURE_PATH}`);
  }
  const sourceText = await fsp.readFile(FIXTURE_PATH, "utf8");
  console.log(`Source Text:\n${sourceText}\n------------------------\n`);

  console.log(`Loading standard answer from: ${STANDARD_ANSWER_PATH}`);
  if (!fs.existsSync(STANDARD_ANSWER_PATH)) {
    throw new Error(`Standard answer file not found at ${STANDARD_ANSWER_PATH}`);
  }
  const standardAnswer = await fsp.readFile(STANDARD_ANSWER_PATH, "utf8");

  const results = [];

  for (const model of MODELS) {
    console.log(`Running translation for: ${model.name} (${model.id})...`);
    try {
      const translationResult = await callChatCompletion(
        model.id,
        `你是一位资深专利翻译专家，拥有 15 年以上专利文献翻译经验，精通通信、计算机、机械、电子、化学、生物医药等多个技术领域。你同时熟悉中国国家知识产权局（CNIPA）、美国专利商标局（USPTO）、欧洲专利局（EPO）和世界知识产权组织（WIPO）的专利撰写规范与术语标准。在开始翻译前，先分析文本，明确：
1. 该专利所属的主要技术领域（如：5G 通信、深度学习、半导体制造、机械传动等）
2. 涉及的次要领域或交叉学科
3. 专利类型（发明专利 / 实用新型 / 外观设计）等`,
        `请分析以下中文专利文献并完整翻译成英文，保持术语一致与段落结构。请先以英文或中文输出你的文本特征分析（技术领域、次要领域、专利类型），然后输出完整的英文译文。注意，译文必须是纯英文，不得夹杂任何中文或未翻译的中文短语。\n\n[待翻译内容]:\n${sourceText}`
      );
      
      const cost = ((translationResult.promptTokens * model.inputPrice) + (translationResult.completionTokens * model.outputPrice)) / 1000000;

      results.push({
        ...model,
        translation: translationResult.text,
        promptTokens: translationResult.promptTokens,
        completionTokens: translationResult.completionTokens,
        totalTokens: translationResult.totalTokens,
        durationMs: translationResult.durationMs,
        costUSD: cost
      });
      console.log(`Completed ${model.name}. Latency: ${translationResult.durationMs}ms, Tokens: ${translationResult.totalTokens}, Cost: $${cost.toFixed(6)}`);
    } catch (err) {
      console.error(`Failed to run ${model.name}:`, err.message);
      results.push({
        ...model,
        error: err.message
      });
    }
  }

  // filter out failed runs for judge
  const validTranslations = results.filter(r => !r.error);

  console.log("\nPerforming double-blind preparation for the judge...");
  // Create anonymous mapping to eliminate judge bias
  const shuffledTranslations = [...validTranslations].sort(() => Math.random() - 0.5);
  const anonymousMapping = {}; // key: anonymous name (e.g. model_1), value: real model name
  shuffledTranslations.forEach((item, index) => {
    anonymousMapping[`model_${index + 1}`] = item.name;
  });

  const judgePromptTranslations = shuffledTranslations.map((m, index) => {
    return `--- Model_${index + 1} --- \n${m.translation}`;
  }).join("\n\n");

  console.log("\nCalling LLM-as-a-Judge (Claude-Sonnet-4.6) to evaluate translations...");
  const judgePrompt = `你是一个专业的专利翻译评审专家。请对照【英文标准译文】，评估以下各匿名模型将一段中文专利文献翻译为英文的翻译质量。

【中文原文】:
${sourceText}

【英文标准译文】:
${standardAnswer}

【各模型英文翻译（已做双盲匿名化处理，评测时请保持绝对客观中立）】:
${judgePromptTranslations}

请对照标准译文，对以上各模型的翻译分别进行评分。
对于每个模型，请从以下四个维度打分（每个维度打 0 到 10 分，可以保留一位小数）：
1. 术语准确性 (terminology): 与标准译文对比，专利/法律场景的专业术语、名词是否翻译得准确、规范？（权重 40%）
2. 语义完整性 (completeness): 与标准译文对比，语义是否完整，是否有漏译、错译？（权重 30%）
3. 专业表达 (professionalism): 句式和表达是否符合英文专利文本的严谨性与习惯（如合适地使用 wherein, comprising, said 等）？是否契合标准译文的专业表达风格？（权重 20%）
4. 可读性 (readability): 译文是否通顺，语言是否地道自然，逻辑是否清晰？（权重 10%）

【重要评审扣分规则】:
请特别注意审查英文译文中是否存在中英文混杂、保留未翻译中文词汇（例如汉语拼音、汉字）、或一半中文一半英文的代码切换现象。
如果发现任何译文中夹杂了未翻译的中文（例如中文汉字词汇或括号里保留中文注释），在“语义完整性” (completeness) 和“专业表达” (professionalism) 维度必须予以严厉扣分扣至 6.0 分以下（包含 6.0 分），且必须在 "critique" 评价中明确指出这一翻译质量缺陷，说明其具体的中英文混杂错误和保留汉字内容。

请输出格式为标准的 JSON 对象，且仅输出 JSON 格式（不要包含任何 markdown 块或解释性文字），结构如下：
{
  "evaluations": {
    "model_1": {
      "terminology": 8.5,
      "completeness": 9.0,
      "professionalism": 8.0,
      "readability": 8.5,
      "critique": "在此写详细点评，重点分析该模型与英文标准译文对比的优缺点及术语契合度..."
    }
  }
}
`;

  let evaluations = {};
  try {
    const judgeResult = await callChatCompletion("claude-sonnet-4-6", "You are an objective judge evaluating translation quality.", judgePrompt);
    let cleanJson = judgeResult.text.trim();
    if (cleanJson.startsWith("```json")) {
      cleanJson = cleanJson.slice(7);
    }
    if (cleanJson.endsWith("```")) {
      cleanJson = cleanJson.slice(0, -3);
    }
    const parsed = JSON.parse(cleanJson.trim()).evaluations;
    // Map anonymous model name back to actual model name
    for (const [anonKey, evalData] of Object.entries(parsed)) {
      const realName = anonymousMapping[anonKey.toLowerCase()];
      if (realName) {
        evaluations[realName] = evalData;
      }
    }
    console.log("Judge evaluation parsed and de-anonymized successfully.");
  } catch (err) {
    console.error("Failed to parse judge evaluations:", err.message);
  }

  // Compute weighted scores
  for (const res of results) {
    const evalData = evaluations[res.name];
    if (evalData) {
      res.eval = evalData;
      res.weightedScore = (
        (evalData.terminology * 0.4) +
        (evalData.completeness * 0.3) +
        (evalData.professionalism * 0.2) +
        (evalData.readability * 0.1)
      );
    } else {
      res.weightedScore = 0;
    }
  }

  // Generate Report
  console.log(`Generating Markdown report at: ${REPORT_OUTPUT_PATH}`);
  const templateContent = await fsp.readFile(TEMPLATE_PATH, "utf8");
  const reportMd = generateReportMarkdown(sourceText, standardAnswer, results, templateContent);
  await fsp.mkdir(path.dirname(REPORT_OUTPUT_PATH), { recursive: true });
  await fsp.writeFile(REPORT_OUTPUT_PATH, reportMd, "utf8");
  await fsp.writeFile(path.join(ROOT_DIR, "model_survey_report.md"), reportMd, "utf8");
  await fsp.writeFile(path.join(ROOT_DIR, "evaluation_results.json"), JSON.stringify(results, null, 2), "utf8");
  console.log("Evaluation complete. Report generated successfully.");
}

function generateReportMarkdown(sourceText, standardAnswer, results, templateContent) {
  const validResults = results.filter(r => !r.error);
  // Sort by weighted score descending
  const sortedResults = [...validResults].sort((a, b) => b.weightedScore - a.weightedScore);

  // 1. Generate METRIC_TABLE
  const metricTable = [
    `| 模型名称 | 中转 API ID | 输入单价 ($/M) | 输出单价 ($/M) | 耗时 (ms) | 输入 Token | 输出 Token | 总 Token | 运行费用 (USD) |`,
    `| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |`,
    ...results.map(r => {
      if (r.error) {
        return `| **${r.name}** | \`${r.id}\` | $${r.inputPrice.toFixed(3)} | $${r.outputPrice.toFixed(3)} | *失败* | - | - | - | *Error: ${r.error}* |`;
      }
      return `| **${r.name}** | \`${r.id}\` | $${r.inputPrice.toFixed(3)} | $${r.outputPrice.toFixed(3)} | ${r.durationMs} | ${r.promptTokens} | ${r.completionTokens} | ${r.totalTokens} | $${r.costUSD.toFixed(6)} |`;
    })
  ].join("\n");

  // 2. Generate RANKING_TABLE
  const rankingTable = [
    `| 排名 | 模型名称 | 术语准确性 (40%) | 语义完整性 (30%) | 专业表达 (20%) | 可读性 (10%) | 综合加权总分 |`,
    `| :---: | :--- | :---: | :---: | :---: | :---: | :---: |`,
    ...sortedResults.map((r, idx) => {
      const ev = r.eval || { terminology: 0, completeness: 0, professionalism: 0, readability: 0 };
      return `| ${idx + 1} | **${r.name}** | ${ev.terminology.toFixed(1)} | ${ev.completeness.toFixed(1)} | ${ev.professionalism.toFixed(1)} | ${ev.readability.toFixed(1)} | **${r.weightedScore.toFixed(2)}** |`;
    })
  ].join("\n");

  // 3. Generate CRITIQUES
  const critiques = sortedResults.map(r => {
    const ev = r.eval || { critique: "无点评数据" };
    return `##### 🌟 **${r.name}** (${r.id})
- **加权总分**: ${r.weightedScore.toFixed(2)}
- **点评**: ${ev.critique}`;
  }).join("\n\n");

  // 4. Generate SIDE_BY_SIDE_COMPARISON
  const sideBySide = validResults.map(r => `### 🇺🇸 ${r.name} 翻译 (\`${r.id}\`)
\`\`\`text
${r.translation}
\`\`\``).join("\n\n");

  // 5. Extract variables
  const cheapestModel = sortedResults.find(r => r.id.includes("deepseek"))?.name || "DeepSeek 系列";
  const bestModel = sortedResults[0]?.name || "Claude Sonnet";
  const flashCost = (sortedResults.find(r => r.id === "deepseek-v4-flash")?.costUSD || 0.00001).toFixed(6);

  // Replace placeholders in templateContent
  let output = templateContent;
  output = output.replace("{{METRIC_TABLE}}", metricTable);
  output = output.replace("{{RANKING_TABLE}}", rankingTable);
  output = output.replace("{{CRITIQUES}}", critiques);
  output = output.replace("{{SOURCE_TEXT}}", sourceText);
  output = output.replace("{{STANDARD_ANSWER}}", standardAnswer);
  output = output.replace("{{SIDE_BY_SIDE_COMPARISON}}", sideBySide);
  output = output.replace("{{CHEAPEST_MODEL_NAME}}", cheapestModel);
  output = output.replace("{{BEST_MODEL_NAME}}", bestModel);
  output = output.replace("{{FLASH_COST}}", flashCost);

  return output;
}

runEvaluation().catch(err => {
  console.error("Fatal error running evaluation:", err);
  process.exit(1);
});
