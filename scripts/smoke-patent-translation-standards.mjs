#!/usr/bin/env node
import assert from "node:assert/strict";
import { buildTranslationSystemPrompt } from "../backend/services/agent-orchestrator/dist/legal/prompts.js";
import { buildPatentTranslationStandardGuidance } from "../backend/services/agent-orchestrator/dist/legal/tasks/patent-translation-standards.js";

const segments = [
  {
    id: "seg_0001",
    order: 0,
    type: "paragraph",
    source: "权利要求1. 一种通信装置，包括处理器和存储介质，其中，所述处理器被配置为执行所述存储介质中存储的指令。",
  },
  {
    id: "seg_0002",
    order: 1,
    type: "paragraph",
    source: "所述组合物包括二氧化碳和聚合物，并用于解决现有技术中的技术问题。",
  },
];

const guidance = buildPatentTranslationStandardGuidance(segments, "zh", "en");
assert.match(guidance, /SYSTEM PATENT FIXED TERMINOLOGY/);
assert.match(guidance, /二氧化碳\s*=>\s*carbon dioxide/i);
assert.match(guidance, /SYSTEM PATENT CONDITIONAL TERMINOLOGY RULES/);
assert.match(guidance, /包括.*comprise|comprise.*包括/i);
assert.match(guidance, /consist of/i);
assert.match(guidance, /SYSTEM PATENT TRANSLATION RULES/);

const prompt = buildTranslationSystemPrompt("en", "- 用户术语 => user term", guidance);
assert.match(prompt, /用户确认的术语对照表/);
assert.match(prompt, /系统内置的专利翻译规范/);
assert.ok(prompt.indexOf("用户确认的术语对照表") < prompt.indexOf("系统内置的专利翻译规范"), "user glossary must appear before system standards");

console.log("Patent translation standards smoke passed.");
console.log(guidance.split("\n").slice(0, 22).join("\n"));
