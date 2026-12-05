# [OUROBOROS-R1 20261205] MOSCH Ouroboros apply gate.
# Applies ONE proposal that John has approved, then proves agent pause-and-restore still works.
# If any check fails, every file is restored from the backup and the agent is restored.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File apply-gate.ps1 -ProposalId OB-C001-P1 -DryRun
#   powershell -NoProfile -ExecutionPolicy Bypass -File apply-gate.ps1 -ProposalId OB-C001-P1
#
# Rules (see ..\README.md): status must be "approved" with approval.by = "John"; the change must be staged under
# proposals\<id>\files\ mirroring paths relative to the MOSCH folder; protected files are never touched.
# the agent is only paused and restored through MOSCH's own /api/pause and /api/resume path (approved by John). The gate
# never restarts the agent directly, never touches the agent tasks or settings, and never touches the connected robot.
param(
  [Parameter(Mandatory = $true)][string]$ProposalId,
  [switch]$DryRun,
  [switch]$SkipHeartbeatTest
)
$ErrorActionPreference = 'Stop'
$Ouro = Split-Path -Parent $PSScriptRoot
$Root = Split-Path -Parent $Ouro
$Base = 'http://127.0.0.1:8790'
$AgentHealth = $(if ($env:AGENT_URL) { $env:AGENT_URL } else { 'http://127.0.0.1:8765' }) + '/api/health'
$TaskName = 'Mosh-App'
$Node = (Get-Command node -ErrorAction Stop).Source
$Protected = @('restore-agent.ps1', 'watchdog.ps1', 'run-hidden.vbs', 'open-mosh.vbs', 'data\', 'logs\', 'ouroboros\', 'public\revisions.json')
$ServerSide = @('server.js', 'package.json')
$PropFile = Join-Path $Ouro "proposals\$ProposalId.json"
$Stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
$LogDir = Join-Path $Ouro 'logs'; New-Item -ItemType Directory -Force $LogDir | Out-Null
$Log = Join-Path $LogDir "gate-$ProposalId-$Stamp.log"
function L($m) { $line = (Get-Date).ToString('s') + ' ' + $m; Add-Content -Path $Log -Value $line; Write-Host $line }
function J($o) { $o | ConvertTo-Json -Depth 12 }
function Api($method, $path, $body) {
  $p = @{ Uri = $Base + $path; Method = $method; TimeoutSec = 300; UseBasicParsing = $true }
  if ($body -ne $null) { $p.Body = (J $body); $p.ContentType = 'application/json' }
  try { $r = Invoke-WebRequest @p; return @{ code = [int]$r.StatusCode; json = ($r.Content | ConvertFrom-Json) } }
  catch { $resp = $_.Exception.Response; if ($resp) { $code = [int]$resp.StatusCode; try { $sr = New-Object IO.StreamReader($resp.GetResponseStream()); $txt = $sr.ReadToEnd(); return @{ code = $code; json = ($txt | ConvertFrom-Json) } } catch { return @{ code = $code; json = $null } } }; return @{ code = 0; json = $null; err = $_.Exception.Message } }
}
function Status() { (Api 'GET' '/api/status' $null).json }
function AgentUp() { try { $r = Invoke-RestMethod $AgentHealth -TimeoutSec 10; return [bool]$r.ok } catch { return $false } }
function SaveProp($p) { $t = "$PropFile.tmp"; (J $p) | Set-Content -Path $t -Encoding UTF8; Move-Item -Force $t $PropFile }
function AddHistory($p, $status, $note) { $h = @($p.history); $h += [pscustomobject]@{ at = (Get-Date).ToString('o'); status = $status; by = 'apply-gate'; note = $note }; $p.history = $h }
function WaitFor([scriptblock]$cond, [int]$sec, [switch]$Heartbeat) {
  $end = (Get-Date).AddSeconds($sec)
  while ((Get-Date) -lt $end) { if ($Heartbeat) { Api 'POST' '/api/pause/heartbeat' @{} | Out-Null }; if (& $cond) { return $true }; Start-Sleep -Seconds 3 }
  return $false
}
function RestartApp() {
  L "restarting $TaskName task (approved for MOSCH only)"
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*\mosh\server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 2
  Start-ScheduledTask -TaskName $TaskName
  if (-not (WaitFor { (Api 'GET' '/api/alive' $null).code -eq 200 } 60)) { throw 'MOSCH did not come back after restart' }
}
function EnsureAgentRestored($why) {
  $s = Status
  if ($s -and $s.pause) { L "restoring the agent via MOSCH ($why)"; Api 'POST' '/api/resume' @{ reason = "ouroboros gate: $why" } | Out-Null }
  [void](WaitFor { $x = Status; $x -and -not $x.pause -and $x.agent.running } 240)
}

# ---------- 1. proposal must be approved by John ----------
if (-not (Test-Path $PropFile)) { throw "no such proposal: $ProposalId" }
$prop = Get-Content $PropFile -Raw | ConvertFrom-Json
L "proposal $ProposalId status=$($prop.status) approved_by=$($prop.approval.by)"
if ($prop.status -ne 'approved') { L "REFUSED: status is '$($prop.status)', only 'approved' proposals can be applied"; exit 3 }
if ($prop.approval.by -ne 'John' -or -not $prop.approval.at) { L 'REFUSED: approval must name John and carry a time'; exit 3 }
$patch = Join-Path $Ouro ("proposals\$ProposalId\files")
if (-not (Test-Path $patch)) { L "REFUSED: no staged files at proposals\$ProposalId\files"; exit 3 }
$files = Get-ChildItem $patch -Recurse -File | ForEach-Object { $_.FullName.Substring($patch.Length + 1) }
if (-not $files) { L 'REFUSED: staged change is empty'; exit 3 }
foreach ($f in $files) {
  if ($f -match '\.\.' -or [IO.Path]::IsPathRooted($f)) { L "REFUSED: bad path $f"; exit 3 }
  foreach ($pr in $Protected) { if ($f -eq $pr -or $f.StartsWith($pr)) { L "REFUSED: $f is protected"; exit 3 } }
}
$needsRestart = @($files | Where-Object { $ServerSide -contains $_ }).Count -gt 0
L ('files: ' + ($files -join ', ') + "; server restart needed: $needsRestart")

# ---------- 2. preflight: MOSCH up, the agent up, nothing paused ----------
$s0 = Status
if (-not $s0 -or -not $s0.ok) { L 'REFUSED: MOSCH /api/status not ok'; exit 4 }
if ($s0.pause) { L 'REFUSED: the agent is currently paused; apply only when it is running'; exit 4 }
if (-not $s0.agent.running -or -not (AgentUp)) { L 'REFUSED: the agent is not healthy before the change; not touching anything'; exit 4 }
if ($DryRun) { L 'DRY RUN: checks passed; would back up, copy the files, run the pause-and-restore gate, and roll back on failure'; exit 0 }

# ---------- 3. backup ----------
$bk = Join-Path $Ouro "backups\$ProposalId-$Stamp"; New-Item -ItemType Directory -Force $bk | Out-Null
$manifest = @()
foreach ($f in $files) {
  $dst = Join-Path $Root $f; $exists = Test-Path $dst
  if ($exists) { $b = Join-Path $bk $f; New-Item -ItemType Directory -Force (Split-Path $b) | Out-Null; Copy-Item $dst $b -Force }
  $manifest += [pscustomobject]@{ file = $f; existed = $exists }
}
(J $manifest) | Set-Content (Join-Path $bk 'manifest.json') -Encoding UTF8
Copy-Item $PropFile (Join-Path $bk "$ProposalId.json")
L "backup: $bk"
function Rollback($why) {
  L "ROLLBACK: $why"
  foreach ($m in $manifest) { $dst = Join-Path $Root $m.file; if ($m.existed) { Copy-Item (Join-Path $bk $m.file) $dst -Force } elseif (Test-Path $dst) { Remove-Item $dst -Force } }
  try { if ($needsRestart) { RestartApp } } catch { L "rollback restart problem: $($_.Exception.Message)" }
  EnsureAgentRestored 'rollback'
  $p = Get-Content $PropFile -Raw | ConvertFrom-Json
  $p.status = 'rolled-back'; $p.apply.backup = $bk.Substring($Root.Length + 1); $p.apply.gate_log = $Log.Substring($Root.Length + 1)
  AddHistory $p 'rolled-back' $why; SaveProp $p
  L "rolled back; agent running: $(AgentUp)"
  exit 1
}

try {
  # ---------- 4. apply ----------
  foreach ($f in $files) { $dst = Join-Path $Root $f; New-Item -ItemType Directory -Force (Split-Path $dst) | Out-Null; Copy-Item (Join-Path $patch $f) $dst -Force }
  if ($files -contains 'server.js') { & $Node --check (Join-Path $Root 'server.js'); if ($LASTEXITCODE) { Rollback 'server.js failed syntax check' } }
  if ($needsRestart) { RestartApp }

  # ---------- 5. checks ----------
  $page = Invoke-WebRequest "$Base/" -UseBasicParsing -TimeoutSec 30
  if ($page.StatusCode -ne 200) { Rollback "page returned $($page.StatusCode)" }
  foreach ($a in @('/ouroboros.js', '/revisions.json', '/sw.js', '/api/bots', '/api/models')) { $r = Api 'GET' $a $null; if ($a -like '/api/*') { if ($r.code -ne 200) { Rollback "$a returned $($r.code)" } } }
  $s1 = Status; if (-not $s1.ok -or -not $s1.agent.running) { Rollback 'status not ok after apply' }
  $src = Get-Content (Join-Path $Root 'server.js') -Raw
  foreach ($needle in @('safetyGuard', '/api/pause', '/api/resume', '/api/pause/heartbeat', '/api/pause/beacon', 'restore-agent.ps1', 'stale pause snapshot')) {
    if ($src -notlike "*$needle*") { Rollback "pause-and-restore code is missing '$needle'" }
  }
  # 5a. pause the agent for MOSCH, verify, restore, verify healthy
  L 'gate: pause the agent for MOSCH'
  $pr = Api 'POST' '/api/pause' @{ keepModel = $null }
  if ($pr.code -eq 409) { EnsureAgentRestored 'pause refused'; Rollback ("pause refused by the robot safety guard: " + $pr.json.error + ' (cannot verify; try again later)') }
  if ($pr.code -ne 200 -or -not $pr.json.ok) { EnsureAgentRestored 'pause failed'; Rollback ('pause failed: ' + ($pr.json | ConvertTo-Json -Compress)) }
  if (-not (WaitFor { $x = Status; $x.pause -and $x.pause.status -eq 'paused' -and -not $x.agent.running } 60 -Heartbeat)) { EnsureAgentRestored 'pause not verified'; Rollback 'pause not verified' }
  L 'gate: paused verified; restoring'
  Api 'POST' '/api/resume' @{ reason = 'ouroboros gate check' } | Out-Null
  if (-not (WaitFor { $x = Status; -not $x.pause -and $x.agent.running -and (AgentUp) } 240)) { Rollback 'the agent did not come back healthy after restore' }
  $lr = (Status).lastRestore; if ($lr -and $lr.ok -eq $false) { Rollback 'restore script reported a failure' }
  L 'gate: restore verified, the agent healthy'
  # 5b. heartbeat auto-restore (what happens if the tab closes)
  if (-not $SkipHeartbeatTest) {
    L 'gate: pause again and stop heartbeats; expect automatic restore'
    $pr = Api 'POST' '/api/pause' @{ keepModel = $null }
    if ($pr.code -ne 200) { EnsureAgentRestored 'second pause failed'; Rollback 'second pause failed' }
    Api 'POST' '/api/pause/heartbeat' @{} | Out-Null
    if (-not (WaitFor { $x = Status; -not $x.pause -and $x.agent.running -and (AgentUp) } 330)) { EnsureAgentRestored 'auto-restore missing'; Rollback 'heartbeat auto-restore did not bring the agent back' }
    L 'gate: heartbeat auto-restore verified, the agent healthy'
  }
} catch {
  $msg = $_.Exception.Message
  EnsureAgentRestored 'exception'
  Rollback "exception: $msg"
}

# ---------- 6. success ----------
$p = Get-Content $PropFile -Raw | ConvertFrom-Json
$p.status = 'applied'; $p.apply.applied_at = (Get-Date).ToString('o'); $p.apply.backup = $bk.Substring($Root.Length + 1); $p.apply.gate_log = $Log.Substring($Root.Length + 1)
AddHistory $p 'applied' 'all gate checks passed'; SaveProp $p
& $Node (Join-Path $PSScriptRoot 'append-cycle.js') applied $PropFile
L "APPLIED $ProposalId; agent running: $(AgentUp)"
exit 0
