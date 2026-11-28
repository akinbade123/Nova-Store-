# Runbook: monitoring and recovering NOVA

What's watched, what to do when something breaks, how to practise, and who has access. The detailed procedures live in [ROLLBACK.md](ROLLBACK.md) (bad deploys), [BACKUPS.md](BACKUPS.md) (data) and [ALERTS.md](ALERTS.md) (alerts); this page says which one to open.

## Monitoring

Two layers, because each catches what the other misses.

**1. An external uptime monitor: set this up first.** Better Stack, UptimeRobot or Sentry Uptime all have free plans. It catches the site being unreachable (Vercel down, DNS or certificate problems) within a minute or two, from outside your own infrastructure. Alert by phone push or SMS, after 2 failures in a row:

| Check | Every | Expect |
|---|---|---|
| `https://<shop>/` | 1 min | 200 and the text `id="root"` |
| `https://<shop>/robots.txt` | 5 min | 200 and the text `User-agent:`. A failure means the site is answering every address with its HTML, so the static files are broken. |
| `https://<shop>/api/health/ready` (once the API is hosted) | 1 min | 200 and the text `"status":"ok"`. Require the text: a 200 alone can be the storefront's HTML. |
| The certificate | daily | More than 14 days left (Vercel renews it automatically; this catches a domain or DNS change that stops it) |

**2. The shop actually working: `.github/workflows/uptime.yml`.** Every 15 minutes, a real browser opens the home page and the shop and checks that products appear, with no page errors and no error page. That catches a broken deploy that still answers 200, which a simple uptime monitor reports as up. A failed run emails whoever last edited the workflow's schedule. Tested: it passes on the live site, fails on a copy whose JavaScript is broken ("no products after 20 s; page errors: …"), and fails an API check that gets HTML instead of the API's answer.

Its limits: GitHub can start scheduled runs several minutes late, and stops scheduling them after 60 days without a commit to the repository. Run it by hand from the Actions tab (Uptime → Run workflow); set `SITE_URL` (once the shop has its own domain) and `API_HEALTH_URL` (once the API is hosted) under Settings → Secrets and variables → Actions → Variables.

**3. Errors and logs:** Sentry and the log alerts in [ALERTS.md](ALERTS.md).

## When something breaks

Restore service first, investigate second. Write down what happened as you go (times, what you saw, what you did); it's the start of the follow-up note.

### The shop is down, or showing errors

*You'll hear from:* the uptime monitor, the 15-minute shop check, a Sentry spike, or a customer.

1. **Was there a deploy in the last hour?** Vercel → Deployments. If so, **roll back** first ([ROLLBACK.md](ROLLBACK.md)): one click, under a minute.
2. **Is Vercel itself having problems?** [vercel-status.com](https://www.vercel-status.com). If so, there's nothing to fix on our side; post a notice if you have a status page or social account.
3. **Only one page broken?** Sentry shows the error, the release it started in, and the file and line. A shopper's `ui_…` reference finds their report.
4. **Certificate or domain warnings?** Vercel → Settings → Domains shows whether DNS and the certificate are valid. A DNS change at the registrar is the usual cause.

### The API is down (once it's hosted)

*You'll hear from:* the monitor on `/api/health/ready`, or log alerts.

1. **Open `/api/health/ready`:** its `checks` say which part failed (`database`, `migrations`, `readDatabase`, `email`) and whether it's `shutting-down`.
2. **A deploy just happened?** Roll the API back on its host (redeploy the previous image). Startup failures log one line, `Startup failed while …`, with the reason.
3. **`database` failing?** Check the database host's status page and dashboard (connections, storage, CPU). Full connections: lower `DB_POOL_MAX` or add a pooler (server/README.md, "Scaling the database").
4. **`migrations` failing?** A deploy started without applying its migrations: run `npm run db:migrate` with `DATABASE_MIGRATION_URL`, or roll back.

### Data is wrong or lost

Don't write to the damaged database. Follow [BACKUPS.md](BACKUPS.md), "Recovering data": point-in-time recovery on the host first; the nightly encrypted off-site copy if the host itself is the problem.

### Emails aren't arriving

*You'll hear from:* customers ("no reset link"), the `email` check in readiness, or log alerts.

1. **`Email not sent: daily email limit reached`** in the logs: a spike or abuse hit the ceiling. Check `Usage summary` and the `429`s for the cause; raise `EMAIL_DAILY_LIMIT` only if the traffic is real.
2. **`Email failed to send`**, or `email` not reachable in readiness: the provider is down or the key is wrong. Check the provider's status page and its dashboard.
3. Shoppers can request a reset or verification link again once it's fixed: nothing is lost.

### A secret has leaked

Rotate it straight away, then look for misuse.

| Leaked | Do this |
|---|---|
| A database password | Change it on the database host, update `DATABASE_URL` / `DATABASE_MIGRATION_URL` / `BACKUP_DATABASE_URL`, redeploy. |
| Shoppers' sessions (a token, or the sessions table) | Sign everyone out: as the owner, `UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL;` |
| The Sentry auth token | Revoke it in Sentry → Settings → Auth Tokens, make a new one, update `SENTRY_AUTH_TOKEN` in Vercel. |
| The backup storage keys | Revoke them at the storage provider, make new ones, update the GitHub secrets. The copies stay safe: they're encrypted. |
| The backup encryption key | Make a new key pair, update `BACKUP_AGE_RECIPIENT`, and delete the old copies once new ones exist: anyone with the old key can read them. |

### Too much traffic, or abuse

The `Usage summary` log line shows which routes are busy and how many requests hit rate limits (`limited`). Real traffic: raise the API's maximum instances (render.yaml) within the database's connection limit. Abuse from a few addresses: block them in Vercel's firewall.

## Practise

A recovery plan that's never been tried tends to fail when it's needed. Every quarter, and after big changes, record each in its log:

- [ ] **Roll back** the storefront and undo it ([ROLLBACK.md](ROLLBACK.md), "Practising"). *Not yet practised.*
- [ ] **Restore from the off-site copy:** download, decrypt, restore-test ([BACKUPS.md](BACKUPS.md), "Schedule", monthly).
- [ ] **Send a test alert** from Sentry and the uptime monitor, and check it reaches a phone.
- [ ] **Run the shop check by hand** (Actions → Uptime → Run workflow) and read its output.

## Access

Recovery stalls if the one person with access is away. Keep this list current, and make sure at least two people can get into each:

| Service | What it's for | Who has access |
|---|---|---|
| GitHub | Code, CI, uptime check, nightly backups | |
| Vercel | The storefront, rollbacks, domains | |
| API host | The API, its rollbacks and scaling | |
| Database host | The database, point-in-time recovery | |
| Backup storage | Off-site encrypted copies | |
| The backup key (`nova-backup-key.txt`) | Reading the off-site copies, kept offline in two places | |
| Sentry | Errors, alerts | |
| Email provider | Reset and verification emails | |
| Domain registrar | DNS | |
