# Started (outside the app's job) when the agent is paused. If the chat app stops answering for 60 s while
# the pause snapshot is still 'paused', it runs restore-agent.ps1 itself. Exits once the pause is over.
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Snap = Join-Path $Root 'data\pause-snapshot.json'
$Cfg = Get-Content -Raw (Join-Path $Root 'data\runtime-config.json') | ConvertFrom-Json
$miss = 0
while ($true) {
  Start-Sleep -Seconds 10
  $st = $null; try { $st = (Get-Content -Raw $Snap | ConvertFrom-Json).status } catch {}
  if (@('paused','pausing') -notcontains $st) { exit 0 }
  $alive = $false; try { $alive = (Invoke-RestMethod ("http://127.0.0.1:$($Cfg.port)/api/alive") -TimeoutSec 4).ok } catch {}
  if ($alive) { $miss = 0 } else { $miss++ }
  if ($miss -ge 6) { & (Join-Path $Root 'restore-agent.ps1') -Reason 'watchdog: chat app not responding'; exit 0 }
}
