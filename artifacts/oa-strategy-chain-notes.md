# OA Strategy / Draft Chain Notes

## 2026-07-06 Patch 后状态

本次已按“内容信号驱动策略判断”的方向完成局部修正：

- `legal-stream.ts` 已去掉 `hasSupport && oaRound <= 2` 的双 prompt 硬路由，统一调用 `buildOaStrategyPlannerPrompt(...)`。
- `prompts.ts` 的 Step 2 预分析 schema 已新增 `claim_spec_gap`，用于显式承载“说明书中有更精确区别特征表述，但权利要求未覆盖”的信号。
- `prompts.ts` 的 planner 已合并为一套，明确说明澄清式修改取决于 `spec_support`、`missing_subject`、`mischaracterized_terms`、`claim_spec_gap` 等内容信号；`oa_round >= 3` 只影响 `risk` 文案，不再隐藏选项。
- `unit.spec.ts` 已删除“OA3 即禁止澄清式修改”的测试方向，改为保护两个 case：OA3 但强支撑时仍显示澄清式修改；OA1 但无支撑时不强行生成澄清选项。

下面内容保留为修改前诊断记录，用于追溯这次 patch 的问题来源。

## 目的

整理当前 FlowMind 专利 OA 答复链路里，与以下问题直接相关的代码位置和现状结论：

- 第二步 strategy card prompt / schema 里是否已有“以说明书公开内容做澄清性限定”这一类策略
- 第一阶段预分析 schema 是否能承载以下信号
  - 执行主体缺失
  - 审查员曲解术语真实含义
  - 区别特征在说明书里有更精确表述但未写入权利要求
- OA1 / OA3+ 分流是否把“沟通语气”和“能否建议修改”耦合在一起
- 整个 OA 答复链路从 intent 到正式起草的真实走向

---

## 修改前诊断结论（留档）

### 1. 第二步不是“没有澄清式修改”，而是“有，但被条件硬切”

当前 strategy card 的 JSON schema 本身并没有把策略类型做成 enum，只要求通用字段：

- `intro`
- `question`
- `options[].id`
- `options[].label`
- `options[].description`
- `options[].risk`
- `options[].prompt`

对应位置：

- `backend/services/agent-orchestrator/src/legal/stream/legal-stream.ts:475-505`

但第二步 planner prompt 里，已经明确写了“澄清式修改（Clarification Amendment）”：

- `backend/services/agent-orchestrator/src/legal/prompts.ts:979-986`

其中最关键的几行：

- `prompts.ts:979`
  - 当前置分析认为说明书有实质性支撑且轮次合适时，`必须`输出包含“澄清式修改”的卡片
- `prompts.ts:981`
  - 该卡要求依据说明书段落，对被曲解的技术名词进行澄清界定，或增加执行主体，并强调不会实质性缩小保护范围

反过来，另一套 planner prompt 又明确写死了：

- `backend/services/agent-orchestrator/src/legal/prompts.ts:995-999`

其中：

- `prompts.ts:995`
  - 如果说明书支撑不足，或已经是多次审查意见（如 OA3），则`仅输出`“退让式修改”和“纯争辩”
- `prompts.ts:995`
  - 并且“绝对不要输出澄清式修改”

所以现状不是“第二步里没有这种策略”，而是：

- 第二步 prompt 已经有
- 但是否允许出现，先被第一步分析结果和代码条件判断锁住了

### 2. 第一阶段预分析 schema 已覆盖两个半信号

第一阶段预分析 prompt 在：

- `backend/services/agent-orchestrator/src/legal/prompts.ts:957-970`

当前字段包括：

- `oa_round`
- `context_truncated`
- `mischaracterized_terms`
- `missing_subject`
- `spec_support`
- `caseNotes`

对应你的三个检测点：

- “执行主体缺失”
  - 已有承载字段：`missing_subject`
- “审查员曲解术语真实含义”
  - 已有承载字段：`mischaracterized_terms`
- “区别特征在说明书里有更精确表述但未写入权利要求”
  - 没有独立字段
  - 目前只能间接塞进 `spec_support` 或 `caseNotes`
  - 这会导致该信号不够显式，后续 planner 更难稳定识别成“澄清式修改”的充分依据

