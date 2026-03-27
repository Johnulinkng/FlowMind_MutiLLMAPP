param(
    [string]$ServerIP = "47.237.194.136",
    [string]$PemKey = "C:\\Users\\Administrator.SC-202505251914\\Downloads\\flowmind.pem",
    [string]$RemoteDir = "/app/FlowMind"
)

$ErrorActionPreference = "Stop"

Write-Host ">>> FlowMind Lightning Deploy Pipeline <<<" -ForegroundColor Cyan

# 1. Archive working directory tracking git state
$ArchiveName = "flowmind_hot-reload.tar.gz"
Write-Host "[1/3] Packaging delta source code (ignoring node_modules and heavy .venv)..."
# Packs exactly what's managed by git
git archive --format=tar.gz -o $ArchiveName HEAD

if (-not (Test-Path $ArchiveName)) {
    Write-Error "Failed to create archive using git. Is this a local git repo?"
    exit 1
}

$ArchiveSize = (Get-Item $ArchiveName).length / 1MB
Write-Host "      -> Package created: $ArchiveName ($([math]::Round($ArchiveSize, 2)) MB)" -ForegroundColor Green

# 2. Upload archive via SCP
Write-Host "[2/3] Securely transferring to Aliyun (${ServerIP})..."
scp -i $PemKey -o StrictHostKeyChecking=no $ArchiveName "root@${ServerIP}:/tmp/$ArchiveName"

# 3. Remote Unpack and Docker Restart
Write-Host "[3/3] Executing remote hot-reload and restarting sub-containers..."
$SshCmd = "mkdir -p $RemoteDir && tar -xzf /tmp/$ArchiveName -C $RemoteDir && rm -f /tmp/$ArchiveName && cd $RemoteDir/deploy && docker compose build && docker compose up -d && docker image prune -f"
ssh -i $PemKey -o StrictHostKeyChecking=no root@$ServerIP $SshCmd

# 4. Cleanup local artifact
Remove-Item $ArchiveName -Force
Write-Host ">>> HOT RELOAD COMPLETE IN <15 SECONDS! <<<" -ForegroundColor Yellow
