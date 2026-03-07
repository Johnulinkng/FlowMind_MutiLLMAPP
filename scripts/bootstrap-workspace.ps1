$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$studioDir = Join-Path $projectRoot "apps\studio"
$venvPython = Join-Path $projectRoot ".venv\Scripts\python.exe"

Write-Host "Installing Node workspace dependencies..."
Push-Location $projectRoot
try {
  npm install
}
finally {
  Pop-Location
}

if (Test-Path $venvPython) {
  Write-Host "Python runtime detected at $venvPython"
}
else {
  Write-Warning "Python runtime missing at $venvPython. Local LiteLLM startup will fail until .venv is restored."
}

if (Test-Path (Join-Path $studioDir ".env")) {
  Write-Host "Studio env file found."
}
else {
  Write-Warning "Studio env file missing at apps/studio/.env"
}

if (Test-Path (Join-Path $projectRoot "gateways\litellm\.env")) {
  Write-Host "Gateway env file found."
}
else {
  Write-Warning "Gateway env file missing at gateways/litellm/.env"
}
