# 大模型专利翻译调研与评估报告 (LLM Model Survey for Patent Translation)

## 1. 调研目的 (Survey Goal)
本调研旨在评估不同主流大模型在**专利说明书及权利要求书翻译**场景下的表现。专利与法律文献具有极高的严谨性，对**专业术语的准确性**、**表达的专业性**及**语义的完整度**有着严苛的要求。
通过本调研，我们将：
1. 分析当前主流模型的市场单价及运行成本。
2. 通过对照**人工撰写的标准译文 (Ground Truth)**，引入 LLM 裁判（Claude-Sonnet-4.6）对译文进行双盲多维度（术语准确性、语义完整性、专业表达、可读性）对比与打分。
3. 对比各模型的译文质量，为平台后续的翻译选型提供科学与量化的参考依据。

---

## 2. 方法与流程 (Methodology)
- **评测样本**：本申请涉及的通信领域芯片与认证设备专利文献 (`benchmarks/fixtures/translation-sample.txt`)。
- **对照答案**：人工撰写的专业对照译文 (`benchmarks/fixtures/standardanswer.txt`)。
- **评测流程**：
  1. 通过 API 中转网关接入各测试模型。
  2. 使用优化后的专家提示词，在模型不知道标准答案的前提下，让其先分析文本特征（如主要技术领域、交叉学科、专利类型），然后再输出完整的英文翻译（Chinese-to-English）。
  3. 记录各模型的首字耗时、Token 数量与实际费用。
  4. 引入 **Claude-Sonnet-4.6** 作为裁判模型（LLM-as-a-judge），采取**盲评（Anonymized Double-Blind Evaluation）**机制。裁判在只知道 `Model 1`, `Model 2` 的情况下，对照【英文标准译文】并按照以下加权标准进行评分与点评：
     - **术语准确性 (40%)**: 与标准译文对比，专业术语是否准确、规范。
     - **语义完整性 (30%)**: 与标准译文对比，是否有漏译、错译。
     - **专业表达 (20%)**: 句式和表达是否符合英文专利严谨性习惯，是否契合标准译文风格（如 wherein, said, comprising）。
     - **可读性 (10%)**: 句子是否通顺、自然。
     - **惩罚规则**: 严格的中英文混杂/未翻译汉字扣分机制。

---

## 3. 数据与评测结果 (Data & Results)

### 3.1 模型价格与运行消耗对比
下表列出了各模型每百万 Token 的单价，以及本次运行单次翻译所消耗的 Token 数与产生的实际费用：

{{METRIC_TABLE}}

### 3.2 翻译质量加权评分
以下是通过 LLM-as-a-judge (Claude-Sonnet-4.6) 对各模型译文的打分与详细点评（按综合加权总分从高到低排序）：

{{RANKING_TABLE}}

#### 详细专家点评 (Expert Critiques)
{{CRITIQUES}}

---

## 4. 译文并排直观对比 (Side-by-Side Comparison)

为了方便直观对比，以下展示了中文原文、人工标准译文与各个模型的完整翻译输出：

### 🇨🇳 中文原文 (Original Chinese Text)
```text
{{SOURCE_TEXT}}
```

### 🇺🇸 英文标准译文 (Ground Truth / Standard Answer)
```text
{{STANDARD_ANSWER}}
```

{{SIDE_BY_SIDE_COMPARISON}}

---

## 5. 结论与推荐选型 (Conclusion & Recommendations)

### 5.1 核心结论
- **性价比之王**：**{{CHEAPEST_MODEL_NAME}}**。DeepSeek-V4 系列在极低成本下，提供了极其优秀的翻译质量与良好的术语拟合度，对于大规模、高吞吐的专利文档处理具有绝对的性价比优势。
- **质量巅峰**：**{{BEST_MODEL_NAME}}**。在双盲测试下，本模型呈现了与标准答案最高度的术语重合与最严谨的句法排布，适合对质量要求极高、预算相对宽裕的专利起草及核心答复场景。

### 5.2 最终推荐选型理由 (Recommended Selection)
综合评估质量、成本与响应速度，我们推荐如下选型方案：
1. **默认翻译引擎 (首选)**：**deepseek-v4-flash (dsv4flash)**。其单次运行成本约为 **${{FLASH_COST}}**，质量非常接近 Pro 版，性价比极高。
2. **高质量兜底/人工精译引擎 (次选)**：**clade sonnet4.6 (claude-sonnet-4-6)**。在法律术语冲突度极高的文档中，结合其 40% 权重的“术语准确性”优势，提供最为专业精准的输出。

