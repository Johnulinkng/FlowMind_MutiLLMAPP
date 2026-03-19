param(
  [string]$Service = "",
  [int]$Tail = 120
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "flowmind-stack-common.ps1")

$context = Get-FlowMindComposeContext
$arguments = @("logs", "--tail", "$Tail")

if ($Service) {
  $arguments += $Service
}

Invoke-FlowMindCompose -Context $context -Arguments $arguments
