# Frontend Visualization API & UX Design Guidelines (frontend.md)

This document standardizes the visualization flow and data payload interfaces between the `Api-Gateway`/`Agent-Orchestrator` backend and the Next.js `Frontend` interface, specifically designed to visualize the DeepAgent Legal multi-agent workflow.

## 核心交互痛点与 UX 优化原则 (Core UX Principles)
在处理多步骤的 AI 法律推理（意图识别 -> 检索法条 -> 检索案例 -> 归纳起草）时，传统的 HTTP Request-Response 架构会导致用户面对长达 30-60 秒的白屏或单一的 "Loading" 状态，彻底毁掉用户体验。

**解决方案：Server-Sent Events (SSE) 持续心跳与过程可视化。**
前端界面需要像 "自动驾驶" 一样，实时渲染当前 AI 的 "大脑状态"（Thoughts）、"手眼工具"（Tools）和 "生成内容"（Outputs）。

---

## 1. 业务流转过程与可视化设计方案

### 阶段 1：意图识别 (Intent Recognition) 
- **UX 显示**：前端右侧划出小气泡面板，或者在聊天框下方展示进度骨架。
- **文案**：`[主控节点] 正在思考如何拆解您的法律诉求...`

### 阶段 2：全网法库检索 (Researching)
- **UX 显示**：前端开启一个 "工具执行列表"（例如：类似 ChatGPT 的执行下拉列表）。
- **行动项 1**：✅ 调用工具 `search_laws` => 检索关键字: "买卖合同违约金"
- **行动项 2**：✅ 工具返回了 3 条相关法条，数据库延迟 120ms。
- **行动项 3**：✅ 调用工具 `search_cases` => 检索类案...
- **文案**：不断刷新的控制台风格输出，让用户感知到系统在海量数据中努力捞取信息。

### 阶段 3：证据拼装与起草 (Drafting & Finalizing)
- **UX 显示**：主聊天屏幕开始进行 `Typewriter`（打字机）流式输出，配合右侧提供引用卡片（Citations）。点击引用可以直接调用对应的文案原始数据。

---

## 2. 后端接口规范 (API Spec)

### 2.1 Agent 交互入口 (`POST /api/v1/chat/stream`)
前端在此发起对话请求，必须开启 SSE 接收数据。

**Request Body:**
```json
{
  "message": "我要查一下买卖合同违约金怎么赔的，有最高上限吗？",
  "history": [],
  "workspaceId": "tenant-01"
}
```

### 2.2 SSE (Server-Sent Events) Payload 规范

网关（Api-Gateway）将实时管道 (Pipe) 推送以下格式的 JSON Chunk 给前端。所有的数据包具备标准的 `type` 字段，前端通过 `switch(chunk.type)` 来渲染不同组件：

#### A. 思考与切分状态 (Type: `agent_status`)
用于在前端渲染 `Loading` 和 `步骤条 (Stepper)`。
```json
{
  "type": "agent_status",
  "data": {
    "agent_id": "supervisor",
    "status": "processing",
    "message": "正在指派研究院智能体（Researcher）进行深度检索..."
  }
}
```

#### B. 工具调用实时监控 (Type: `tool_execution`)
用于在前端渲染 "执行动作" 弹窗或列表。
```json
{
  "type": "tool_execution",
  "data": {
    "tool_name": "search_laws",
    "status": "running",
    "query": "最高人民法院 违约金 上限 买卖合同"
  }
}
```
**工具完成时：**
```json
{
  "type": "tool_execution",
  "data": {
    "tool_name": "search_laws",
    "status": "success",
    "results_count": 3,
    "latency_ms": 250
  }
}
```

#### C. 正文组装 (流式推字) (Type: `content_chunk`)
用于渲染主要的回答。
```json
{
  "type": "content_chunk",
  "data": {
    "text": "根据《中华人民共和国民法典》"
  }
}
```

#### D. 法条与案例卡片溯源 (Type: `citations`)
后端起草完成后，单独吐出一次引用来源。前端根据这里的数据，将正文里挂载的 `[1]`, `[2]` 编号转化为可点击悬浮窗（Popover）。
```json
{
  "type": "citations",
  "data": [
    {
      "id": 1,
      "source_collection": "laws_collection",
      "title": "《中华人民共和国民法典》第五百八十五条",
      "snippet": "当事人可以约定一方违约时应当根据违约情况向对方支付一定数额的违约金..."
    }
  ]
}
```

#### E. 结束 (Type: `done`)
```json
{
  "type": "done"
}
```

## 3. UI 组件要求 (Frontend Component Architecture)

基于以上数据流，前端需要实现：
1. **ChatStreamer Hook**：用于捕获并归类 SSE chunks。
2. **ToolTracker Component**：一个可折叠的 UI 块（类似 Claude 的 "Researching" 块），展开可看系统具体执行了什么工具，拿到了什么粗略数据。
3. **CitationPopover Component**：支持通过 `mouseEnter` 对流式输出文章的参考文献角标（`[1]`, `[2]`）进行内容预览。为了避免阻塞主进程，该数据来自 `type: citations`，直接常驻在上下文状态中。

> 严格禁止：前端使用正则去提取后端发送的硬文本标识！所有的交互状态（现在在调用工具、现在在思考、现在在输出）全由 SSE Json 字段格式化拆分。
