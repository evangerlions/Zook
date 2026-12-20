# Zook

## 开发与合并

- `main` 是唯一开发基线和发布来源。开始开发前确认工作区干净，执行 `git fetch origin`，切到 main 并用 `git merge --ff-only origin/main` 同步。
- 单一目的、能在一轮内测试和复核的小改动可直接在最新 main 开发，测试通过后提交并推送。跨模块、重构、迁移或多次提交的工作从最新 main 建 `feature/<topic>`，持续同步 main，完整测试和复核后只合回 main。合并后重跑相关测试再推送。
- 用户要求合并时先 fetch，再用 `git rev-list --count origin/main..<branch>` 计数。遵守保护规则和必需检查，保留共享历史。
  - 0 个提交无需合并。
  - 1–2 个用 Rebase and merge。本地 rebase 到 `origin/main`，再用 `git merge --ff-only` 快进 main。
  - 3 个及以上用 Squash and merge。本地在更新后的 main 上 `git merge --squash`，只提交一次。

## 发布

1. 确认 main 干净、目标已推到 `origin/main`，所需测试、类型检查和构建通过。记录远端 SHA。
2. 执行 `./release_dev.sh`，在 dev 验证稳定性。
3. 再查 `origin/main`。只有 SHA 与验证版本一致时才执行 `./release_online.sh`。如有变化，重新发布并验证 dev。

仅由上述脚本从 origin/main 更新 `release-dev`、`release-online`，创建版本标签并推送分支和标签到 origin 与 gitee。禁止手动提交、合并或推送到发布分支、反向合回 main，或调用 `release_branch.sh` 换源。冲突时以 main 为准，消除发布分支独有的改动。热修也先入 main，完成必要验证后依次发布。例外须负责人明确确认并记录原因。

## API 与文档

- Zook 对外合同只编辑 `api-contracts/openapi/**`，不从旧仓库、子模块或工作区回退或双向同步。运行 `npm run generate:public-contracts`，同一提交包含 `src/generated/openapi/**`，完成前运行 `npm run check:api-contracts`。
- 运行代码使用生成结果。`src/`、`apps/`、运行镜像和根 npm 构建不得依赖合同目录。独立 lint 用 `npm ci --prefix api-contracts --ignore-scripts` 后执行 `npm run lint:api-contracts`。外部消费者按固定 Zook commit 导出 `api-contracts/`。
- 产品路径用 `/api/v1/{productKey}/...`，鉴权以 token 或应用会员关系中的 `appId` 为准。根层 `/api/v1/{commonScope}/...` 仅供 auth、users 等公共能力。旧客户端非标准路径仅作临时别名，文档同时标明正式路径。
- 增删改接口、请求、响应、请求头、鉴权、应用范围或错误码时同步更新文档。外部接入写 [README_API.md](README_API.md)，内部运营和管理接口写 [Admin 规范](docs/admin-api-spec.md)。能力范围变化更新 [实现概览](docs/current-backend-implementation-overview.md)，复杂公共协议同时更新对应 `docs/public-*`。

## 配置与支付

- 每项配置只留一个来源。稳定产品标识、回调路径和地址集中在产品代码配置。价格、套餐、额度和促销走现有后台写入和版本历史，无需重启。环境变量只保留数据库、端口等部署差异。迁移时同步移除旧读取、回退、字段和示例，更新文档与回归测试。避免无独立业务含义的确认开关。
- 凭证优先用后台密钥管理或部署 Secret，密钥文件在 Git 和镜像外受控挂载。禁止写入代码、公开配置、日志或文档。仅长期稳定且必须部署注入的凭证可考虑 env 文件。改 env 凭证或密钥路径前说明字段名、用途和理由并取得用户确认，不展示值。支付宝使用约定 Secret 目录，不新增密钥路径变量。
- local/dev/test 支持正式和沙箱。未知部署仅正式。online 默认仅正式，唯一沙箱例外为 Apple 审核或内部测试用户，服务端绑定手机号须匹配本应用在 `common.test_accounts` 中启用的账号（Server → SMS → Test Account）。禁止客户端授权、额外名单、沙箱开关和支付宝单选环境变量。
- 两个环境复用商品、后台价格和业务实现，隔离凭证、网关、交易、权益和额度。禁止沙箱权益流入正式环境。
- 下单时冻结金额等交易条件。无有效价格时拒绝新订单，禁止占位价。调价、回滚或停售不得影响历史订单及其查询、付款确认和补单。

## 并发与排障

- 先明确冲突操作和原子性要求。优先约束、原子更新或版本校验。外部等待放在锁外，尽晚按固定顺序锁最少记录。在同一短事务内复查条件并写入，提交或回滚后立即释放。扣费时重新检查余额。
- 事务只使用已有连接，持锁时不得再借连接或用请求级共享锁代替业务事务。测试应证明上游慢或数据库等待时无关请求仍能继续，并验证权限、原子性和幂等。
- 工厂可复用只保存稳定依赖和配置的服务。请求、用户、流、任务、工具调用、重试和事务状态放局部变量或显式传递的独立 Session / Context。流计数、首字时间和最后事件按流隔离。
- 日志、异常、Admin 和运维查询按认证用户原始 `uid` 和请求原始 `did` 关联，不转换、不补造，缺失留空。`requestId` 仅区分请求和重试。统计可追溯到明细，保护访问权限、正文和凭证。

## 专项入口

- **LLM** — `common.llm_service.models[].key` 每个模型只保留一个逻辑标识，AINovel 也只引用该标识。新上游加在 `routes[]`。服务商、凭证和含必要后缀的完整 `providerModel` 放在路由或服务商配置。DeepSeek V4 Flash 和 Pro 分别统一为 `deepseek-v4-flash` 和 `deepseek-v4-pro`。
- **Admin** — `apps/admin-web` 复用 Ant Design（antd）组件和交互，不引入新组件库。
- **LightTick** — 后端只在 Zook 开发，工作树用 `.worktrees/lighttick-*-backend`。客户端在 `../plan/LightTick-{iOS,Android,Web}`，产品资料在 `../plan/docs`。涉及 API、AI 或持久化时先对齐 Zook 实现和合同。`archive/lighttick-backend` 只供追溯，禁止开发、运行时依赖和独立部署。

## 备份工具

- `tools/zook-backup` 与业务服务共用 Git 仓库，独立安装、更新和卸载。禁止接入业务镜像、根 npm 依赖、API、Worker 及 dev/online 发布流程。Monitor 只读脱敏状态文件。私钥、密文归档与运行配置留在仓库外。
