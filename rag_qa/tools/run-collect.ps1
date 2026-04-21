# Entry from repo: run from any cwd, e.g.  .\rag_qa\tools\run-collect.ps1  --with-direct
$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location (Join-Path $RepoRoot "backend\services\agent-orchestrator")
npx tsx scripts/rag-qa/collect-retrieval.ts @args