### 3. 当前确实存在“轮次 -> 策略类型可用性”的硬耦合

代码级路由条件在：

- `backend/services/agent-orchestrator/src/legal/stream/legal-stream.ts:436-441`

当前逻辑：

- `hasSupport = analysis.spec_support.length > 0`
- `oaRound = analysis.oa_round`
- 只有当 `hasSupport && oaRound <= 2` 时，才走 `buildOaStrategyPlannerWithClarification(...)`
- 否则统一走 `buildOaStrategyPlannerWithoutClarification(...)`

也就是说，现在系统把下面两件事直接绑定在一起了：

- 审查轮次（OA1 / OA2 / OA3+）
- 某类策略是否允许被推荐出来

这不是单纯“沟通语气”层面的分流，而是策略类型本身被锁死了。

---

## Strategy Card 相关位置

### A. Step 2 预分析 prompt

文件：

- `backend/services/agent-orchestrator/src/legal/prompts.ts`

入口函数：

- `buildOaAnalysisPrompt(...)`
- 位置：`prompts.ts:957-971`

其 JSON 结构要求：

```json
{
  "oa_round": 1,
  "context_truncated": false,
  "mischaracterized_terms": ["被审查员曲解的技术名词1"],
  "missing_subject": true,
  "spec_support": ["说明书[0038]段明确了该名词的含义"],
  "caseNotes": "简要分析结论"
}
```

### B. Step 3 planner prompt

文件：

- `backend/services/agent-orchestrator/src/legal/prompts.ts`

两个 planner：

- `buildOaStrategyPlannerWithClarification(...)`
  - `prompts.ts:974-988`
- `buildOaStrategyPlannerWithoutClarification(...)`
  - `prompts.ts:990-1003`

关键区别：

- `WithClarification`
  - 明确要求卡片里必须有“澄清式修改（Clarification Amendment）”
- `WithoutClarification`
  - 明确禁止输出“澄清式修改”

### C. Step 3 strategy card schema

文件：

- `backend/services/agent-orchestrator/src/legal/stream/legal-stream.ts`

位置：

- `legal-stream.ts:466-505`

schema 只约束结构，不约束策略枚举值：

```json
{
  "intro": "string",
  "question": "string",
  "options": [
    {
      "id": "string",
      "label": "string",
      "description": "string",
      "risk": "string",
      "prompt": "string"
    }
  ]
}
```

---

## 真实的硬分流点

文件：

- `backend/services/agent-orchestrator/src/legal/stream/legal-stream.ts`

位置：

- `legal-stream.ts:388-441`

这里的真实顺序是：

1. 用 `buildOaAnalysisPrompt(...)` 做 Step 2 结构化分析
2. 拿到 `analysis`
3. 读取 `analysis.spec_support` 和 `analysis.oa_round`
4. 代码直接决定下一步使用哪套 planner prompt

关键判断：

```ts
const hasSupport = Array.isArray(analysis.spec_support) && analysis.spec_support.length > 0;
const oaRound = typeof analysis.oa_round === "number" ? analysis.oa_round : 1;

const plannerPrompt = (hasSupport && oaRound <= 2)
    ? buildOaStrategyPlannerWithClarification(JSON.stringify(analysis, null, 2))
    : buildOaStrategyPlannerWithoutClarification(JSON.stringify(analysis, null, 2));
```

这意味着：

- 即使 `spec_support` 存在
- 只要 `oa_round = 3`
- 也会被硬切到 `WithoutClarification`

---

## 单测也把这个耦合写死了

文件：

- `backend/services/agent-orchestrator/src/legal/unit.spec.ts`

关键位置：

- `unit.spec.ts:1324-1372`
  - `oa_round = 1` 且 `spec_support = ["[0038]"]`
  - 预期必须走 `WithClarification`
- `unit.spec.ts:1375-1438`
  - `oa_round = 3` 且 `spec_support = ["[0038]"]`
  - 预期不能走 `WithClarification`
  - 并要求 prompt 中出现“绝对不要输出‘澄清式修改’”

