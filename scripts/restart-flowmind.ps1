param(
  [switch]$NoBuild,
  [switch]$SmokeTest,
  [string]$BaseUrl = "http://127.0.0.1:3000"
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "flowmind-stack-common.ps1")

$context = Get-FlowMindComposeContext
Invoke-FlowMindCompose -Context $context -Arguments @("down")

$arguments = @("up")
if (-not $NoBuild) {
  $arguments += "--build"
}
$arguments += "-d"

Invoke-FlowMindCompose -Context $context -Arguments $arguments -RequireEnv
Show-FlowMindEndpoints

if ($SmokeTest) {
  & node (Join-Path $context.ProjectRoot "scripts\smoke-flowmind.mjs") "--base-url" $BaseUrl
}
