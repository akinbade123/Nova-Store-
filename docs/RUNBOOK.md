# Runbook: monitoring and recovering NOVA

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
