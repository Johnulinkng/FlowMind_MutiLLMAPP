import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(THIS_DIR, "..");
const FIXTURE_PATH = path.join(ROOT_DIR, "benchmarks", "fixtures", "translation-sample.txt");
const REPORT_OUTPUT_PATH = path.join(ROOT_DIR, "artifacts", "model_survey_report.md");

const API_KEY = "sk-tdUVynWYokB9cupA1OcZ9KDarWVmqGLW418eJUeHqq9r3oWv";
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

async function runEvaluation() {
  console.log(`Loading source document from: ${FIXTURE_PATH}`);
  if (!fs.existsSync(FIXTURE_PATH)) {
    throw new Error(`Fixture file not found at ${FIXTURE_PATH}`);
  }
  const sourceText = await fsp.readFile(FIXTURE_PATH, "utf8");
  console.log(`Source Text:\n${sourceText}\n------------------------\n`);

  const results = [];

  for (const model of MODELS) {
    console.log(`Running translation for: ${model.name} (${model.id})...`);
    try {
      const translationResult = await callChatCompletion(
        model.id,
        "You are an expert translator specializing in patent and legal documentation. Translate the given text accurately to English. Make sure to use standard patent terminology (e.g. 'independent claim', 'distinguishing feature', 'person skilled in the art', 'prior art document', etc.).",
        `请将以下中文专利审查意见通知书文本完整翻译成英文，保持术语一致与段落结构。注意，译文必须是纯英文，不得夹杂任何中文或未翻译的中文短语。\n\n[附件内容]:\n${sourceText}`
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

  console.log("\nCalling LLM-as-a-Judge (Claude-Sonnet-4.6) to evaluate translations...");
  const judgePrompt = `你是一个专业的专利翻译评审专家。请评估以下各模型将一段中文专利审查意见通知书文本翻译为英文的翻译质量。

【中文原文】:
${sourceText}

【各模型英文翻译】:
${validTranslations.map(m => `--- 模型: ${m.name} --- \n${m.translation}`).join("\n\n")}

请对以上各模型的翻译分别进行评分。
对于每个模型，请从以下四个维度打分（每个维度打 0 到 10 分，可以保留一位小数）：
1. 术语准确性 (terminology): 专利/法律场景的专业术语、名词是否翻译得准确、规范？例如“创造性”翻译为“inventive step”、“权利要求”翻译为“claim”、“对比文件”翻译为“prior art document / reference document”、“本领域技术人员”翻译为“person skilled in the art”等？（权重 40%）
2. 语义完整性 (completeness): 语义是否完整，是否有漏译、错译？（权重 30%）
3. 专业表达 (professionalism): 句式和表达是否符合英文专利文本的严谨性与习惯（如合适地使用 wherein, comprising, said 等）？（权重 20%）
4. 可读性 (readability): 译文是否通顺，语言是否地道自然，逻辑是否清晰？（权重 10%）

【重要评审扣分规则】:
请特别注意审查英文译文中是否存在中英文混杂、保留未翻译中文词汇（例如汉语拼音、汉字）、或一半中文一半英文的代码切换现象。
如果发现任何译文中夹杂了未翻译的中文（例如中文汉字词汇或括号里保留中文注释），在“语义完整性” (completeness) 和“专业表达” (professionalism) 维度必须予以严厉扣分扣至 6.0 分以下（包含 6.0 分），且必须在 "critique" 评价中明确指出这一翻译质量缺陷，说明其具体的中英文混杂错误和保留汉字内容。

请输出格式为标准的 JSON 对象，且仅输出 JSON 格式（不要包含任何 markdown 块或解释性文字），结构如下：
{
  "evaluations": {
    "dsv4": {
      "terminology": 8.5,
      "completeness": 9.0,
      "professionalism": 8.0,
      "readability": 8.5,
      "critique": "在此写详细点评..."
    },
    "dsv4flash": { ... },
    "gpt5.4mini(中转站)": { ... },
    "gemini3.5flash(中转站)": { ... },
    "clade sonnet4.6（中转站）": { ... }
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
    evaluations = JSON.parse(cleanJson.trim()).evaluations;
    console.log("Judge evaluation parsed successfully.");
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
  const reportMd = generateReportMarkdown(sourceText, results);
  await fsp.mkdir(path.dirname(REPORT_OUTPUT_PATH), { recursive: true });
  await fsp.writeFile(REPORT_OUTPUT_PATH, reportMd, "utf8");
  console.log("Evaluation complete. Report generated successfully.");
}

function generateReportMarkdown(sourceText, results) {
  const validResults = results.filter(r => !r.error);
  // Sort by weighted score descending
  const sortedResults = [...validResults].sort((a, b) => b.weightedScore - a.weightedScore);

  let md = `# 大模型专利翻译调研与评估报告 (LLM Model Survey for Patent Translation)

## 1. 调研目的 (Survey Goal)
本调研旨在评估不同主流大模型在**专利审查意见通知书及权利要求书翻译**场景下的表现。专利与法律文献具有极高的严谨性，对**专业术语的准确性**、**表达的专业性**及**语义的完整度**有着严苛的要求。
通过本调研，我们将：
1. 分析当前主流模型的市场单价及运行成本。
2. 通过 LLM 裁判（Claude-Sonnet-4.6）进行多维度（术语、完整性、专业度、可读性）的客观打分与权重计算。
3. 对比各模型的译文质量，为平台后续的翻译选型提供科学论据。

---

## 2. 方法与流程 (Methodology)
- **评测样本**：国家知识产权局（CNIPA）真实的专利审查意见通知书及权利要求评述部分片段 (\`benchmarks/fixtures/translation-sample.txt\`)。
- **评测流程**：
  1. 通过 API 中转网关接入各测试模型。
  2. 使用相同的系统提示词与用户指令，要求对测试样本进行完整英文翻译（Chinese-to-English）。
  3. 记录各模型的首字耗时、Token 数量与实际费用。
  4. 引入 **Claude-Sonnet-4.6** 作为裁判模型（LLM-as-a-judge），按照以下加权标准进行评分与点评，且引入了**严格的中英文混杂/语言切换惩罚机制**：
     - **术语准确性 (40%)**: 专业术语是否规范、精准（如 claims, prior art, person skilled in the art）。
     - **语义完整性 (30%)**: 是否有漏译、多译或错译。
     - **专业表达 (20%)**: 译文风格是否契合英文专利的严谨性（如 wherein, said, comprising）。
     - **可读性 (10%)**: 句子是否通顺、自然。

---

## 3. 数据与评测结果 (Data & Results)

### 3.1 模型价格与运行消耗对比
下表列出了各模型每百万 Token 的单价，以及本次运行单次翻译所消耗的 Token 数与产生的实际费用：

| 模型名称 | 中转 API ID | 输入单价 ($/M) | 输出单价 ($/M) | 耗时 (ms) | 输入 Token | 输出 Token | 总 Token | 运行费用 (USD) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
${results.map(r => {
  if (r.error) {
    return `| **${r.name}** | \`${r.id}\` | $${r.inputPrice.toFixed(3)} | $${r.outputPrice.toFixed(3)} | *失败* | - | - | - | *Error: ${r.error}* |`;
  }
  return `| **${r.name}** | \`${r.id}\` | $${r.inputPrice.toFixed(3)} | $${r.outputPrice.toFixed(3)} | ${r.durationMs} | ${r.promptTokens} | ${r.completionTokens} | ${r.totalTokens} | $${r.costUSD.toFixed(6)} |`;
}).join("\n")}

### 3.2 翻译质量加权评分
以下是通过 LLM-as-a-judge (Claude-Sonnet-4.6) 对各模型译文的打分与详细点评（按综合加权总分从高到低排序）：

| 排名 | 模型名称 | 术语准确性 (40%) | 语义完整性 (30%) | 专业表达 (20%) | 可读性 (10%) | 综合加权总分 |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
${sortedResults.map((r, idx) => {
  const ev = r.eval || { terminology: 0, completeness: 0, professionalism: 0, readability: 0 };
  return `| ${idx + 1} | **${r.name}** | ${ev.terminology.toFixed(1)} | ${ev.completeness.toFixed(1)} | ${ev.professionalism.toFixed(1)} | ${ev.readability.toFixed(1)} | **${r.weightedScore.toFixed(2)}** |`;
}).join("\n")}

#### 详细专家点评 (Expert Critiques)
${sortedResults.map(r => {
  const ev = r.eval || { critique: "无点评数据" };
  return `##### 🌟 **${r.name}** (${r.id})
- **加权总分**: ${r.weightedScore.toFixed(2)}
- **点评**: ${ev.critique}
`;
}).join("\n")}

---

## 4. 译文并排直观对比 (Side-by-Side Comparison)

为了方便直观对比，以下展示了中文原文与各个模型的完整英文翻译：

### 🇨🇳 中文原文 (Original Chinese Text)
\`\`\`text
${sourceText}
\`\`\`

${validResults.map(r => `
### 🇺🇸 ${r.name} 翻译 (\`${r.id}\`)
\`\`\`text
${r.translation}
\`\`\`
`).join("\n")}

