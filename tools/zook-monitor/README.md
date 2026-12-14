# Zook Monitor and CLI

The Mac mini runs public and authenticated health checks independently of Zook. Its dashboard listens on loopback. View it from another machine by forwarding the port.

```sh
ssh -N -L 18747:127.0.0.1:18747 macm
```

Open http://127.0.0.1:18747. The dashboard shows both HTTP health and the public OrangeWrite config endpoint. The latter still catches a database outage when the HTTP process is responsive.

## Install on macOS

Build the React dashboard with `npm ci --prefix dashboard` and `npm run build --prefix dashboard` from this directory. The static output stays at `dashboard/build/web`. Run `npm test --prefix dashboard` for the data tests and `npm run test:browser --prefix dashboard` after building to verify the dashboard in Google Chrome. Transfer the CLI and monitor directories, including the built dashboard. Use Node 22 or newer. Run `./install-macos.sh` under the monitor account. Set `ZOOK_MONITOR_NODE` to the absolute Node binary if using a version manager.

The launch agent uses `~/.zook/ops-monitor/config.json` for settings and writes transitions to `service.ndjson`. Public checks run with an empty config. Host-only settings take effect after restarting the launch agent. Incidents are grouped in `investigation/zookAlert/YYYY/MM-DD-signal-id/` under the state directory. Codex writes its findings to `result.md`. The monitor keeps authoritative statuses, measurements, delivery receipts, and publishing journals under `incident-state`.

Public and SQL checks run every 15 seconds with a 3-second deadline. Three consecutive bad samples open an incident and three healthy samples close it. Feedback and LLM summaries are checked every minute. The dashboard shows how long ago each latest result was recorded using the per-check timestamps in `GET /monitor/status` (`checkSampledAt`, Unix milliseconds). Defaults are 48 hours for the oldest pending OrangeWrite feedback and 10% failed or timed-out LLM calls over the past 15 minutes with at least 30 completed calls. Business and moderation are evaluated separately. Cancelled requests do not enter the denominator. Monitor authentication failures are tracked separately.

## CLI

Compile the macOS credential helper once with `tools/zook-cli/install-keychain.sh`. Run `tools/zook-cli/cli.mjs`, or install that executable as `zook-cli` while keeping its modules next to it.

```sh
zook-cli api list web-search
zook-cli api describe GET /api/v1/ops/sql
zook-cli --profile monitor auth status
zook-cli --profile monitor sql
zook-cli api call GET /api/v1/admin/bootstrap
```

Sign in using `zook-cli --profile monitor auth login --role monitor` and provide credential JSON through stdin with your password manager. The CLI exchanges the Admin cookie for an access token and a rotating refresh token in Keychain. Each successful monitor refresh starts a new 30-day window. Operator sessions expire seven days after sign-in. Sign in again after a session expires or is revoked. Set `"profile": "monitor"` in the Mac config after deploying the Ops API to enable SQL, feedback, and LLM checks.

The catalog combines the Admin client, route declarations, and API docs. The generic call supports any Admin API path on the configured host. Use `--json` for a JSON body or `--verify` for an object with `body` and `verification: {operation, code}`. The latter calls the original Admin challenge and verification endpoints. Pass the secondary code as a string over stdin. Write calls never auto-retry.

## Notifications and Codex

Put approved email addresses in `alertFrom` and `alertTo`. Provision a separate 0600 `notification-secrets.json` with `larkWebhook` and/or `smtpUrl`. Install mail support with `npm ci --omit=dev --ignore-scripts` in the monitor directory before configuring SMTP. Notifications go directly from macm. Lark gets alerts and summaries. Critical incidents also use email. Delivery status is recorded per channel.

Set `codex` to the absolute executable and authenticate the CLI on the monitor account. One investigation runs at a time, with at least ten minutes between starts. The monitor records the session for resuming. Codex gets a fixed prompt, a private work area, and redacted evidence files. It records details locally and uses a fixed vocabulary for external summaries.

Before every investigation launch, the monitor refreshes `investigation/zook-checks.json` with the current public checks and the SQL, feedback, and LLM results from its read-only Zook session. Codex reads that file and the incident's historical snapshots. The file includes timestamps and request failure reasons, and contains no authentication credentials. An access failure means the corresponding check is blocked. A signed-in Codex CLI is needed to run the investigation independently of the Zook session.

## Emergency publishing

Enable only after exercising the flow in dev. The `emergency` config fields are `checkout`, `candidateRepository`, `verifyCommand`, `deployedRevisionCommand`, and `devOrigin`. The candidate checkout belongs inside Codex's investigation directory. Keep the publisher checkout and both trusted commands outside it. The candidate test command receives the candidate SHA and publisher checkout path. It should test in a separate sandbox without release credentials. The deployed-revision command receives `dev` or `online` and prints the OCI image revision SHA of that slot. Provision the candidate checkout so the investigation runner can prepare a tested commit.

The gate requires repeated customer config failure, responsive HTTP health, a stalled app pool, and named Zook sessions waiting on the global request lock. It permits one durable attempt per incident. The patch must be a focused commit directly on current `origin/main`. After tests, the publisher lands it using a lease and runs the normal dev release. It checks both remote release refs, the running image SHA, and public config before publishing the same source SHA online. Failed or ambiguous steps stop the attempt and notify configured channels. The release system's existing deployment rollback remains responsible for failures during deployment.

### 写作对话压缩

`/api/v1/ops/llm` 的 `compaction` 统计当前分钟和之前 14 个分钟桶。看板在 LLM calls 行显示命中词替换次数（keywordMasked）、截取最近历史的尝试次数（hardTrim）、最终失败次数（failed）。同一次请求可经过多个阶段，不能将三项相加作为请求量。数据不可用时为 unknown。

窗口内累计至少 2 次最终失败时，独立的 compaction 信号异常，沿用连续采样和通知策略。它统计所有用户，不代表同一用户重试。仅触发替换或截取且成功时不告警。计数不包含对话内容。
