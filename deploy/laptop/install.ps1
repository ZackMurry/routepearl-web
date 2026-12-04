# Installs (or updates) the RoutePearl re-planning demo on an always-on Windows machine and puts it on the internet
# with its own Tailscale device. Run from an ADMINISTRATOR PowerShell, in the folder holding this script and
# routepearl-tunnel.exe:
#
#     powershell -ExecutionPolicy Bypass -File .\install.ps1
#
# Safe to run again: that is also how you update (it pulls the latest code on both branches and rebuilds).
# Touches only C:\RoutePearl and its own scheduled task "RoutePearl demo". It does not use or change any
# Tailscale app installed on this machine; the tunnel is a separate device with its own key.
param(
  [string]$Root = 'C:\RoutePearl',
  [string]$SolverRepo = 'https://github.com/NegarJavid/truck-drone-time-risk-optimization.git',
  [string]$SolverBranch = 'chandra/replan',
  [string]$WebRepo = 'https://github.com/ZackMurry/routepearl-web.git',
  [string]$WebBranch = 'chandra/replan-ui'
)
$ErrorActionPreference = 'Stop'
$task = 'RoutePearl demo'
function Step($m) { Write-Host "`n== $m" -ForegroundColor Cyan }
function Fail($m) { Write-Host $m -ForegroundColor Red; exit 1 }
function Run($exe, [string[]]$a, $dir) {   # run a tool, stop on failure
  Push-Location $dir; try { & $exe @a; if ($LASTEXITCODE -ne 0) { Fail "$exe $($a -join ' ') failed ($LASTEXITCODE)" } }
  finally { Pop-Location }
}

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail 'Run this from an administrator PowerShell.' }

# ---------------------------------------------------------------- 1. tools
Step 'Checking Git, Python 3.13+ and Node 20+'
$git = (Get-Command git -ErrorAction SilentlyContinue).Source
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
$npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue).Source
$py = $null
foreach ($c in @(@('py', '-3'), @('python', '-I'))) {   # the Windows launcher's newest 3.x, else python on PATH
  $exe = (Get-Command $c[0] -ErrorAction SilentlyContinue).Source
  if (-not $exe) { continue }
  $v = & $exe $c[1] -c 'import sys; print(sys.version_info[0]*100+sys.version_info[1])' 2>$null
  if ($LASTEXITCODE -eq 0 -and [int]$v -ge 313) {
    $py = & $exe $c[1] -c 'import sys; print(sys.executable)'; break
  }
}
if (-not $git) { Fail 'Git is missing: install it from https://git-scm.com and run this again.' }
if (-not $py) { Fail 'Python 3.13 or newer is missing: install it from https://python.org and run this again.' }
if (-not $node -or -not $npm) { Fail 'Node.js is missing: install the LTS from https://nodejs.org and run this again.' }
$nodeMajor = [int]((& $node --version).TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 20) { Fail "Node $nodeMajor is too old: install the LTS from https://nodejs.org." }
Write-Host "git $git`npython $py`nnode $node"

$exeSrc = Join-Path $PSScriptRoot 'routepearl-tunnel.exe'
if (-not (Test-Path $exeSrc) -and -not (Test-Path "$Root\bin\routepearl-tunnel.exe")) {
  Fail 'routepearl-tunnel.exe must be next to this script (first install).'
}

