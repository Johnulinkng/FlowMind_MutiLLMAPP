param(
    [string]$ServerIP = "47.237.194.136",
    [string]$PemKey = "C:\\Users\\Administrator.SC-202505251914\\Downloads\\flowmind.pem",
    [string]$RemoteDir = "/app/FlowMind_Live"
)

$ErrorActionPreference = "Stop"

Write-Host ">>> FlowMind Lightning Deploy Pipeline <<<" -ForegroundColor Cyan

# 1. Archive from git HEAD (only tracked files, no secrets)
$ArchiveName = "flowmind_hot-reload.tar.gz"
Write-Host "[1/4] Packaging source code from git HEAD..."
git archive --format=tar.gz -o $ArchiveName HEAD

if (-not (Test-Path $ArchiveName)) {
    Write-Error "Failed to create archive. Is this a git repository?"
    exit 1
}

$ArchiveSize = (Get-Item $ArchiveName).length / 1MB
Write-Host "      -> Package: $ArchiveName ($([math]::Round($ArchiveSize, 2)) MB)" -ForegroundColor Green

# 2. Upload via SCP
Write-Host "[2/4] Uploading to Aliyun ($ServerIP)..."
scp -i $PemKey -o StrictHostKeyChecking=no $ArchiveName "root@${ServerIP}:/tmp/$ArchiveName"

# 3. Remote: unpack code (preserving existing .env) and rebuild containers
Write-Host "[3/4] Unpacking and rebuilding Docker containers..."
$SshCmd = @"
set -e
mkdir -p $RemoteDir
cd $RemoteDir
# Backup existing .env before overwriting code
[ -f deploy/.env ] && cp deploy/.env /tmp/_flowmind_env_backup
tar -xzf /tmp/$ArchiveName -C $RemoteDir
rm -f /tmp/$ArchiveName
# Restore .env if it existed
[ -f /tmp/_flowmind_env_backup ] && mv /tmp/_flowmind_env_backup deploy/.env
cd deploy
docker compose build
# Only recreate stateless app containers — never touch stateful services (mongodb, qdrant)
# so that persistent volumes and their credentials are never invalidated.
docker compose stop api-gateway agent-orchestrator web caddy litellm 2>/dev/null || true
docker compose rm -f api-gateway agent-orchestrator web caddy litellm 2>/dev/null || true
docker compose up -d --remove-orphans
docker image prune -f
"@
$CleanSshCmd = $SshCmd -replace "`r`n", "`n"
ssh -i $PemKey -o StrictHostKeyChecking=no "root@$ServerIP" $CleanSshCmd

# 4. Cleanup local artifact
Remove-Item $ArchiveName -Force

# 5. Quick smoke test
Write-Host "[4/4] Running remote smoke test..."
$HealthResult = ssh -i $PemKey -o StrictHostKeyChecking=no "root@$ServerIP" "curl -sf --max-time 15 http://localhost:4300/api/health | grep -c '\"ok\":true'"
if ($HealthResult -eq "1") {
    Write-Host ">>> DEPLOY COMPLETE — health OK <<<" -ForegroundColor Green
} else {
    Write-Host ">>> DEPLOY COMPLETE — WARNING: health check failed, check logs <<<" -ForegroundColor Yellow
}
