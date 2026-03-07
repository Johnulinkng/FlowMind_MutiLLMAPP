$ErrorActionPreference = "SilentlyContinue"

$projectRoot = Split-Path -Parent $PSScriptRoot
$logsDir = Join-Path $projectRoot "runtime\logs"

if (Test-Path (Join-Path $logsDir "litellm.pid")) {
  $proxyPid = Get-Content (Join-Path $logsDir "litellm.pid")
  Stop-Process -Id $proxyPid -Force
}

if (Test-Path (Join-Path $logsDir "studio.pid")) {
  $studioPid = Get-Content (Join-Path $logsDir "studio.pid")
  Stop-Process -Id $studioPid -Force
}
