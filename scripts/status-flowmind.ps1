$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "flowmind-stack-common.ps1")

$context = Get-FlowMindComposeContext
Invoke-FlowMindCompose -Context $context -Arguments @("ps")
Show-FlowMindEndpoints
