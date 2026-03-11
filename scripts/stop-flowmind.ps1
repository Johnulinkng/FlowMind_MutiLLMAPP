$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$composeFile = Join-Path $projectRoot "deploy\docker-compose.yml"
$composeEnv = Join-Path $projectRoot "deploy\.env"

Push-Location $projectRoot
try {
  if (Test-Path $composeEnv) {
    docker compose --env-file $composeEnv -f $composeFile down
  }
  else {
    docker compose -f $composeFile down
  }
}
finally {
  Pop-Location
}
