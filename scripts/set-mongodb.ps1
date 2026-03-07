param(
  [Parameter(Mandatory = $true)]
  [string]$MongoUri,

  [string]$DbName = "flowmind_studio",

  [switch]$SkipCodexMcp
)

$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$studioEnvPath = Join-Path $projectRoot "apps\studio\.env"
$mcpLogPath = Join-Path $projectRoot "runtime\logs\mongodb-mcp"

New-Item -ItemType Directory -Force -Path $mcpLogPath | Out-Null

function Convert-SrvMongoUriToDirectUri {
  param(
    [string]$Uri
  )

  if ($Uri -notmatch "^mongodb\+srv://") {
    return $Uri
  }

  $match = [regex]::Match(
    $Uri,
    "^mongodb\+srv://(?<auth>[^@]+)@(?<host>[^/?]+)(?<path>/[^?]*)?(?:\?(?<query>.*))?$"
  )

  if (-not $match.Success) {
    throw "Unable to parse MongoDB SRV URI."
  }

  $srvHost = $match.Groups["host"].Value
  $auth = $match.Groups["auth"].Value
  $path = $match.Groups["path"].Value
  $originalQuery = $match.Groups["query"].Value

  $srvRecords = Resolve-DnsName -Type SRV "_mongodb._tcp.$srvHost" |
    Sort-Object NameHost, NameTarget, Port
  if (-not $srvRecords) {
    throw "No SRV records found for $srvHost"
  }

  $hosts = $srvRecords | ForEach-Object {
    $target = if ($_.NameHost) { $_.NameHost } else { $_.NameTarget }
    if (-not $target) {
      throw "SRV record missing target host for $srvHost"
    }
    "{0}:{1}" -f $target.TrimEnd("."), $_.Port
  }
  $hostList = [string]::Join(",", $hosts)

  $txtRecords = @(Resolve-DnsName -Type TXT $srvHost -ErrorAction SilentlyContinue)
  $queryParts = [System.Collections.Generic.List[string]]::new()

  foreach ($record in $txtRecords) {
    if ($record.Strings) {
      foreach ($txt in $record.Strings) {
        if ($txt) {
          $queryParts.Add($txt)
        }
      }
    }
    elseif ($record.Text) {
      $textValue = [string]$record.Text
      if ($textValue) {
        $queryParts.Add($textValue.Trim('"'))
      }
    }
  }

  if ($originalQuery) {
    $queryParts.Add($originalQuery)
  }

  $queryString = [string]::Join("&", $queryParts)
  if ($queryString -notmatch "(^|&)tls=" -and $queryString -notmatch "(^|&)ssl=") {
    if ($queryString) {
      $queryString = "$queryString&tls=true"
    }
    else {
      $queryString = "tls=true"
    }
  }

  if (-not $path) {
    $path = "/"
  }

  return ("mongodb://{0}@{1}{2}?{3}" -f $auth, $hostList, $path, $queryString)
}

function Set-EnvValue {
  param(
    [string]$FilePath,
    [string]$Key,
    [string]$Value
  )

  $escapedValue = $Value.Replace("`r", "").Replace("`n", "")
  $line = "$Key=$escapedValue"

  if (-not (Test-Path $FilePath)) {
    Set-Content -Path $FilePath -Value $line -Encoding utf8
    return
  }

  $content = Get-Content -Path $FilePath
  $updated = $false
  $newContent = foreach ($item in $content) {
    if ($item -match "^\s*$Key=") {
      $updated = $true
      $line
    }
    else {
      $item
    }
  }

  if (-not $updated) {
    $newContent += $line
  }

  Set-Content -Path $FilePath -Value $newContent -Encoding utf8
}

if ($MongoUri -match "^mongodb\+srv://") {
  $MongoUri = Convert-SrvMongoUriToDirectUri -Uri $MongoUri
}

Set-EnvValue -FilePath $studioEnvPath -Key "MONGODB_URI" -Value $MongoUri
Set-EnvValue -FilePath $studioEnvPath -Key "MONGODB_DB_NAME" -Value $DbName

if (-not $SkipCodexMcp) {
  codex mcp remove mongodb 2>$null | Out-Null
  codex mcp add mongodb `
    --env "MDB_MCP_CONNECTION_STRING=$MongoUri" `
    --env "MDB_MCP_READ_ONLY=true" `
    --env "MDB_MCP_TELEMETRY=disabled" `
    --env "MDB_MCP_LOG_PATH=$mcpLogPath" `
    -- `
    npx -y mongodb-mcp-server@latest --readOnly | Out-Null
}

Write-Host "MongoDB URI updated in $studioEnvPath"
Write-Host "MongoDB DB name: $DbName"
if ($SkipCodexMcp) {
  Write-Host "Codex MCP setup skipped"
}
else {
  Write-Host "Codex MCP server 'mongodb' configured"
}
