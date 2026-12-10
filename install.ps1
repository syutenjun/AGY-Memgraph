<#
.SYNOPSIS
  One-click installer for Antigravity MemGraph plugin (Windows).
  Preserves existing chats, settings, and memory data. Never force-closes Antigravity.
#>
param(
  [switch]$Rebuild
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\memgraph"

function Find-NodeExe {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }

  $agyRuntimeRoot = Join-Path $env:USERPROFILE ".gemini\antigravity"
  if (Test-Path $agyRuntimeRoot) {
    $bundled = Get-ChildItem -Path $agyRuntimeRoot -Filter "node.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($bundled) { return $bundled.FullName }
  }
  return $null
}

$NodeExe = Find-NodeExe

# Build from source if requested or if pre-built dist/ artifacts are missing
$DistRequired = @(
  (Join-Path $RepoRoot "dist\mcp-server.mjs"),
  (Join-Path $RepoRoot "dist\hook.mjs"),
  (Join-Path $RepoRoot "dist\distill-worker.mjs"),
  (Join-Path $RepoRoot "dist\app.html")
)
$MissingDist = $DistRequired | Where-Object { -not (Test-Path $_) }

if ($Rebuild -or $MissingDist.Count -gt 0) {
  if (-not $NodeExe) {
    throw "Node.js (>= 20) is required to build from source, and pre-built dist/ files are missing."
  }
  $NodeDir = Split-Path -Parent $NodeExe
  $env:Path = "$NodeDir;$env:Path"
  Push-Location $RepoRoot
  try {
    if (-not (Test-Path (Join-Path $RepoRoot "node_modules"))) {
      Write-Host "[memgraph] Installing build dependencies..." -ForegroundColor Cyan
      & (Join-Path $NodeDir "npm.cmd") install --no-audit --no-fund
    }
    Write-Host "[memgraph] Building zero-dependency plugin bundle..." -ForegroundColor Cyan
    & $NodeExe "scripts/build.mjs"
  } finally {
    Pop-Location
  }
}

$FilesToCopy = @(
  "plugin.json",
  "mcp_config.json",
  "hooks.json",
  "README.md",
  "LICENSE",
  "dist\mcp-server.mjs",
  "dist\hook.mjs",
  "dist\distill-worker.mjs",
  "dist\app.html",
  "scripts\run-hook.cmd",
  "rules\AGENTS.md",
  "skills\memory-consolidate\SKILL.md",
  "assets\logo.svg"
)

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

foreach ($Rel in $FilesToCopy) {
  $Src = Join-Path $RepoRoot $Rel
  $Dst = Join-Path $TargetDir $Rel
  if (-not (Test-Path $Src)) {
    throw "Missing required plugin file: $Src"
  }
  $DstParent = Split-Path -Parent $Dst
  New-Item -ItemType Directory -Force -Path $DstParent | Out-Null
  Copy-Item -Path $Src -Destination $Dst -Force
}

# Windows reliability: persist resolved node.exe path and wire hooks.json through scripts\run-hook.cmd
# so hooks still fire reliably even when global Node.js is not on Windows system PATH.
if ($NodeExe) {
  $NodePathFile = Join-Path $TargetDir "scripts\node-path.txt"
  [System.IO.File]::WriteAllText($NodePathFile, $NodeExe, (New-Object System.Text.UTF8Encoding($false)))
}
$InstalledHooksPath = Join-Path $TargetDir "hooks.json"
$HooksRaw = Get-Content -Path $InstalledHooksPath -Raw -Encoding UTF8
$HooksPatched = $HooksRaw -replace 'node dist/hook\.mjs', 'scripts\\run-hook.cmd'
[System.IO.File]::WriteAllText($InstalledHooksPath, $HooksPatched, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "[memgraph] Installed successfully to: $TargetDir" -ForegroundColor Green

# Refresh MCP server live if running inside an Antigravity environment
if ($env:ANTIGRAVITY_CSRF_TOKEN) {
  $LsAddr = if ($env:ANTIGRAVITY_LS_ADDRESS) { $env:ANTIGRAVITY_LS_ADDRESS } else { "localhost:5387" }
  try {
    $Headers = @{
      "Content-Type" = "application/json"
      "x-codeium-csrf-token" = $env:ANTIGRAVITY_CSRF_TOKEN
    }
    Invoke-RestMethod -Method Post -Uri "http://$LsAddr/exa.language_server_pb.LanguageServerService/RefreshMcpServers" -Headers $Headers -Body '{"serverName":"memgraph_memgraph"}' -TimeoutSec 4 | Out-Null
    Write-Host "[memgraph] Refreshed MCP server (memgraph_memgraph) live." -ForegroundColor Green
  } catch {
    Write-Host "[memgraph] Note: Restart or reopen Antigravity sidebar to load the updated MCP App." -ForegroundColor Yellow
  }
} else {
  Write-Host "[memgraph] Done! Open Antigravity -> left sidebar 'MemGraph / 个人记忆' or side pane '+' to start." -ForegroundColor Cyan
}
