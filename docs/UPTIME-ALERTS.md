# External 1-Minute Uptime Monitoring (2 Consecutive Failure Alert)

`scripts/health-watchdog.sh` runs *inside* the Azure VM (so it cannot alert if the VM loses network power or reboots). Always keep an external monitor running outside the VM.

## Option A — Zero-Cost Free 1-Minute External Monitor (Recommended)
1. Sign up on **UptimeRobot** Free (`50` monitors, **1-minute** interval — wait: confirm whether free tier interval is 5 min or use **BetterStack** / **HetrixTools** / **Freshping** which provide **1-minute HTTP checks free**!).
2. Configure Monitor:
   - **Type:** HTTP(S) Keyword / JSON
   - **URL:** `https://www.webglut.me/api/health/live`
   - **Check interval:** `60 seconds` (`1 minute`)
   - **Confirmation / Alert threshold:** `2` consecutive failed checks before paging
   - **Keyword required:** `"ok":true`
   - **Timeout:** `8 seconds`
   - **Alert contact:** Your email + Telegram/Discord/Slack webhook.

## Option B — Built-In External Script & GitHub Workflow
- Script: `webglut-site/scripts/external-uptime-probe.mjs`
- Probes `UPTIME_TARGET_URL` twice (`retryDelayMs = 15s`) before firing `UPTIME_ALERT_WEBHOOK_URL`.
- GitHub Actions workflow: `.github/workflows/uptime-monitor.yml` (runs every 5 min from GitHub runners outside Azure VM; add `UPTIME_ALERT_WEBHOOK_URL` to GitHub Repository Secrets).
