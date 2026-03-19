$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Get-FlowMindComposeContext {
  $projectRoot = Split-Path -Parent $PSScriptRoot

  [pscustomobject]@{
    ProjectRoot = $projectRoot
    ComposeFile = Join-Path $projectRoot "deploy\docker-compose.yml"
    ComposeEnv = Join-Path $projectRoot "deploy\.env"
  }
}

function Assert-FlowMindDocker {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "Docker is not installed or not on PATH."
  }
}

function Assert-FlowMindComposeEnv {
  param(
    [Parameter(Mandatory = $true)]
    [object]$Context
  )

  if (-not (Test-Path $Context.ComposeEnv)) {
    throw "Missing deploy/.env. Copy deploy/.env.example to deploy/.env and fill in the required values."
  }
}

function Invoke-FlowMindCompose {
  param(
    [Parameter(Mandatory = $true)]
    [object]$Context,

    [Parameter(Mandatory = $true)]
    [string[]]$Arguments,

    [switch]$RequireEnv
  )

  Assert-FlowMindDocker

  if ($RequireEnv) {
    Assert-FlowMindComposeEnv -Context $Context
  }

  $composeArguments = @()
  if (Test-Path $Context.ComposeEnv) {
    $composeArguments += "--env-file", $Context.ComposeEnv
  }

  $composeArguments += "-f", $Context.ComposeFile
  $composeArguments += $Arguments

  Push-Location $Context.ProjectRoot
  try {
    & docker compose @composeArguments
  }
  finally {
    Pop-Location
  }
}

function Show-FlowMindEndpoints {
  Write-Host "Web UI: http://127.0.0.1:3000"
  Write-Host "API Gateway: http://127.0.0.1:4300"
  Write-Host "LiteLLM: http://127.0.0.1:4000"
  Write-Host "MongoDB: mongodb://127.0.0.1:27017"
}
