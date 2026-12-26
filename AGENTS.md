# Zook

## Development and merging

- Use `main` as the only development baseline and release source. Before starting, confirm the working tree is clean, run `git fetch origin`, switch to main and run `git merge --ff-only origin/main`.
- For a small, single-purpose change you can test and review in one pass, work directly on the latest main. Commit and push after tests pass. For changes spanning modules, refactors, migrations or work requiring multiple commits, create `feature/<topic>` from the latest main. Keep it in sync with main. After full testing and review, merge only into main. Rerun relevant tests after merging and before pushing.
- When asked to merge, fetch first and run `git rev-list --count origin/main..<branch>`. Respect branch protection and required checks. Preserve shared history.
  - 0 commits — Nothing to merge.
  - 1–2 commits — Rebase and merge. Rebase locally onto `origin/main`, then fast-forward main with `git merge --ff-only`.
  - 3 or more commits — Squash and merge. Run `git merge --squash` locally on the updated main and commit once.

## Releases

1. Confirm main is clean, the target commit is on `origin/main` and all required tests, type checks and builds pass. Record the remote SHA.
2. Run `./release_dev.sh` and verify stability in dev.
3. Check `origin/main` again. Run `./release_online.sh` only if the SHA matches the version tested in dev. If it changed, redeploy to dev and repeat verification.

Only these scripts may update `release-dev` and `release-online` from origin/main, create version tags and push release branches and tags to origin and gitee. Never manually commit, merge or push to release branches, merge them back into main or use `release_branch.sh` to change the source. Resolve conflicts in favor of main and remove changes unique to release branches. Hotfixes also go through main first, then verification, dev and online in order. Exceptions require explicit approval from the owner and a documented reason.

## APIs and documentation

- Edit Zook public contracts only in `api-contracts/openapi/**`. Never fall back to or sync bidirectionally with legacy repositories, submodules or the workspace. Run `npm run generate:public-contracts` and include `src/generated/openapi/**` in the same commit. Run `npm run check:api-contracts` before finishing.
- Runtime code uses generated files. Keep `src/`, `apps/`, runtime images and the root npm build independent of the contract directory. For standalone linting, run `npm ci --prefix api-contracts --ignore-scripts` followed by `npm run lint:api-contracts`. External consumers export `api-contracts/` from a pinned Zook commit.
- Use `/api/v1/{productKey}/...` for product routes. Authorize using the `appId` from the token or app membership. Reserve `/api/v1/{commonScope}/...` for shared services such as auth and users. Keep nonstandard paths for older clients only as temporary aliases and document the canonical path alongside each alias.
- Update documentation whenever you add, remove or change endpoints, requests, responses, headers, authentication, app scope or error codes. Document external integrations in [README_API.md](README_API.md) and internal operations and admin endpoints in the [Admin API specification](docs/admin-api-spec.md). Update the [implementation overview](docs/current-backend-implementation-overview.md) when capabilities change. For complex shared protocols, also update the relevant `docs/public-*` files.

## Configuration and payments

- Keep one source for each setting. Centralize stable product IDs, callback paths and addresses in product code configuration. Manage prices, plans, quotas and promotions through the existing admin workflow and version history without requiring a restart. Reserve environment variables for deployment differences such as databases and ports. During migrations, remove obsolete reads, fallbacks, fields and examples together. Update docs and regression tests. Avoid confirmation switches that have no independent business purpose.
- Prefer admin key management or deployment secrets. Mount key files with controlled access outside Git and images. Never put credentials in code, public configuration, logs or docs. Consider env files only for stable, long-lived credentials that require deployment injection. Before changing env credentials or key paths, explain the field names, purpose and reason and obtain user confirmation. Never show values. Use the agreed secret directory for Alipay. Do not add key path variables.
- Allow production and sandbox payments in local/dev/test. Unknown deployments allow production only. Online defaults to production only. The sole sandbox exception is for Apple review or internal test users whose server-linked phone number matches an enabled account for this app in `common.test_accounts` (Server → SMS → Test Account). Never authorize sandbox access on the client, add separate allowlists or sandbox switches, or use an environment variable to force a single Alipay environment.
- Share products, admin prices and business logic across both environments. Isolate credentials, gateways, transactions, entitlements and quotas. Never carry sandbox entitlements into production.
- Freeze the amount and other transaction terms when creating an order. Reject new orders without a valid price. Never use placeholder prices. Price changes, rollbacks and discontinued sales must preserve existing orders, lookups, payment confirmations and order recovery.

## Concurrency and troubleshooting

- Identify conflicting operations and atomicity requirements first. Prefer constraints, atomic updates or version checks. Wait for external services outside locks. Lock as few records as possible, as late as possible, in a fixed order. Recheck conditions and write within the same short transaction. Release locks immediately after commit or rollback. Recheck the balance before charging.
- Use only the transaction's existing connection. Never borrow another connection while holding locks or replace a business transaction with a request-wide shared lock. Test that unrelated requests can proceed during slow upstream calls or database waits. Verify permissions, atomicity and idempotency.
- Factories may reuse services that store only stable dependencies and configuration. Keep request, user, stream, task, tool call, retry and transaction state in local variables or separate Session / Context objects passed explicitly. Track counters, time to first character and the last event separately for each stream.
- Correlate logs, exceptions, Admin and operations queries using the authenticated user's original `uid` and the request's original `did`. Never transform or invent them. Leave missing values empty. Use `requestId` only to distinguish requests and retries. Keep statistics traceable to details. Protect access, content and credentials.

## Project-specific rules

- **Warning** — A small `max_tokens` can let reasoning consume the entire completion budget, leaving empty text or truncated tool calls even on HTTP 200. Keep all AI Novel generation scenes at the shared default of 65,536 tokens. Control thinking through supported reasoning settings. Preserve explicit request limits and model context safeguards.

- **LLM** — Keep one logical identifier per model in `common.llm_service.models[].key`. AINovel also references only that identifier. Add upstreams under `routes[]`. Store provider details, credentials and the complete `providerModel` with required suffixes in route or provider configuration. Use `deepseek-v4-flash` for DeepSeek V4 Flash and `deepseek-v4-pro` for Pro.
- **Admin** — Reuse Ant Design (antd) components and interactions in `apps/admin-web`. Do not introduce another component library.
- **LightTick** — Develop the backend only in Zook using `.worktrees/lighttick-*-backend`. Clients live in `../plan/LightTick-{iOS,Android,Web}` and product materials in `../plan/docs`. For API, AI or persistence work, first check alignment with Zook's implementation and contracts. Keep `archive/lighttick-backend` for historical reference only. Never develop there, depend on it at runtime or deploy it separately.

## Backup tool

- `tools/zook-backup` shares the application services' Git repository. Install, update and uninstall it independently. Keep it out of application images, root npm dependencies, APIs, Worker and dev/online release workflows. Monitor may only read the redacted status file. Keep private keys, encrypted archives and runtime configuration outside the repository.
