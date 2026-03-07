$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$venvPython = Join-Path $projectRoot ".venv\Scripts\python.exe"
$gatewayDir = Join-Path $projectRoot "gateways\litellm"
$studioDir = Join-Path $projectRoot "apps\studio"
$logsDir = Join-Path $projectRoot "runtime\logs"
$studioEnvPath = Join-Path $studioDir ".env"

function Get-EnvValue {
  param(
    [string]$FilePath,
    [string]$Key,
    [string]$DefaultValue = ""
  )

  if (-not (Test-Path $FilePath)) {
    return $DefaultValue
  }

  foreach ($line in Get-Content $FilePath) {
    if ($line -match "^\s*$Key=(.*)$") {
      return $Matches[1].Trim().Trim("'`"")
    }
  }

  return $DefaultValue
}

New-Item -ItemType Directory -Path $logsDir -Force | Out-Null

$env:DEBUG = "false"
$studioPort = Get-EnvValue -FilePath $studioEnvPath -Key "PORT" -DefaultValue "4173"

if (Test-Path (Join-Path $logsDir "litellm.pid")) {
  $proxyPid = Get-Content (Join-Path $logsDir "litellm.pid")
  Stop-Process -Id $proxyPid -Force -ErrorAction SilentlyContinue
}

if (Test-Path (Join-Path $logsDir "studio.pid")) {
  $studioPid = Get-Content (Join-Path $logsDir "studio.pid")
  Stop-Process -Id $studioPid -Force -ErrorAction SilentlyContinue
}

$proxy = Start-Process `
  -FilePath $venvPython `
  -ArgumentList "-m", "litellm.proxy.proxy_cli", "--config", "flowmind_proxy.yaml", "--port", "4000" `
  -WorkingDirectory $gatewayDir `
  -RedirectStandardOutput (Join-Path $logsDir "litellm.out.log") `
  -RedirectStandardError (Join-Path $logsDir "litellm.err.log") `
  -PassThru

$proxy.Id | Set-Content (Join-Path $logsDir "litellm.pid")

Start-Sleep -Seconds 5

$studio = Start-Process `
  -FilePath "node.exe" `
  -ArgumentList "server.js" `
  -WorkingDirectory $studioDir `
  -RedirectStandardOutput (Join-Path $logsDir "studio.out.log") `
  -RedirectStandardError (Join-Path $logsDir "studio.err.log") `
  -PassThru

$studio.Id | Set-Content (Join-Path $logsDir "studio.pid")

Write-Host "LiteLLM proxy: http://127.0.0.1:4000"
Write-Host "Studio UI: http://127.0.0.1:$studioPort"
Write-Host "Logs: $logsDir"
