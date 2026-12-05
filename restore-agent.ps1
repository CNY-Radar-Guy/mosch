# Restores everything the "Pause agent & free GPU" action paused, from data\pause-snapshot.json.
# Called by server.js (auto-restore / Resume now / app start) and by watchdog.ps1 if the app dies.
# Relaunches the agent with its own start script. Never edits the agent's files.
param([string]$Reason = 'manual')
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Data = Join-Path $Root 'data'; $Logs = Join-Path $Root 'logs'
$Snap = Join-Path $Data 'pause-snapshot.json'
$Lock = Join-Path $Data 'restore.lock'
$Out  = Join-Path $Data 'last-restore.json'
$PLog = Join-Path $Logs 'pause-log.jsonl'
$Cfg = Get-Content -Raw (Join-Path $Data 'runtime-config.json') | ConvertFrom-Json   # written by server.js at startup
$Ollama = $Cfg.ollama
New-Item -ItemType Directory -Force $Logs | Out-Null
function PLog($o) { $o['t'] = (Get-Date).ToUniversalTime().ToString('o'); Add-Content -Path $PLog -Value ($o | ConvertTo-Json -Compress -Depth 5) -Encoding utf8 }
function AgentUp { try { (Invoke-RestMethod ($Cfg.agentUrl + $Cfg.agentHealthPath) -TimeoutSec 2).ok -eq $true } catch { $false } }
function Norm($s) { ("$s" -replace '\s+', ' ').Trim() }
function WmiStart($cmd, $cwd) {
  $si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=$cmd; CurrentDirectory=$cwd; ProcessStartupInformation=$si}
  return [int]$r.ProcessId
}
function PortOwners { $h=@{}; foreach ($p in @($Cfg.keepPorts)) { $c = Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue | Select-Object -First 1; $h["$p"] = if ($c) { [int]$c.OwningProcess } else { $null } }; $h }

# single-flight lock
try { $fs = [IO.File]::Open($Lock, 'OpenOrCreate', 'ReadWrite', 'None') } catch { 'restore already running'; exit 0 }
try {
  $s = $null; try { $s = Get-Content -Raw $Snap | ConvertFrom-Json } catch {}
  if (-not $s -or @('paused','pausing','restoring') -notcontains $s.status) { 'nothing to restore'; exit 0 }
  $s.status = 'restoring'; $s | ConvertTo-Json -Depth 8 | Set-Content -Path $Snap -Encoding utf8
  PLog @{ ev = 'restore_running'; reason = $Reason }
  $res = [ordered]@{ ok = $false; reason = $Reason; started = (Get-Date).ToString('o'); steps = @() }
  $sideBefore = PortOwners

  # 1) unload models loaded now that were not loaded before the pause 
  $before = @($s.ollamaLoaded | ForEach-Object { $_.name })
  try { $now = @((Invoke-RestMethod "$Ollama/api/ps" -TimeoutSec 5).models | ForEach-Object { $_.name }) } catch { $now = @() }
  foreach ($m in $now) { if ($before -notcontains $m) {
    try { Invoke-RestMethod "$Ollama/api/generate" -Method Post -ContentType 'application/json' -Body (@{ model = $m; keep_alive = 0 } | ConvertTo-Json) -TimeoutSec 60 | Out-Null; $res.steps += "unloaded $m" } catch { $res.steps += "unload $m failed: $($_.Exception.Message)" } } }

  # 2) relaunch the agent as recorded (its own start script, hidden, outside any job)
  if ($s.agent) {
    if (AgentUp) { $res.steps += 'agent already healthy; not relaunched' }
    else {
      $cmd = 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $s.agent.startScript + '" ' + $s.agent.startArgs
      $lp = WmiStart $cmd $s.agent.cwd; $res.steps += "launched the agent start script (launcher pid $lp)"
      for ($i = 0; $i -lt 90 -and -not (AgentUp); $i++) { Start-Sleep -Seconds 1 }
      if (-not (AgentUp)) {
        $lp2 = WmiStart $s.agent.commandLine $s.agent.cwd; $res.steps += "fallback: launched recorded command line directly (pid $lp2)"
        for ($i = 0; $i -lt 60 -and -not (AgentUp); $i++) { Start-Sleep -Seconds 1 }
      }
    }
    $rx = $Cfg.agentCmdlineRegex
    $np = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match $rx })
    $res.agent = [ordered]@{ healthy = (AgentUp); pids = @($np | ForEach-Object { $_.ProcessId }); commandLine = ($np | Select-Object -First 1).CommandLine; snapshotCommandLine = $s.agent.commandLine }
    $res.agent.sameCommandLine = ((Norm $res.agent.commandLine) -eq (Norm $s.agent.commandLine))
    try { $h = Invoke-RestMethod ($Cfg.agentUrl + $Cfg.agentHealthPath) -TimeoutSec 3; $res.agent.healthPid = $h.pid } catch {}
  } else { $res.steps += 'the agent was not running at pause time; not started'; $res.agent = @{ healthy = (AgentUp); notRunningAtPause = $true } }

  # 3) reload previously loaded Ollama models (detached so a slow cold load doesn't block)
  foreach ($m in $s.ollamaLoaded) {
    $ka = '30m'; try { $sec = [int](([DateTimeOffset]::Parse($m.expires_at)) - [DateTimeOffset]::Now).TotalSeconds; if ($sec -gt 600) { $ka = "${sec}s" } } catch {}
    $ps = "try { Invoke-RestMethod '" + $Ollama + "/api/generate' -Method Post -ContentType 'application/json' -Body '" + (@{ model = $m.name; keep_alive = $ka } | ConvertTo-Json -Compress) + "' -TimeoutSec 900 | Out-Null; Add-Content -Path '" + $PLog + "' -Value ('{""ev"":""model_reloaded"",""model"":""" + $m.name + """}') } catch { Add-Content -Path '" + $PLog + "' -Value ('{""ev"":""model_reload_failed"",""model"":""" + $m.name + """}') }"
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($ps))
    $null = WmiStart ("powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $enc") $Root
    $res.steps += "reloading $($m.name) (keep_alive $ka)"
  }

  $sideAfter = PortOwners
  $res.sidecars = [ordered]@{ before = $sideBefore; after = $sideAfter; untouched = (($sideBefore | ConvertTo-Json -Compress) -eq ($sideAfter | ConvertTo-Json -Compress)) }
  $res.ok = [bool]($res.agent.healthy -or ($s.agent -eq $null))
  $res.finished = (Get-Date).ToString('o')
  $res | ConvertTo-Json -Depth 6 | Set-Content -Path $Out -Encoding utf8
  $s.status = if ($res.ok) { 'restored' } else { 'restore_failed' }
  $s | Add-Member -NotePropertyName restoredAt -NotePropertyValue (Get-Date).ToString('o') -Force
  $s | ConvertTo-Json -Depth 8 | Set-Content -Path $Snap -Encoding utf8
  Copy-Item $Snap (Join-Path $Logs ('pause-snapshot-' + (Get-Date).ToString('yyyyMMdd-HHmmss') + '.json'))
  PLog @{ ev = 'restore_done'; ok = $res.ok; agent_healthy = $res.agent.healthy; same_cmd = $res.agent.sameCommandLine; reason = $Reason }
  $res | ConvertTo-Json -Depth 6 -Compress
} finally { $fs.Close(); Remove-Item $Lock -ErrorAction SilentlyContinue }
