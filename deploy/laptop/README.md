# Running the RoutePearl demo on an always-on Windows machine

The demo runs as one public HTTPS link, `https://routepearl.<tailnet>.ts.net/map`:

- **Solver:** the FastAPI `server.py` from `truck-drone-time-risk-optimization`, branch `chandra/replan`. It runs on
  `127.0.0.1:8000` and only the machine itself can reach it.
- **Web app:** a production build of `frontend/` from this repo, branch `chandra/replan-ui`. It runs on
  `127.0.0.1:3000`, also machine-only.
- **`routepearl-tunnel.exe`** (source: `../tunnel`) puts both on the internet with Tailscale Funnel. It joins
  Tailscale as **its own device**, separate from any Tailscale app on the machine, with its own key and Funnel
  setting. It sends `/backend/...` to the solver and everything else to the web app, so the web app is built with
  `NEXT_PUBLIC_API_URL=/backend`.

The machine only makes outgoing connections, so this works on a university network: there's no router, open port
or domain to set up.

## One-time Tailscale setup (any browser)

1. **Create a Tailscale account** used only for RoutePearl, for example with a GitHub or university login. Don't
   install the Tailscale app for it: the tunnel program is the device.
2. In that account's admin console:
   - **DNS:** make sure MagicDNS is on, and turn on **HTTPS Certificates**.
   - **Access controls:** the default policy already allows Funnel for members (`"nodeAttrs": [{"target":
     ["autogroup:member"], "attr": ["funnel"]}]`). If you've changed the policy, add that entry back.
   - **Settings → Keys → Generate auth key:** single use, not ephemeral. Copy the `tskey-auth-…` key.

## Install on the machine

1. Install Git, Python 3.13+ and Node.js LTS, ticking "Add to PATH" for Python.
2. Make sure Git can read the private solver repo: run `git clone` on it once and sign in when asked.
3. Copy this folder (`install.ps1`, `run.ps1`, `requirements-solver.txt`, `routepearl-tunnel.exe`) to the machine.
4. In an **administrator** PowerShell, in that folder, run:
   `powershell -ExecutionPolicy Bypass -File .\install.ps1`
   Paste the auth key when asked. When it finishes, it prints the public link.
5. In the admin console, open **Machines → routepearl → Disable key expiry**. Otherwise the device drops off after
   180 days.

**What `install.ps1` does:**
- Clones both branches into `C:\RoutePearl`, builds them, and registers the task **"RoutePearl demo"**.
- The task starts at boot, as your user (not SYSTEM), and runs `run.ps1`, which restarts anything that stops.
- It touches nothing outside `C:\RoutePearl` and that task.

## Update

Push to the two branches, then run on the machine, as administrator:
`powershell -ExecutionPolicy Bypass -File C:\RoutePearl\web\deploy\laptop\install.ps1`

It pulls both branches, rebuilds and restarts. The tunnel keeps its identity, so the link doesn't change.

## Login

The tunnel shows a login page before anything else; the solver API also needs the login. The first time,
`install.ps1` asks for a user name and password and stores them in `C:\RoutePearl\tunnel\login.txt`. That file holds
one line, `user:password`. Only you and administrators can read it, and it is never put in git. A login lasts 7 days
per browser, and `/logout` logs out.

To change the login, edit `login.txt` and restart the task (or rerun `install.ps1`). This logs everyone out. Without
`login.txt` the demo is open to anyone with the link.

## Where things are

| | |
|---|---|
| Logs | `C:\RoutePearl\logs`: `run.log` (starts and restarts), plus `solver`, `web` and `tunnel` logs, each with a `.err.log` |
| Login | `C:\RoutePearl\tunnel\login.txt` |
| Public address | `C:\RoutePearl\tunnel\address.txt` |
| Tunnel identity | `C:\RoutePearl\tunnel\state` (keep it private; deleting it needs a new auth key) |
| Stop / start | Task Scheduler → "RoutePearl demo" (stopping the task leaves its processes; run `install.ps1` to stop and restart cleanly) |
| Remove | Delete the task, delete `C:\RoutePearl`, and remove the `routepearl` device in the admin console |
