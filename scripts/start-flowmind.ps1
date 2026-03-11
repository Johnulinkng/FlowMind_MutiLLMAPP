$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$composeFile = Join-Path $projectRoot "deploy\docker-compose.yml"
$composeEnv = Join-Path $projectRoot "deploy\.env"

if (-not (Test-Path $composeEnv)) {
  throw "Missing deploy/.env. Copy deploy/.env.example to deploy/.env and fill in the required values."
}

Push-Location $projectRoot
try {
  docker compose --env-file $composeEnv -f $composeFile up --build -d
}
finally {
  Pop-Location
}

Write-Host "Web UI: http://127.0.0.1:3000"
Write-Host "API Gateway: http://127.0.0.1:4300"
Write-Host "LiteLLM: http://127.0.0.1:4000"
