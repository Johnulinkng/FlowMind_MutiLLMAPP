
$content = Get-Content "d:\FLOWMIND\FlowMind_MutiLLMAPP\backend\services\agent-orchestrator\src\legal\llm\client.ts"
$content = $content -replace "const nextModel = FALLBACK_MODELS\[fallbackAttempts\];", "const nextModel = FALLBACK_MODELS[fallbackAttempts] as string;"
Set-Content "d:\FLOWMIND\FlowMind_MutiLLMAPP\backend\services\agent-orchestrator\src\legal\llm\client.ts" $content

