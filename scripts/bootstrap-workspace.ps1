$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$composeEnv = Join-Path $projectRoot "deploy\.env"

Write-Host "Installing Node workspace dependencies..."
Push-Location $projectRoot
try {
  npm install
}
finally {
  Pop-Location
}

if (Get-Command docker -ErrorAction SilentlyContinue) {
  Write-Host "Docker detected."
}
else {
  Write-Warning "Docker is not installed or not on PATH. Local stack scripts require Docker Compose."
}

if (Test-Path $composeEnv) {
  Write-Host "Compose env file found at deploy/.env."
}
else {
  Write-Warning "Missing deploy/.env. Copy deploy/.env.example and fill in MongoDB, LiteLLM, and provider credentials."
}

if (Test-Path (Join-Path $projectRoot "legacy\studio-retired")) {
  Write-Host "Legacy Studio archive found under legacy/studio-retired."
}