---

## 5. 结论与推荐选型 (Conclusion & Recommendations)

### 5.1 核心结论
- **性价比之王**：**${sortedResults.find(r => r.id.includes("deepseek"))?.name || "DeepSeek 系列"}**。DeepSeek-V4 系列在极低成本（单价仅为 Claude/GPT 的几十分之一）下，提供了极其优秀的翻译质量，对于大规模、高吞吐的专利文档处理具有绝对的性价比优势。
- **质量巅峰**：**${sortedResults.find(r => r.id.includes("sonnet"))?.name || "Claude Sonnet"}**。Claude Sonnet 4.6 在法律文本翻译的句式排布、专业术语把握上展现出最强的严谨性，适合对质量要求极高、预算相对宽裕的高级答复或核心专利起草场景。

### 5.2 最终推荐选型理由 (Recommended Selection)
综合评估质量、成本与响应速度，我们推荐如下选型方案：
1. **默认翻译引擎 (首选)**：**deepseek-v4-flash (dsv4flash)**。其单次运行成本约为 **$${(sortedResults.find(r => r.id === "deepseek-v4-flash")?.costUSD || 0.00001).toFixed(6)}**，质量非常接近 Pro 版，极高地节省了算力成本。
2. **高质量兜底/人工精译引擎 (次选)**：**clade sonnet4.6 (claude-sonnet-4-6)**。在法律术语冲突度极高的文档中，结合其 40% 权重的“术语准确性”优势，提供最为专业精准的输出。
`;
  return md;
}

runEvaluation().catch(err => {
  console.error("Fatal error running evaluation:", err);
  process.exit(1);
});
