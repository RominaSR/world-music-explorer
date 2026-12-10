# Security case study: from a leaked API secret to a secure-by-design app

[⬅ Back to README](../README.md)

This repository started in February 2025 as a small Flask demo. In December 2026, a review of my own GitHub account found that it had **leaked its Spotify API credentials**. This document is the incident report and the account of how the app was rebuilt so that the same mistake cannot happen again.

## 1. Incident summary

| | |
|---|---|
| **What** | Spotify `CLIENT_ID` and `CLIENT_SECRET` hard-coded in `app.py` and committed to a public repository |
| **Exposure window** | Present in the code on 22–23 Feb 2025, then replaced by placeholders, but still readable in the **Git history** until Dec 2026 |
| **Found by** | Self-review of all public repositories (manual review + history search) |
| **Impact** | An attacker could call the Spotify Web API as this app (Client Credentials scope: public catalogue data only, no user data). Main risks: quota abuse, the app being blocked, reputational damage |
| **Status** | History purged; old Spotify app abandoned and replaced by a new one with new credentials; preventive controls in place |

### Why "I replaced it with XXXX" was not enough

Removing a secret in a new commit does not remove it from the repository: every previous version stays in the history, and anyone can browse it (`git log -p`). Automated scanners crawl public GitHub for exactly this. **Once a secret has been pushed, it must be considered compromised.**

## 2. Response

| Step | Action | Why |
|---|---|---|
| 1. Contain | **Rotate** the client secret (here: the old Spotify app was abandoned and a new app created, with new credentials) | The only step that actually neutralises the leak: the old value is no longer used anywhere |
| 2. Eradicate | Rewrite the history with `git filter-repo --replace-text` and force-push; verify with a fresh clone that no trace remains | Removes the value from the public history (a backup bundle of the original history was kept) |
| 3. Fix the cause | Credentials only in the host's encrypted secrets (Cloudflare) and in a git-ignored `.dev.vars` locally; `.dev.vars.example` as a template | Code can no longer carry secrets |
| 4. Prevent | `gitleaks` as a **pre-commit hook** (blocks the commit locally) and in **CI** on the full history | Two independent safety nets |
| 5. Review the rest | Same check run on every other repository of the account | A leak is rarely alone |

```bash
# Step 2, as run (secret values replaced here)
git bundle create backup.bundle --all                   # keep a copy of the original history
printf 'OLD_ID==>REMOVED_CLIENT_ID\nOLD_SECRET==>REMOVED_CLIENT_SECRET\n' > secrets.txt
git filter-repo --replace-text secrets.txt              # rewrite every commit
git log -p --all | grep -c OLD_SECRET                   # → 0
git push --force origin main
```

## 3. Hardening of the rebuilt app

The app was first rebuilt in Flask, then moved to **Cloudflare Pages** (static site + serverless functions): no server to patch, HTTPS by default, and secrets stored encrypted by the platform.

| Risk | Control |
|---|---|
| Secrets in code | Read from `context.env` (Cloudflare encrypted secrets); the app runs without Spotify and says so instead of crashing |
| Injection through user input | **Allow-list** validation: only real ISO 3166 country codes are accepted, before any upstream call; everything else → `400` |
| Cross-site scripting (XSS) | API data is inserted with `textContent`, never `innerHTML`; a test feeds an XSS payload as an artist name; malformed playlist ids are dropped on the server and re-checked in the browser |
| Clickjacking / content injection | Strict **Content-Security-Policy** (`frame-ancestors 'none'`, scripts only from self and one pinned CDN, frames only from `open.spotify.com`), `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS, set in `public/_headers` |
| Abuse / denial of service | 6-hour **edge cache** (Cache API, complete answers only) and a Cloudflare **rate-limiting rule** on `/api/*` |
| Hanging on a slow upstream | 8-second timeout on every outbound call (`AbortSignal.timeout`) |
| Information disclosure | Generic error messages; upstream errors become user-friendly warnings |
| Vulnerable dependencies | **No runtime dependencies at all**: only built-in Web APIs (`fetch`, `caches`) |
| Third-party embeds | Spotify players in sandboxed iframes |

## 4. Lessons

- **A secret that has been pushed is compromised.** Rotate first, clean second.
- **Prevention beats detection:** a pre-commit hook costs nothing and stops the mistake before it leaves the laptop.
- **Old demo projects are attack surface too.** Reviewing your own public footprint regularly is the same discipline as an asset inventory in an audit.

## References

- OWASP: [Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)
- GitHub Docs: [Removing sensitive data from a repository](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
- MITRE ATT&CK: [T1552.001 · Unsecured Credentials: Credentials in Files](https://attack.mitre.org/techniques/T1552/001/)
