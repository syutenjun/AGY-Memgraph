<#
.SYNOPSIS
  Uninstaller for Antigravity MemGraph plugin (Windows).
  Keeps your memory graph data by default unless -PurgeData is explicitly specified.
#>
param(
  [switch]$PurgeData
)

$ErrorActionPreference = "Stop"
$PluginDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\memgraph"
$DataDir = Join-Path $env:USERPROFILE ".gemini\antigravity\plugin_data\memgraph"
$GlobalRule = Join-Path $env:USERPROFILE ".gemini\config\rules\memgraph-global.md"

if (Test-Path $PluginDir) {
  Remove-Item -Recurse -Force $PluginDir
  Write-Host "[memgraph] Removed plugin directory: $PluginDir" -ForegroundColor Green
} else {
  Write-Host "[memgraph] Plugin directory not found (already removed)." -ForegroundColor Yellow
}

if ($PurgeData) {
  if (Test-Path $DataDir) {
    Remove-Item -Recurse -Force $DataDir
    Write-Host "[memgraph] Purged memory data directory: $DataDir" -ForegroundColor Yellow
  }
  if (Test-Path $GlobalRule) {
    Remove-Item -Force $GlobalRule
    Write-Host "[memgraph] Removed global managed rule: $GlobalRule" -ForegroundColor Yellow
  }
} else {
  Write-Host "[memgraph] Your memory data is preserved at: $DataDir (use -PurgeData to delete it)." -ForegroundColor Cyan
}
