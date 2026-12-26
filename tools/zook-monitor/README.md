# Zook Monitor and CLI

The Mac mini runs public and authenticated health checks independently of Zook. Its dashboard listens on loopback. View it from another machine by forwarding the port.

```sh
ssh -N -L 18747:127.0.0.1:18747 macm
```

Open http://127.0.0.1:18747. The dashboard shows both HTTP health and the public OrangeWrite config endpoint. The latter still catches a database outage when the HTTP process is responsive.

## Install on macOS

Build the React dashboard with `npm ci --prefix dashboard` and `npm run build --prefix dashboard` from this directory. The static output stays at `dashboard/build/web`. Run `npm test --prefix dashboard` for the data tests and `npm run test:browser --prefix dashboard` after building to verify the dashboard in Google Chrome. Transfer the CLI and monitor directories, including the built dashboard. Use Node 22 or newer. Run `./install-macos.sh` under the monitor account. Set `ZOOK_MONITOR_NODE` to the absolute Node binary if using a version manager.

The launch agent uses `~/.zook/ops-monitor/config.json` for settings and writes transitions to `service.ndjson`. Public checks run with an empty config. Host-only settings take effect after restarting the launch agent. Incidents are grouped in `investigation/zookAlert/YYYY/MM-DD-signal-id/` under the state directory. The monitor keeps authoritative statuses, measurements, delivery receipts, and publishing journals under `incident-state`.

Public and SQL checks run every 15 seconds with a default 3-second deadline (configurable). Except for isolated config timeouts described below, three consecutive bad samples open an incident and three healthy samples close it. Feedback and LLM summaries are checked every minute. The dashboard shows how long ago each latest result was recorded using the per-check timestamps in `GET /monitor/status` (`checkSampledAt`, Unix milliseconds). The default LLM threshold is 10% failed or timed-out LLM calls over the past 15 minutes with at least 30 completed calls. Business and moderation are evaluated separately. Cancelled requests do not enter the denominator. Monitor authentication failures are tracked separately.

## CLI

Run `tools/zook-cli/cli.mjs`, or install that executable as `zook-cli` while keeping its modules next to it.

```sh
zook-cli api list web-search
zook-cli api describe GET /api/v1/ops/sql
zook-cli --profile monitor auth status
zook-cli --profile monitor sql
zook-cli api call GET /api/v1/admin/bootstrap
```

Sign in using `zook-cli --profile monitor auth login --role monitor` and provide credential JSON through stdin with your password manager. The CLI exchanges the Admin cookie for an access token and a rotating refresh token in private plaintext files under `~/.zook/cli/sessions/` (or `$ZOOK_CLI_STATE/sessions/`). Each origin and profile has its own file (0600) in a private directory (0700). Keep this directory outside the checkout. Sign in once when upgrading from Keychain if your session has not been migrated. Each successful monitor refresh starts a new 30-day window. Operator sessions expire seven days after sign-in. Sign in again after a session expires or is revoked. Set `"profile": "monitor"` in the Mac config after deploying the Ops API to enable SQL, feedback, and LLM checks.

For feedback triage, use a separate `zook-cli --profile ops auth login --role feedback` session. This grants monitor reads plus OrangeWrite feedback list, thread, attachments, replies and status changes. It expires seven days after sign-in. Keep the monitor on its read-only profile. The local acknowledgment endpoint does not change the server conversation.

The catalog combines the Admin client, route declarations, and API docs. The generic call supports any Admin API path on the configured host. Use `--json` for a JSON body or `--verify` for an object with `body` and `verification: {operation, code}`. The latter calls the original Admin challenge and verification endpoints. Pass the secondary code as a string over stdin. Write calls never auto-retry.

## Notifications and Codex

Put approved email addresses in `alertFrom` and `alertTo`. Provision a separate 0600 `notification-secrets.json` with `larkWebhook` and/or `smtpUrl`. Install mail support with `npm ci --omit=dev --ignore-scripts` in the monitor directory before configuring SMTP. Notifications go directly from macm. Set `leoWebhook` with `url` and `secret` in the private credentials file to route alerts to Leo instead of Lark. Critical and backup incidents also use email. If the opening email was not confirmed before recovery, send one recovery summary with both timestamps and stop retrying the opening. Delivery status is recorded per channel.