这说明目前不是“模型偶尔没选中”，而是设计上明确要求：

- OA3 时，即便有说明书支撑，也不让 strategy card 推荐“澄清式修改”

---

## 整个 OA 答复链路

### 1. Intent 分类

文件：

- `backend/services/agent-orchestrator/src/legal/planning/intent-classifier.ts`

关键位置：

- `intent-classifier.ts:56-59`
  - “先给我策略卡片” -> `patent_oa_strategy`
  - “给我生成答复文件” -> `patent_oa_draft`

### 2. Unified prompt 注入路由提示

文件：

- `backend/services/agent-orchestrator/src/legal/prompts.ts`

位置：

- `prompts.ts:78-91`

这里会根据 intent 注入：

- `patent_oa_strategy`
  - 走 Pathway E stage 1
  - 先分析再 `propose_oa_strategies`
- `patent_oa_draft`
  - 走 Pathway E stage 2
  - 直接 `draft_oa_reply`

### 3. Strategy fast path

文件：

- `backend/services/agent-orchestrator/src/legal/stream/legal-stream.ts`

位置：

- `legal-stream.ts:557-601`

顺序：

1. 读取 OA 附件上下文
2. 调 `generateOaStrategyPayload(...)`
3. 成功后调 `propose_oa_strategies.execute(...)`
4. 把策略卡片发给前端

### 4. 用户选卡后生成 drafting instruction

文件：

- `backend/services/agent-orchestrator/src/legal/stream/legal-stream.ts`
- `backend/services/agent-orchestrator/src/legal/prompts.ts`

位置：

- `legal-stream.ts:604-655`
- `prompts.ts:1014-1021`

这里的作用是：

- 如果用户明确选了“澄清式修改”
  - drafting instruction 必须把“具体名词 + 说明书支撑段落”继续传下去
- 如果用户没选
  - 默认走“创造性争辩 + 适度修改”

### 5. 正式起草流水线 `draft_oa_reply`

文件：

- `backend/services/agent-orchestrator/src/legal/tools/draft_oa_reply.ts`

关键阶段：

- `draft_oa_reply.ts:1563-1587`
  - 争辩正文阶段
- `draft_oa_reply.ts:1599-1616`
  - 权利要求修改阶段
- `draft_oa_reply.ts:1641-1655`
  - 最终整合阶段

当前顺序是：

1. 争辩正文
2. 权利要求修改方案
3. 最终《意见陈述书》整合

---

## 对你这次问题的对应判断

### “第二步 strategy 生成 prompt/schema 里有没有‘以说明书公开内容做澄清性限定’这一类？”

有，但在 prompt，不在 schema enum。

最关键位置：

- `prompts.ts:979-981`

### “如果枚举里有但没被选中，去查第一步预分析输出 schema”

现状更接近这个情况。

第一步已有：

- `missing_subject`
- `mischaracterized_terms`
- `spec_support`

但还缺一个更显式的字段去承载：

- “区别特征在说明书中有更精确表述，但权利要求里没写进去”

### “最后查路由层：OA1/OA3+ 分流，是否顺带把‘能否建议修改’锁死了？”

是的，当前实现已经锁死了。

证据在：

- `legal-stream.ts:436-441`
- `prompts.ts:995-999`
- `unit.spec.ts:1375-1438`

也就是说，当前不是“只把语气和轮次关联”，而是：

- `轮次`
  - 直接影响
- `某种策略类型是否允许出现在 card 中`

这就是设计耦合点。

---

## 一句话版结论

当前最核心的问题不是“系统不会提澄清式修改”，而是：

- 它其实会提
- 但只有在 `spec_support > 0 && oa_round <= 2` 时才允许提
- 并且第一步 schema 还没有把“说明书中存在更精确区别特征表述”这个信号单独抽出来

所以如果后面要做最小修复，优先关注的不是 strategy card schema，而是：

1. Step 2 预分析字段是否足够显式
2. `legal-stream.ts:436-441` 这条硬分流是否需要解耦