# ---------------------------------------------------------------- 2. stop a running demo
Step 'Stopping the demo if it is running'
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $task }
$rootPattern = [regex]::Escape($Root)
Get-CimInstance Win32_Process | Where-Object {
  ($_.CommandLine -match $rootPattern -or $_.ExecutablePath -match $rootPattern) -and $_.ProcessId -ne $PID
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
foreach ($port in 3000, 8000) {
  $busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
  if ($busy) {
    $who = (Get-Process -Id $busy[0].OwningProcess -ErrorAction SilentlyContinue).Path
    Fail "Port $port is used by another program ($who). RoutePearl needs 3000 and 8000."
  }
}

# ---------------------------------------------------------------- 3. code
foreach ($r in @(@{ Dir = "$Root\solver"; Url = $SolverRepo; Branch = $SolverBranch },
                 @{ Dir = "$Root\web"; Url = $WebRepo; Branch = $WebBranch })) {
  Step "Code: $($r.Url) ($($r.Branch))"
  if (-not (Test-Path "$($r.Dir)\.git")) {
    New-Item -ItemType Directory -Force $Root | Out-Null
    Run $git @('clone', '--branch', $r.Branch, $r.Url, $r.Dir) $Root
  } else {
    Run $git @('fetch', 'origin') $r.Dir
    Run $git @('checkout', $r.Branch) $r.Dir
    Run $git @('reset', '--hard', "origin/$($r.Branch)") $r.Dir   # the laptop never edits code: match the branch
  }
}

# ---------------------------------------------------------------- 4. solver
Step 'Solver: Python environment'
if (-not (Test-Path "$Root\solver\.venv\Scripts\python.exe")) { Run $py @('-m', 'venv', '.venv') "$Root\solver" }
$vpy = "$Root\solver\.venv\Scripts\python.exe"
Run $vpy @('-m', 'pip', 'install', '-q', '--disable-pip-version-check', '-r',
           "$Root\web\deploy\laptop\requirements-solver.txt") "$Root\solver"

# ---------------------------------------------------------------- 5. web app
Step 'Web app: install and build (a few minutes the first time)'
$fe = "$Root\web\frontend"
Run $npm @('ci', '--no-audit', '--no-fund') $fe
if (Test-Path "$fe\.next") { Remove-Item -Recurse -Force "$fe\.next" }   # a half-written .next makes the build hang
$env:ROUTEPEARL_DEPLOY = '1'            # build despite the type/lint errors already on main
$env:NEXT_PUBLIC_API_URL = '/backend'   # the tunnel sends /backend/... to the solver
$env:NEXT_TELEMETRY_DISABLED = '1'
Run $npm @('run', 'build') $fe

# ---------------------------------------------------------------- 6. tunnel
Step 'Tunnel'
New-Item -ItemType Directory -Force "$Root\bin", "$Root\tunnel", "$Root\logs" | Out-Null
if (Test-Path $exeSrc) { Copy-Item $exeSrc "$Root\bin\routepearl-tunnel.exe" -Force }
Copy-Item "$Root\web\deploy\laptop\run.ps1" "$Root\bin\run.ps1" -Force
@{ node = $node } | ConvertTo-Json | Set-Content -Encoding utf8 "$Root\run-config.json"

if (-not (Test-Path "$Root\tunnel\state") -and -not (Test-Path "$Root\tunnel\authkey.txt")) {
  Write-Host 'Paste the Tailscale auth key for the RoutePearl tailnet (tskey-auth-...), then press Enter:'
  $key = (Read-Host).Trim()
  if (-not $key.StartsWith('tskey-')) { Fail 'That does not look like a Tailscale auth key.' }
  Set-Content -NoNewline -Encoding ascii "$Root\tunnel\authkey.txt" $key
}
if (-not (Test-Path "$Root\tunnel\login.txt")) {
  # The login page in front of the demo. Stored only on this machine (never in git).
  $u = (Read-Host 'Login user name for the demo (Enter = admin)').Trim()
  if (-not $u) { $u = 'admin' }
  $p = [Net.NetworkCredential]::new('', (Read-Host 'Login password' -AsSecureString)).Password
  if (-not $p -or $u.Contains(':')) { Fail 'Need a password, and a user name without ":".' }
  Set-Content -NoNewline -Encoding ascii "$Root\tunnel\login.txt" "$($u):$p"
}
# Only this user and administrators may read the tunnel folder (auth key, device keys, login).
icacls "$Root\tunnel" /inheritance:r /grant:r "$($env:USERDOMAIN)\$($env:USERNAME):(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" | Out-Null

# ---------------------------------------------------------------- 7. start at boot, as this user (not SYSTEM)
Step "Scheduled task '$task'"
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $Root `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Root\bin\run.ps1`" -Root `"$Root`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Force | Out-Null
Remove-Item "$Root\tunnel\address.txt" -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName $task

# ---------------------------------------------------------------- 8. check
Step 'Waiting for the demo to come up'
function Up($url) { try { (Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch { $false } }
$ok = $false
for ($i = 0; $i -lt 60 -and -not $ok; $i++) {
  Start-Sleep -Seconds 3
  $ok = (Up 'http://127.0.0.1:8000/docs') -and (Up 'http://127.0.0.1:3000/map') -and (Test-Path "$Root\tunnel\address.txt")
}
if (-not $ok) {
  Write-Host "Not up after 3 minutes. Look at $Root\logs (tunnel.err.log, solver.err.log, web.err.log)." -ForegroundColor Yellow
  exit 1
}
# A successful start has stored the device identity; the one-time key is no longer needed.
Remove-Item "$Root\tunnel\authkey.txt" -ErrorAction SilentlyContinue
$address = (Get-Content "$Root\tunnel\address.txt").Trim()
Write-Host "`nRoutePearl demo is live:  $address/map" -ForegroundColor Green
Write-Host "Visitors log in with the user name and password in $Root\tunnel\login.txt."
Write-Host 'The first visit after a restart can take ~30 s while Tailscale gets the HTTPS certificate.'
