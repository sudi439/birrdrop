<#
.SYNOPSIS
  Registers a daily Windows Task Scheduler job that runs scripts/backup-upstash.mjs
  into %USERPROFILE%\Backups\birrdrop\ using your Windows User environment variables.
  Never hardcodes or prints Upstash credentials.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/register-backup-task.ps1
  powershell -ExecutionPolicy Bypass -File scripts/register-backup-task.ps1 -RunAt "06:00"
#>
param(
  [string]$TaskName = "BirrDrop-Upstash-Daily-Backup",
  [string]$RunAt = "03:15",
  [string]$OutDir = (Join-Path $env:USERPROFILE "Backups\birrdrop")
)

$ErrorActionPreference = "Stop"

# Verify User-level env vars are configured without ever printing their values
$urlConfigured   = -not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable("UPSTASH_REDIS_REST_URL", "User"))
$tokenConfigured = -not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable("UPSTASH_REDIS_REST_TOKEN", "User"))

if (-not $urlConfigured -or -not $tokenConfigured) {
  Write-Host "Missing Windows User environment variables for Upstash backup." -ForegroundColor Yellow
  Write-Host "Set them once in your own PowerShell (never commit or share them), then re-run this script:"
  Write-Host '  [Environment]::SetEnvironmentVariable("UPSTASH_REDIS_REST_URL", "https://...", "User")'
  Write-Host '  [Environment]::SetEnvironmentVariable("UPSTASH_REDIS_REST_TOKEN", "YOUR_TOKEN", "User")'
  exit 1
}

$repoRoot   = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$scriptPath = Join-Path $repoRoot "scripts\backup-upstash.mjs"
if (-not (Test-Path $scriptPath)) {
  throw "Backup script not found at: $scriptPath"
}

$nodeCmd = (Get-Command node -ErrorAction Stop).Source
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

$actionArgs = "`"$scriptPath`" --out `"$OutDir`""
$action     = New-ScheduledTaskAction -Execute $nodeCmd -Argument $actionArgs -WorkingDirectory $repoRoot
$trigger    = New-ScheduledTaskTrigger -Daily -At $RunAt
$settings   = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 5)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description "Daily read-only BirrDrop Upstash Redis backup (MGET only)." `
  -Force | Out-Null

Write-Host "Registered scheduled task '$TaskName' (daily at $RunAt)." -ForegroundColor Green
Write-Host "Output directory: $OutDir"
Write-Host "Test now with: Start-ScheduledTask -TaskName '$TaskName'"
