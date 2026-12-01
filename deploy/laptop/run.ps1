# Keeps the RoutePearl demo running: the solver, the web app and the Tailscale tunnel. Started at boot by the
# scheduled task "RoutePearl demo" (see install.ps1). Restarts any of the three that stops. Logs: <root>\logs.
param([string]$Root = 'C:\RoutePearl')
$ErrorActionPreference = 'Stop'
$cfg  = Get-Content "$Root\run-config.json" -Raw | ConvertFrom-Json   # written by install.ps1 (full tool paths)
$logs = "$Root\logs"
New-Item -ItemType Directory -Force $logs | Out-Null
$env:PYTHONIOENCODING = 'utf-8'
$env:NEXT_TELEMETRY_DISABLED = '1'
$env:NODE_ENV = 'production'

function Say($m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m" | Add-Content "$logs\run.log" }

$apps = @(
  @{ Name = 'solver'; File = "$Root\solver\.venv\Scripts\python.exe"; Dir = "$Root\solver"
     Args = '-m uvicorn server:app --host 127.0.0.1 --port 8000' },
  @{ Name = 'web'; File = $cfg.node; Dir = "$Root\web\frontend"
     # absolute path, so install.ps1 can find (and stop) it by the root folder in its command line
     Args = "`"$Root\web\frontend\node_modules\next\dist\bin\next`" start -H 127.0.0.1 -p 3000" },
  @{ Name = 'tunnel'; File = "$Root\bin\routepearl-tunnel.exe"; Dir = "$Root\tunnel"
     Args = "-dir `"$Root\tunnel`"" }
)

function Start-App($a) {
  $out = "$logs\$($a.Name).log"; $err = "$logs\$($a.Name).err.log"
  try {
    if (-not (Test-Path $a.File)) { throw "$($a.File) is missing (removed by antivirus?)" }
    foreach ($f in $out, $err) {   # keep the previous run's log, one generation
      if (Test-Path $f) { Move-Item $f "$f.prev" -Force }
    }
    $p = Start-Process -FilePath $a.File -ArgumentList $a.Args -WorkingDirectory $a.Dir -WindowStyle Hidden `
      -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
    $null = $p.Handle   # keep the handle so ExitCode is readable later
    Say "started $($a.Name) (pid $($p.Id))"
    return $p
  } catch {
    # Never let one part take the others down: log why, and try again on the next round.
    Say "could not start $($a.Name): $($_.Exception.Message)"
    return $null
  }
}

Say 'run.ps1 start'
$procs = @{}
foreach ($a in $apps) { $procs[$a.Name] = Start-App $a }
while ($true) {
  Start-Sleep -Seconds 15
  foreach ($a in $apps) {
    $p = $procs[$a.Name]
    if ($null -eq $p -or $p.HasExited) {
      if ($p) { Say "$($a.Name) stopped (exit $($p.ExitCode)); restarting" }
      Start-Sleep -Seconds 5
      $procs[$a.Name] = Start-App $a
    }
  }
}
