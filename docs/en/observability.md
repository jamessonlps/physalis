# Observability

Grafana starts with `prod:up` and `prod:update`, unless `OBSERVABILITY_ENABLED=false` is set in `.env.prod`. Open `http://127.0.0.1:3300` as `admin`, with the password in `GRAFANA_ADMIN_PASSWORD`. In development it is at `http://127.0.0.1:3000`.

Metrics, logs and traces carry metadata only: titles, descriptions, searches, emails, secrets and exception messages never leave the process.

## Dashboards

They are in the Physalis folder, and Overview is the home page.

| Dashboard | What it answers |
| :--- | :--- |
| Overview | Is everything fine? Services up or down, firing alerts, API requests and errors, waiting jobs, age of the last backup and AI spend. |
| API and HTTP | Which routes are used, how fast they are and which ones fail. |
| Brain and AI | What is spent, by provider, model and feature, with latency, failures and tokens. |
| Worker and queues | What is waiting, what failed and how long each job takes. |
| Database | How much Postgres is queried, how fast and with which errors. |
| Node runtime | Memory, event loop and garbage collection of each service. |
| Real time and collaboration | Who is connected and which document operations were applied or failed. |
| MCP and agents | What the agents call, with which errors, and who reaches the rate limit. |
| Backup and operations | Whether the backup is up to date, its size and failures, restore drills, migrations and key rotation. |
| Core operations | Every operation of the app, with calls, errors and duration, linked to its traces. |
| Logs | How much each service logs, and the latest errors and warnings. |

"No data" means that nothing happened in the time range or that the metric does not exist yet. A counter only shows up after its first event.

## Alerts

Alerts show under **Alerting** and on the Overview dashboard. There is no contact point, so nothing is sent anywhere.

| Alert | Fires when | What to do |
| :--- | :--- | :--- |
| Backup late | The last successful backup finished more than 26 hours ago. | Run `pnpm run prod:status` and `pnpm run prod:backup`, and read the ops logs. |
| Backup failed | A backup failed in the last 24 hours. | Find the error in `pnpm run prod:status` or in the ops logs, fix the destination or the key, and run `pnpm run prod:backup`. |
| 5xx errors | More than 2% of the API requests failed for 10 minutes, with at least 20 requests in 5 minutes. | On API and HTTP, open the routes with the most errors and the latest errors, and follow them to the trace. |
| Dead letter | A queue has a job in its dead letter. | See [Dead letter](#dead-letter). |
| Service gone | A service that sent metrics in the last 24 hours has been silent for 5 minutes. | Run `pnpm run prod:status` and `pnpm run prod:logs -- <service>`. |
| AI spend | A provider went over 80% of its daily limit. | On Brain and AI, see which feature and model spend. At the limit, new calls to that provider are refused until the next day. |
| API memory | The API used more than 175 MiB for 15 minutes. | On Node runtime, a heap that grows and never comes back is a leak. Restarting the API relieves it. |
| Event loop | The event loop delay of a service was over 500 ms (p99) for 5 minutes. | On Node runtime, find the service, and on Core operations, the slow operations at that time. |

## Dead letter

A job that fails is tried again up to 5 times, with a growing wait. After the last try it goes to the dead letter of its queue, named `<queue>.dead`, and stays there for 30 days.

1. On Worker and queues, see which queue it is.
2. In the worker logs, look for the error with that `job_queue`. Its `trace_id` leads to the trace.
3. Fix the cause.

There is no command to run a dead job again. The queues that index, extract, link, purge and sync have a periodic round that picks up the pending work once the cause is fixed. Notes of an import that failed can be retried from the import screen. The alert stays on until the dead jobs expire.

## Changing dashboards and alerts

They are code, in `packages/dashboards`. After a change, run `pnpm run dashboards:generate` and commit the JSON files in `infra/observability/grafana/`. A dashboard cannot be edited in the Grafana interface.