The monitor never starts Codex, even when an existing configuration specifies a `codex` executable. New incidents show `investigation: disabled`. Opening and recovery alerts continue. Feedback monitoring reads paginated metadata from GET /api/v1/ops/feedback using monitor credentials. A user submission stays open until support replies, the backend closes it, or a local operator acknowledges it with POST /monitor/incident/resolve (application/json, {"id":"<incident id>","by":"leo"}). Local resolution only updates the incident. A later user follow-up opens a new incident. Older summary-only servers keep reporting backlog counts until upgraded.

## Emergency publishing

Enable only after exercising the flow in dev. The `emergency` config fields are `checkout`, `candidateRepository`, `verifyCommand`, `deployedRevisionCommand`, and `devOrigin`. The candidate checkout belongs inside Codex's investigation directory. Keep the publisher checkout and both trusted commands outside it. The candidate test command receives the candidate SHA and publisher checkout path. It should test in a separate sandbox without release credentials. The deployed-revision command receives `dev` or `online` and prints the OCI image revision SHA of that slot. Provision the candidate checkout so the investigation runner can prepare a tested commit.

The gate requires repeated customer config failure, responsive HTTP health, a stalled app pool, and named Zook sessions waiting on the global request lock. It permits one durable attempt per incident. The patch must be a focused commit directly on current `origin/main`. After tests, the publisher lands it using a lease and runs the normal dev release. It checks both remote release refs, the running image SHA, and public config before publishing the same source SHA online. Failed or ambiguous steps stop the attempt and notify configured channels. The release system's existing deployment rollback remains responsible for failures during deployment.

### 写作对话压缩

`/api/v1/ops/llm` 的 `compaction` 统计当前分钟和之前 14 个分钟桶。看板在 LLM calls 行显示命中词替换次数（keywordMasked）、截取最近历史的尝试次数（hardTrim）、最终失败次数（failed）。同一次请求可经过多个阶段，不能将三项相加作为请求量。数据不可用时为 unknown。

窗口内累计至少 2 次最终失败时，独立的 compaction 信号异常，沿用连续采样和通知策略。它统计所有用户，不代表同一用户重试。仅触发替换或截取且成功时不告警。计数不包含对话内容。

## Network diagnosis on the production Mac mini

The monitor checks three domestic and three global sites directly every minute.
A failed public Zook check triggers immediate controls, a separate localhost
proxy check and read-only probes of the API from SSH host `u43`. SSH failure
leaves origin health unknown. The local `GET /monitor/network` endpoint exposes
the last 30 minutes of in-memory samples. Each group requires two reachable
sites. Simultaneous failures generate one local network warning. Network
uncertainty cannot resolve an existing service incident. Automated emergency
actions require healthy controls and a confirmed origin failure.

Leo receives signed JSON for opening, escalation and recovery. Optional
`suppress.json` rules apply only to Leo warnings. Each rule supplies id,
signal, severity (warning), createdAt, expiresAt, maxDurationMs and
maxOccurrencesPerHour. An expired or invalid rule cannot suppress a new alert.

### Public config and mail

The installed Mac mini overrides policy.deadlineMs to 6000. The main config
check and SSH origin control request the 2.0.0 representation, with gzip
negotiation on the public path. Time to headers and HTTP status survive a
body timeout. The unversioned legacy response is sampled separately every
five minutes after a healthy config check, with a 10-second budget. It is
visible as checks.legacyConfig and legacy_config_sample in service.ndjson.
It never authorizes emergency publication or creates an incident.

Only when process, SQL and the independent origin are healthy and the
diagnosis is public_path_failure does a config-only timeout wait for
policy.configTimeoutStrikes (default 12 consecutive down samples, about
three minutes). The normal strikes threshold still applies as a floor.
Pending timeouts remain visible in status and log config_timeout_pending.
HTTP errors, invalid JSON, origin failure and process outages keep the
normal threshold. Recovery requires the usual consecutive healthy samples.
Email summaries include allowlisted initial and recovery measurements.
Never include response bodies, credentials or feedback text.

During public failures and active network incident recovery only, two direct,
size-bounded GETs check the same 87,533-byte static resource on BootCDN and
cdnjs. DNS, TCP, TLS, TTFB, body time, bytes and average B/s appear in the
network evidence. The monitor never stores or executes downloaded content.
A timeout, or at least 3 seconds of body transfer below 16 KiB/s on average,
counts as degraded. Unexpected HTTP responses or sizes are inconclusive.
Both downloads degraded, or a degraded download plus a failed HEAD in the
same region, contribute to the network warning instead of treating a public
timeout as proof of a service outage. Only successful service checks recover
an open service incident. Origin failure and explicit public HTTP errors
remain service failures. Degraded network evidence bars emergency handling.
