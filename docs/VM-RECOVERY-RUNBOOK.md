# LeadGlut VM SSH, Deploy (`lgd`) & Web Recovery Runbook

Non-destructive operational procedures for `leadglut-vm` (`98.70.48.223`, user `azureuser`).

> **Hard Safety Rules**
> - Never restart, stop, or run `pm2 kill` on `leadglut-whatsapp` during web recovery or deployment.
> - Never run `git clean`, `git checkout -- .`, or delete `whatsapp-server/RemoteAuth-*`, `whatsapp-server/instagram-sessions/`, `whatsapp-server/.gm_auth/`, `.env*`, or live database collections.

---

## 1. Local SSH & `lgd` Deploy Fixes
- **SSH Config (`~/.ssh/config`)**: Uses `Host leadglut-vm` (`98.70.48.223`, user `azureuser`) with both `~/.ssh/leadglut_vm` and fallback `~/.ssh/leadglut-vm_key.pem`, `IdentitiesOnly yes`, `ConnectTimeout 15`, `ConnectionAttempts 2`, `ServerAliveInterval 15`, `ServerAliveCountMax 6`, and `TCPKeepAlive yes`.
- **Safe Deploy (`deploy.sh` / `lgd`)**:
  - Auto-resolves an existing SSH key (`DEPLOY_SSH_KEY`, `~/.ssh/leadglut_vm`, `~/.ssh/leadglut-vm_key.pem`, `~/.ssh/id_ed25519`, `~/.ssh/id_rsa`) and fails fast if missing.
  - Verifies SSH handshake reachability **before** running `rsync`.
  - Runs `scripts/vm-release.sh` with memory-capped `NODE_OPTIONS="--max-old-space-size=900 --dns-result-order=ipv4first"` and `TARGET_PM2_APP=leadglut-web` so only `leadglut-web` reloads and `leadglut-whatsapp` stays untouched.

Override key or target host manually if needed:

```bash
DEPLOY_SSH_KEY=~/.ssh/leadglut-vm_key.pem lgd
```

---

## 2. Non-Destructive `leadglut-web` Recovery (Run on VM / Serial Console)
When SSH works or once logged into Azure Serial Console, inspect health read-only first:

```bash
bash ~/LeadGlut/webglut-site/scripts/recover-leadglut-web.sh --check-only
```

Recover **only `leadglut-web`** (checks `pm2 status`, `nginx -t`, `http://127.0.0.1:3000/api/health/live`, flushes stale `.next/server/route-cache`, restarts only `leadglut-web --update-env`, and verifies `200 OK`):

```bash
bash ~/LeadGlut/webglut-site/scripts/recover-leadglut-web.sh
```

Or run the equivalent manual sequence on `leadglut-vm`:

```bash
pm2 status
sudo nginx -t
curl -i --max-time 5 http://127.0.0.1:3000/api/health/live
rm -rf ~/LeadGlut/webglut-site/.next/server/route-cache ~/LeadGlut/webglut-site/.next/cache/fetch-cache
pm2 startOrRestart ~/LeadGlut/ecosystem.config.js --only leadglut-web --update-env
curl -fsS --max-time 5 http://127.0.0.1:3000/api/health/live
```

*(Run `sudo systemctl reload nginx` only if `sudo nginx -t` passes cleanly and Nginx itself stalled.)*

---

## 3. Azure Portal Checklist When Port 22 Closes or Stalls During Banner Exchange
If `ssh leadglut-vm` reports `Connection closed by 98.70.48.223 port 22` or `Connection timed out during banner exchange` even while TCP port 22 accepts SYN packets:

1. **Networking -> Network Security Group (NSG) & Effective Security Rules**:
   - Confirm inbound **Allow** rules exist for TCP `22` (`SSH`), `80` (`HTTP`), and `443` (`HTTPS`) without a higher-priority `Deny` rule.
2. **Help -> Boot diagnostics -> Serial console**:
   - Sign in as `azureuser` and inspect memory/kernel pressure (especially after an uncapped build):
     ```bash
     free -m
     dmesg -T | grep -i -E 'oom|killed|out of memory' | tail -n 20
     sudo systemctl status ssh nginx
     sudo ss -tlnp | grep -E '22|80|443|3000|3101'
     pm2 status
     ```
   - If memory is full (`free -m`), stop non-essential heavy staging processes temporarily (`pm2 stop leadglut-staging-whatsapp leadglut-staging-web leadglut-staging-discovery` — leave `leadglut-whatsapp` alone), verify `.env` & session folders are intact, and run `bash ~/LeadGlut/webglut-site/scripts/recover-leadglut-web.sh`.
   - If `fail2ban` or `sshd` dropped connections: `sudo systemctl restart ssh` and `sudo fail2ban-client status sshd` (if installed).
3. **Help -> Reset password -> Reset SSH public key** (only if SSH rejects all local keys):
   - Paste `~/.ssh/leadglut_vm.pub` (or `Reset configuration only` for `sshd`) for username `azureuser`. This repairs SSH access without altering OS data or session files.
4. **Overview -> Restart** (last resort only if the guest OS / Serial Console is completely frozen due to swap/OOM):
   - Wait 60–90 seconds after VM reboot, check `ssh leadglut-vm`, verify `pm2 status`, run `pm2 startOrRestart ~/LeadGlut/ecosystem.config.js --update-env` only for offline apps, and verify `https://webglut.me/api/health`.
