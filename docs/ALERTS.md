# Alerts

What should wake someone up, where it's set, and what to do when it fires. The app sends the signals (Sentry events, structured logs, a readiness endpoint); these rules turn them into notifications. Set them up when each service is connected, then send a test alert to check it arrives.

Send **urgent** alerts somewhere someone will see within minutes (a phone push, a dedicated Slack channel with notifications on). Send the rest to email or a quieter channel.

## Storefront errors (Sentry)

Needs `VITE_SENTRY_DSN` (README, "Deployment"). In Sentry → Alerts → Create alert:

| Alert | Rule | Urgency |
|---|---|---|
| New error | Issue alert: "A new issue is created", environment `production` | Normal |
| Error came back | Issue alert: "An issue changes state from resolved to unresolved" (a regression) | Normal |
| Error spike | Issue alert: "The issue is seen more than 50 times in 10 minutes" | **Urgent** |
| Bad release | Metric alert: crash-free sessions below 99% for the latest release | **Urgent** |

Every event carries the tags `kind` (`render`, `error`, `unhandledrejection`, `request`), `reference` (what the shopper was shown, `ui_…`) and `requestId` (the failed API call, `req_…`), plus the release (commit). In the project's settings, turn on "Prevent storing of IP addresses".

## The storefront itself

Uptime: see [RUNBOOK.md](RUNBOOK.md), "Monitoring". The scheduled browser check in GitHub Actions emails on failure.

## The API (once it's hosted)

**Uptime.** An uptime monitor (Sentry Uptime, Better Stack or UptimeRobot) on `https://<shop domain>/api/health/ready`, every minute, alerting after 2 failures in a row. **Urgent**: it answers 503 when the database is unreachable or migrations are missing.

**Logs.** In the log service the API's logs go to (Vercel log drains, Better Stack, Datadog, Axiom), alert on these messages:

| Message (`msg`) | Rule | Urgency |
|---|---|---|
| `Unhandled error` | More than 5 in 5 minutes | **Urgent** |
| `Startup failed while …` | Any | **Urgent**: a deploy can't start |
| `Email not sent: daily email limit reached` | Any | **Urgent**: reset and verification emails have stopped |
| `Health check: database not reachable` | Any | **Urgent** |
| `Emails today have reached 80% of the daily limit` | Any | Normal |
| `Storefront error` | Well above the usual rate | Normal (Sentry covers these in more detail) |
| `CSP violation` | More than 20 in 10 minutes | Normal: someone may be trying to inject a script |
| `Usage summary` with `requests.limited` or `emails.droppedPerAddress` well above usual | Daily check | Normal: abuse (docs/COSTS.md) |

## When an alert fires

1. **Find what changed.** A new release? Sentry shows which release an error started in; Vercel and the API host show recent deploys.
2. **Is it hurting shoppers now?** If a deploy broke something, roll it back first (docs/ROLLBACK.md) and investigate after.
3. **Trace it.** Sentry gives the stack, with real file names once source maps are set up. A shopper's reference (`ui_…`) finds their report in Sentry and the API's logs; a request id (`req_…`) finds every API log line about that request.
4. **Resolve the issue in Sentry** once fixed, so a return is caught as a regression.
