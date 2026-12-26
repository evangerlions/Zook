# API Interface Specification

## MiniMax Coding Plan

Zook 通过 [MiniMax 对话接口](https://platform.minimax.cn/docs/api-reference/text-openai-api) 调用 M Plan 模型，按供应商所属地区查询[订阅用量](https://platform.minimax.cn/docs/m-plan/usage-rules)。密钥、路由与额度设置见 [Admin API](docs/admin-api-spec.md#minimax-coding-plan)。

## Step Coding Plan

Zook 通过阶跃星辰 [Step Plan 订阅接口](https://platform.stepfun.com/docs/zh/step-plan/integrations/reasoning-api) 调用对话、流式和工具能力。客户端仍传逻辑模型。供应商密钥与路由见 [Admin API](docs/admin-api-spec.md#step-coding-plan)。「余额与预警」复用供应商密钥，从同一地区的 [Step Plan 用量接口](https://platform.stepfun.com/docs/zh/step-plan/usage) 查询订阅剩余比例、Credit 数量和到期时间。

## OpenDesign

Zook 通过 [OpenDesign Router](https://router.open-design.ai/docs/text-models/) 接入 DeepSeek Flash Eco。客户端继续使用原有逻辑模型。路由和密钥见 [Admin API](docs/admin-api-spec.md#opendesign)。

## OpenCode Go

Zook 可通过 [OpenCode Go](https://opencode.ai/docs/console/go/) 的 OpenAI 兼容接口处理普通对话、流式对话和向量请求。服务端为 OpenCode 对话请求统一设置 `x-opencode-session`，客户端无需传供应商或密钥。配置步骤见 [Admin API](docs/admin-api-spec.md#opencode-go)。

## OrangeWrite 华为账号登录与绑定

`ai_novel` 在既有第三方身份协议中支持 `provider/kind: huawei`，只允许
`X-Platform: ohos`、`clientType: app` 创建和完成华为授权。沿用现有
`X-App-ID: ai_novel` 及产品区域规则（鸿蒙请求归一为 CN），不新增平台外的登录入口。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/api/v1/auth/third-party/authorizations` | `provider: huawei` 创建 5 分钟有效、单次消费的登录或绑定授权 |
| POST | `/api/v1/auth/login/third-party` | 用华为授权码校验身份并返回原有会话、`nextAction` |
| POST | `/api/v1/auth/identity-changes` | `kind: huawei` 发起绑定/换绑，沿用 UID、revision 和现有身份验证规则 |
| POST | `/api/v1/auth/identity-changes/{changeId}/complete` | 用 `proof.type: third_party` 完成同一登录方式变更 |

After the account passes the region check, OrangeWrite Google sign-in attempts to link an available Gmail or verified Google Workspace address to the signed-in account if that account has no linked email. A conflicting or failed link leaves the Google session response unchanged. The Google subject remains the sign-in identifier.

| GET | `/api/v1/users/me` | schema v2 所有平台均返回已绑定华为身份；旧 schema 投影兼容旧解码器 |

客户端先取回 `authorizationId` 和公开参数 `clientId/nonce/state`，再调用 HarmonyOS
Account Kit 的 `LoginWithHuaweiIDRequest`（默认返回授权码），原样传入 nonce/state；
宿主在鸿蒙 `module.json5` 的 `metadata.client_id` 中配置上述公开 Client ID。
回传凭据为 `{ "type": "authorization_code", "code": "<authorizationCode>", "state": "<state>" }`。
服务端以自身凭证兑换授权码，按华为 JWKS 验证 ID token 的 PS256/RS256 签名、固定
issuer、audience、nonce 与时效，拒绝客户端自报 OpenID/UnionID 或直接 ID token。
华为凭证和原始身份 subject 不会进入公开配置、UserInfo 或日志。

能力由服务端配置完整性决定；`auth.thirdPartyProviders` 只在配置就绪时包含
`{ provider: huawei, platforms: [ohos], regions: [CN, GLOBAL] }`，不影响已有绑定读取。
登录/绑定在其他平台返回 `503 AUTH_PROVIDER_UNAVAILABLE`；凭据/状态/时效错误或重复
消费返回 `400 AUTH_PROVIDER_PROOF_INVALID`。`accountSecurity.bindings` 中有 `kind: huawei`
时个人信息页跨平台显示，未绑定时不显示该行，客户端不得仅因平台或登录能力关闭而隐藏已绑定身份。
CN 华为登录首次成功后可沿用一次性的可跳过 `bind_phone` 提示。

**身份响应版本协商：** 所有新 SDK 在通用请求中发送 `X-Identity-Schema-Version: 2`。
版本 2 或更高时，登录、刷新、`users/me`、扫码登录以及绑定完成后的嵌套 session
统一返回完整绑定，已绑定的华为身份在所有平台均显示。缺失、版本 1 或格式错误时，
同一 UserInfo 序列化边界仅从响应 `accountSecurity.bindings` 中去掉 `huawei`，保留其余
绑定、revision、UID 及服务端真实身份关系；旧版 `youwo_network 2.5.2` 的严格枚举解码器
因此仍可登录、刷新和读取本人资料。该协商不依赖 `X-App-Version` 或运行平台，也不授予
华为登录权限；新旧 1.8.0（1080000）二进制可共存。支持 schema v2 的新客户端仍应在
绑定列表读取时忽略未来未知身份类型，避免新增 provider 再次破坏会话解析。
CORS 默认允许 `X-Identity-Schema-Version`；带浏览器请求头的预检也会包含该字段，
因此新 Web SDK 的 JSON 和 SSE 请求不会因为此协商头被阻止。
授权过程中服务端华为凭证被移除时返回 `503 AUTH_PROVIDER_UNAVAILABLE`，不会将配置缺失当作用户授权凭据错误。

Grow React Web（2026-11-03本地候选）是LightTick的Web客户端，复用已有`/api/v1/auth/login|refresh|logout`的web会话（HttpOnly刷新Cookie、响应无refreshToken）以及`/api/v1/lighttick/records`、manual-plans、today/tasks；不新增grow App、Python代理或平行API。旧原生字段/版本保持兼容，范围和未完成项见[首批报告](docs/verification/grow-react-u1-20261103/README.md)。

### AINovel 试运营额度（2026-10-20）

Free / Plus / Pro 的独立 7 天周期额度分别为 200 / 1000 / 4000 credits。
公开套餐权益中的免费额度倍率由同一额度策略计算，Plus 为 5X，Pro 为 20X，
随现有 locale 系统本地化下发。既有 Free 账号在同周期首次同步时仅补 180 credits
差额，保留已消耗量、活动余额与刷新日期；重复读取不重复补发。购买时长与额度
重置周期无关。个人剩余额度仍通过原有受认证的 credits 接口读取。

## 1. 文档目标

本文档只面向外部 App / Web / H5 接入方。

它回答的是：

1. 别的产品如果要接入 Zook 服务，路径应该怎么设计
2. 当前有哪些对外可调用接口
3. Header、鉴权、作用域、响应格式应该怎么遵守

不包含：

1. `admin` 后台接口
2. 内部配置管理接口
3. Zook 运营后台自己的协议细节

内部运营与后台接口请看：

- [docs/admin-api-spec.md](docs/admin-api-spec.md)
- [docs/frogsleep-buddy-operations-runbook.md](docs/frogsleep-buddy-operations-runbook.md)
- [docs/frogsleep-buddy-security-review.md](docs/frogsleep-buddy-security-review.md)

### 2026-10-25 合同校验对齐

公共合同补齐既有鉴权/参数错误响应，并将日志、文件、通知、配置、FrogSleep 私有同步与邀请、LightTick 资源响应接到对应的数据模型；未新增运行时接口。FrogSleep 通知类型继续允许兼容及未来字符串，邀请投递允许 `not_queued` 且该状态不要求尝试次数。邀请落地链接仍为 302 预览跳转，旧 BodyLog 手动完成接口仍返回 409。加密 AI 接口的 `x-decrypted-*` 引用只说明加密内层模型，不是明文网络载荷。

规则检查和逐节点语义例外说明见 [OpenAPI 质量记录](docs/openapi-quality-20261025.md)，唯一合同来源仍为 `api-contracts/openapi/`。

## 2. 核心原则

统一业务前缀：

```text
/api/v1
```

健康检查：

```text
/api/health
```

核心原则只有一句：

```text
平台能力平台化，产品能力产品化。
```

路径决策规则：

1. 如果接口是可复用平台能力，使用 `/api/v1/{commonScope}/...`，例如 `/api/v1/auth/...`、`/api/v1/users/...`、`/api/v1/logs/...`。
2. 如果接口是某个产品独有的业务能力，必须使用 `/api/v1/{productKey}/...`，例如 `/api/v1/ai_novel/...`、`/api/v1/frogsleep/...`。
3. 非标准历史路径只能作为临时兼容 alias，不能作为新客户端 canonical path；文档中必须同时写出 canonical `/api/v1/{productKey}/...` 路径。
4. `productKey` 是 URL namespace；`appId` 是 token、membership、配置与数据隔离使用的运行时作用域键。通常二者相同，但文档模板中路径写 `productKey`，鉴权/数据作用域写 `appId`。

LightTick 固定使用 `productKey = appId = lighttick`。其 canonical 合同位于
`api-contracts/openapi/lighttick/api.yaml`；所有私有业务接口均位于
`/api/v1/lighttick/...`，并要求 Bearer Token、活跃 app membership 与 app scope
一致。客户端应从固定 Zook commit 生成类型，不得把旧 Flutter/Go 项目中的 DTO
视为线上合同。

## 3. 路径分层

| 层级         | Path 模板                   | 说明                           | 示例                   |
| ------------ | --------------------------- | ------------------------------ | ---------------------- |
| 平台公共能力 | `/api/v1/{commonScope}/...` | 登录、用户、文件、通知、统计等 | `/api/v1/auth/login`   |
| 产品业务能力 | `/api/v1/{productKey}/...`  | 某个产品独有的业务接口         | `/api/v1/ppt/projects` |

平台公共模块推荐固定为：

```text
/api/v1/auth/...
/api/v1/users/...
/api/v1/files/...
/api/v1/notifications/...
/api/v1/analytics/...
```

产品路径规则：

1. 使用稳定技术 key，不用营销名
2. 路径统一小写
3. 单词优先使用中划线
4. 如果 Path、Header、Token 同时带产品标识，它们必须一致，否则返回 `403 AUTH_APP_SCOPE_MISMATCH`

## 4. 产品接入模板

假设新增产品 key 为 `my-todo`。

### 4.1 私有业务接口

```text
GET    /api/v1/my-todo/todos
POST   /api/v1/my-todo/todos
GET    /api/v1/my-todo/todos/{todoId}
PATCH  /api/v1/my-todo/todos/{todoId}
DELETE /api/v1/my-todo/todos/{todoId}
```

如果新增产品 key 为 `frogsleep`，canonical 路径应类似：

```text
POST   /api/v1/frogsleep/auth/password/login
GET    /api/v1/frogsleep/me
POST   /api/v1/frogsleep/devices
POST   /api/v1/frogsleep/sleep-buddy/invites
POST   /api/v1/frogsleep/sleep-buddy/shared-sessions
POST   /api/v1/frogsleep/focus-buddy/sessions
POST   /api/v1/frogsleep/focus-buddy/match-profile
```

不要把产品业务 canonical 路径设计成：

```text
/v1/...
/api/v1/sleep-buddy/...
/api/v1/focus-buddy/...
```

新账号无需先调用 AI 入门接口即可配置时区：`GET /api/v1/lighttick/profile` 对尚无偏好的账号返回 `version:0,onboarding_state:"not_started"`；`PATCH` 携带 `{base_version:0,timezone:"Asia/Shanghai"}` 原子创建偏好，返回第1版。不创建目标、任务或AI run；首次保存必须明确提供有效IANA时区。已有偏好继续使用当前 `base_version` 更新，重复首次保存或并发旧版保存返回409，不覆盖他端配置。

LightTick 原生客户端使用以下核心接口族：

```text
GET       /api/v1/lighttick/public/config
POST      /api/v1/lighttick/account/guest-sessions
GET       /api/v1/lighttick/account/session
POST      /api/v1/lighttick/account/upgrade
POST      /api/v1/lighttick/account/reauthentication
GET/PATCH /api/v1/lighttick/profile
POST      /api/v1/lighttick/onboarding
POST      /api/v1/lighttick/onboarding/starter-preview
POST      /api/v1/lighttick/onboarding/starter
POST      /api/v1/lighttick/onboarding/first-action
POST      /api/v1/lighttick/onboarding/commitment
GET/POST  /api/v1/lighttick/goals
POST      /api/v1/lighttick/plan-runs
GET        /api/v1/lighttick/today
GET        /api/v1/lighttick/tasks/{taskId}
POST       /api/v1/lighttick/tasks/{taskId}/{command}
POST       /api/v1/lighttick/tasks/{taskId}/variant
GET/POST   /api/v1/lighttick/reviews...
GET/POST   /api/v1/lighttick/change-proposals...
POST/GET   /api/v1/lighttick/sync/{push|pull}
POST/DELETE /api/v1/lighttick/devices...
DELETE     /api/v1/lighttick/me/account
GET        /api/v1/lighttick/behavior/applications/concepts
```

`GET /behavior/applications/concepts`（2026-11-24 补登）返回去重后的概念字符串数组，只用于筛选与统计，不返回具体申请记录。

注意：`src/app/lighttick-billing-routes.ts` 与 `lighttick-content-sync-routes.ts` 是未挂载的 Fastify 插件残留（当前自定义路由入口没有注册它们），因此 `billing/subscription`、`billing/upgrade`、`learning/modules/{moduleId}/sync`、`learning/modules/sync-all` **不对客户端提供**，也不在 canonical 合同内。Web 侧对应面板应下线或先在自定义路由补齐实现，再补合同与文档。

`GET /api/v1/lighttick/public/config` 无需登录，即使 LightTick 业务能力默认关闭也可读取。

公开配置中的隐私政策、用户协议与支持链接默认使用当前部署的 Zook Web 域名。默认路径为 `/legal/lighttick/privacy`、`/legal/lighttick/terms` 和 `/support/lighttick`。旧 `api.zook.dev` 默认链接自动映射到当前默认值，已配置的其他 HTTPS 地址继续生效。默认页面支持匿名 GET 和 HEAD，未安装正式正文时返回 503。
它只返回固定 `app_id=lighttick`、`local/dev/online` 环境、配置版本、双端最低版本、
游客有效期、公开功能开关及 HTTPS 法律/支持地址。响应由 `admin.delivery_config` 的
显式白名单字段投影生成；密钥、Token、内部地址和其他管理配置不会透传。运行时
`LIGHTTICK_ENABLED` 与后台 `enabled` 必须同时为真，公开功能开关才可能开启。

当前版本范围由同一版本化配置的 `settings.runtimeScope` 裁决，公开配置新增可选 `runtime_scope=core|full` 并返回 `Cache-Control: no-store`。未配置、非法／未知值或配置读取失败时，运行时按 `core` 处理；旧服务缺失此响应字段时，新Web同样按core处理。该字段不替代身份、membership、既有能力或历史迁移授权。

`GET /api/v1/lighttick/form-records/receipts/{request_key}` 只读核对本人表单保存／按栏提交／清空的历史回执，返回原FormSnapshot，不重放写入、不恢复旧数据覆盖当前版本。key须为8–128位字母数字／下划线／连字符；未知、其他owner或非表单key均404，撤权仍403，账号删除后回执不可读。core下同样可用，浏览器应明确标注“当时结果”。

`core` 保留手动目标／计划／行动／复盘、独立记录、已发布学习及私人学习、已有数据读取、导出、任务取消和监控停止；投资研究、旧局部表单、外部设置、课程创作／生成及AI新命令返回 `503 LIGHTTICK_CAPABILITY_UNAVAILABLE`，保留输入与原key/body，使用现有GET回执／历史接口核对，不自动重试或换源。只核对回执不意味着允许再执行一条新命令；原修改请求在core下仍受限制。`full` 只解除这层版本限制，原权限／CAS／限额／产品能力校验继续生效。

服务端统一限制直接API、入队、恢复扫描、调度与执行，计算／网络调用完成后在原owner事务中重新核验；配置收紧期间不发布迟到结果。尚未执行的队列消息延期60秒且不消耗失败次数，保留原jobId、body和key；恢复full后仍核对租约／fence／撤权，已取消任务不恢复。部分已运行任务按原领域规则记录失败或等待租约恢复，不删除原请求、输入和既有结果。通知和基础执行聚合不受专题范围限制。此行为不代表真实模型质量、全量迁移或正式发布已通过。

游客创建接口是唯一无需 Bearer Token 的账户接口，请求必须携带稳定
`Idempotency-Key`，并提交 `device_id` 与至少 32 字符、由设备生成且保存在
Keychain/Keystore 的 `device_secret`。服务端只保存设备密钥与升级证明的哈希，签发 30 天有效的
LightTick-only guest identity、LightTick membership、access/refresh token 和后续升级
证明；同一设备恢复必须再次提供正确设备证明。每个来源 IP 每小时最多发起 5 次，
超限返回 `429 RATE_LIMITED`。游客不能访问其他 Zook 产品，也不能访问 LightTick
review、sync、设备注册、完整规划和删除等敏感能力；刷新凭据后可调用
`GET /api/v1/lighttick/account/session` 恢复账户类型和游客到期时间。

LightTick 推送设备通过 `POST /api/v1/lighttick/devices` 注册或更新，并通过
`DELETE /api/v1/lighttick/devices/{deviceId}` 软删除。注册必须提交匹配的
`ios/apns` 或 `android/fcm`、IANA timezone、locale、app version 和 push token，且受
Bearer token 的 `lighttick` membership 隔离。通知总开关、每日提醒时间、复盘提醒和
安静时段通过 `PATCH /api/v1/lighttick/profile` 的 `notification_preferences` 更新；部分更新会与
现有偏好合并。服务端按 app/user/type/resource/business date 幂等调度，暂停目标会抑制任务压力类通知，
APNs/FCM 的不可恢复 token 只会禁用匹配的 LightTick 设备，429/5xx 仍按队列退避重试。
Provider payload 只含安全展示文案、类型、可选资源 ID 和 `sync=true`，不含任务笔记、Coach 文本或凭据。
Android 的原生 `HttpURLConnection` 可对该 profile 路由发送 `POST` 并携带
`X-HTTP-Method-Override: PATCH`；此兼容头只允许用于该路径，其他路径或方法会返回
`400 REQ_METHOD_OVERRIDE_INVALID`。标准客户端仍直接使用 OpenAPI 中的 `PATCH`。

LightTick Phase 2（以下路径均以 `/api/v1/lighttick` 为前缀）：

目标创建和更新可选携带 `review_cadence: { layers: ["day", "week", "month"] }`。
空数组表示关闭该目标的复盘；省略时默认每周复盘。目标响应会返回实际生效的
复盘层级。`POST /review-runs` 的 `period` 支持 `daily/weekly/monthly`；daily
复盘按单日任务执行事实生成，weekly 和 monthly 复盘保留既有的数据充分性门槛。

| 方法 | 路径 | 请求与响应 `data` |
| --- | --- | --- |
| GET | `/execution-facts` | 可选 `from`（含）/`to`（不含）时间戳；返回 `window/completed_count/average_deviation_minutes/by_lineage/by_slot/consecutive_skips/feedback`，读取同时记录 insight audit |
| POST | `/coach-runs` | `scene=chat`、`goal_id`、`message`（去空白后 1–4000 字符），可选 `thread_id/plan_id/task_id/review_id`；返回 202 AI run，并含 `thread_id/message_id` |
| GET | `/chat/messages` | 必填 `goal_id`，可选 `thread_id`（默认 goal_id）、`limit`（1–200，默认 50）；返回 `{ thread_id, goal_id, items }`，最近消息按时间升序排列 |
| GET | `/chat/intents` | 返回 `{ intents: [{ key, label, message }] }` 快捷话术 |
| GET | `/dna/insights` | 同步并返回 `{ items, next_cursor: null }`；可选 `goal_id` 仅过滤绑定该目标的记录，当前自动生成的洞察未绑定目标 |
| POST | `/dna/insights/{insightId}/feedback` | `action=confirm/deny/correct/dismiss`；correct 必须提供去空白后 2–500 字符 `correction`；返回洞察 |
| POST | `/proposals/from-facts` | `{ goal_id }`；返回 `{ items, suppressed? }`，只生成待确认提案，不直接改计划 |
| GET | `/reviews/{reviewId}/actions` | 返回 `{ review, recommendations, action_state }`，推荐包含稳定 id、证据及可选 proposedTasks |
| POST | `/reviews/{reviewId}/actions` | `action=accept_all/accept_partial/ignore`；partial 必填非空 `recommendation_ids`，ignore 可选 `ignore_reason`（最多 500 字符，省略或空白按未提供处理，非空内容去除首尾空白后保存）；返回 `{ review, action, selected_recommendation_ids, proposed_plan?, recommendations }` |
| GET | `/today/rhythm-suggestion` | 返回 `{ suggestion }` 或 `{ reason }`；reason 为 `no_today_tasks/no_confirmed_insight/no_matching_task` |
| POST | `/today/rhythm-suggestion/feedback` | `{ insight_id, action: accept/dismiss }`；返回 `{ id, rule_id, status, user_feedback?, updated_at }` |

Coach目标隔离：聊天历史按当前账户、`goal_id`和`thread_id`共同筛选后再取limit；同名thread不共享不同目标消息，同一时间按消息ID稳定排序。发送前校验plan/review/task的所有权与目标，另有plan_id时task必须属于该计划。资源不存在或跨账户返回404；同账户目标或任务/计划不匹配返回422，不保存消息或创建run。异步执行时再次校验引用；执行事实仅统计本目标现存任务事件，无法确定归属的历史事件排除。当前上下文未引入跨目标共享容量，不能将单目标统计解释为全人可用预算。

- 以上能力仅限正式 LightTick membership 的 Bearer Token；游客返回 `403 APP_SCOPE_FORBIDDEN`，产品关闭返回 `503 LIGHTTICK_APP_DISABLED`。数据按 app/user 隔离。
- chat 必须携带 8–128 字符 `Idempotency-Key`；消息发出即保存，异步结果通过 `/runs/{runId}` 和消息列表读取，同 key 不同内容返回 `409 LIGHTTICK_IDEMPOTENCY_MISMATCH`。其他 Phase 2 写接口不要求该 header。
- 复盘采纳在同一事务中创建 proposed plan 并保存决策；仍须走计划确认流程才生效。重复决策返回 `409 LIGHTTICK_REVIEW_ACTION_ALREADY_DECIDED`，并发竞争也可能返回 `409 LIGHTTICK_VERSION_CONFLICT`；失败不遗留计划。无可操作推荐返回 `409 LIGHTTICK_REVIEW_NO_ACTIONABLE_RECOMMENDATIONS`。
- 完成事件会中断同 lineage 的连续跳过。已有 pending 提案返回 `suppressed=duplicate_pending`，7 天内拒绝至少 3 次返回 `rejection_dampening`。
- `POST /tasks/{taskId}/complete` 提供 `actual_duration_minutes` 时，任务响应额外包含 `feedback: { rule_id, kind, message, evidence_count, data_range, confident }`，只描述本次事实，不推断稳定偏好。
- DNA hypothesis 不能确认生效，返回 `409 LIGHTTICK_INSIGHT_NOT_ACTIONABLE`；只有用户确认的 rule 获得 allowed_effects。节奏建议使用持久化数值证据：实际耗时大于预计建议上调，小于预计建议下调；零偏差或历史记录缺少数值证据时不输出方向性建议。
- rhythm accept 只记录意向，不修改任务或计划；dismiss 退出建议流。`suggestion` 顶层保留 `insightId/ruleId/evidenceCount` 等 camelCase，内层 task 使用 `estimated_minutes/selected_variant`；复盘响应的 `proposed_plan` 保留存储行 camelCase（如 goalId/periodStart/createdAt），其他字段形状以 OpenAPI 为准。

正式 LightTick 账户使用自己的 Bearer Token 调用 `/account/upgrade`，同时提交原游客
`guest_user_id`、设备绑定的 `guest_upgrade_token`、`device_id` 和稳定 `Idempotency-Key`。
服务端在同一 PostgreSQL 事务中迁移游客资料、目标、计划、任务、事件、操作、设备和同步
位置，并删除游客 membership；正式账户已有偏好优先，重复 operation 只有内容完全一致时
才会去重。响应丢失后使用相同 key 和请求重试会返回原结果，改变请求则返回
`LIGHTTICK_IDEMPOTENCY_MISMATCH`。成功后旧游客 access/refresh session 全部失效。

删除 LightTick 产品账号前，正式密码账户先调用 `/account/reauthentication` 提交
`current_password`，取得 5 分钟有效、仅可使用一次且绑定当前 LightTick membership 的
`reauthentication_token`；随后将该证明与 `confirmation=DELETE` 一并提交到
`DELETE /api/v1/lighttick/me/account`。旧 LightTick 会员进入 `DELETED` 终态，原会话失效。完成邮箱或手机号验证后可注册为全新的 LightTick 会员，既有联系人在其他应用的登录保持有效；重新注册不会恢复旧数据。登出只撤销会话，不删除服务端产品数据。

写命令使用 `Idempotency-Key`；可并发修改资源的命令同时携带
`base_version`。2026-11-03：sync push 对每个受支持 task 命令在同一事务内提交状态、变更日志与操作回执；并发相同已接受请求返回 duplicate，已冲突/拒绝的原请求重放仍保留 conflict/rejected，不能被客户端误当成功清队列。存储故障回滚当前操作；同批此前已提交的操作不回滚，客户端使用原 operation_id 与原 payload 重试。当前通用 push 不接受 record/learning 写入，它们继续使用各自领域接口与持久请求。

离线同步单批最多 50 个 operation、pull 单页默认 100 条且最多
500 条，准确值和稳定错误码以 OpenAPI 为准。

渐进式启动是 additive 能力：`/onboarding/starter` 只要求模糊愿望和 IANA
timezone，并保证用确定性模板返回一个 5–15 分钟推荐动作和两个备选；它不依赖
LLM 成功。`/onboarding/first-action` 记录实际时长、难度和所选强度，只返回事实
反馈与三日预览，不产生稳定偏好推断。累计两次有效行动（或显式
`deep_planning=true`）后，`/onboarding/commitment` 才允许选择周承诺。

使用 `POST /api/v1/lighttick/onboarding/starter-preview` 传 `wish` 和 `timezone`，可查看同一确定性推荐的行动、预计分钟和完成标准。接口只读，会在响应中给出休息、不排期或共用周额度造成的阻碍，并使用已保存的账号时区（首次使用取请求时区）。确认时调用原 `POST /api/v1/lighttick/onboarding/starter` 并带上 `preview_revision` 与 `Idempotency-Key`；服务重查账号日期、推荐及当前日历与周额度，通过后才写入一个目标、计划和行动。日期或推荐已变时需重新预览；同一确认请求可重试并返回原回执。省略 `preview_revision` 保持原生客户端行为。

从规划切换到先做一步时，两个请求都可传本人目标的 `goal_id` 并省略 `wish`。推荐使用该目标已保存的标题，确认时核对目标版本、日期与投入条件，并在原目标下安排第一步，已保存的条件、会话、原有计划和成果都保留。每个目标只确认一次此类第一步，其他键重复提交返回 `LIGHTTICK_STARTER_EXISTS`，原键重试返回原回执；若该行动已在「今日」可见，预览另带 `existing_task_id`。只能为本人草稿或进行中的目标安排第一步。

任务变体固定为 `standard | light | minimum`，三者共享 `lineage_id`；切换变体不
新增贡献，终态任务不可切换。目标暂停可携带原因、预计恢复时间、轻任务和通知
策略；恢复模式为 `original_pace | recovery_mode | adjust_goal`。现有
`POST /api/v1/lighttick/onboarding` 的 plan-first 行为继续兼容。

### 4.2 产品公开接口

推荐对外结构：

```text
/api/v1/{productKey}/public/...
/api/v1/{productKey}/callbacks/...
/api/v1/{productKey}/webhooks/...
```

例如：

```text
GET  /api/v1/my-todo/public/config
GET  /api/v1/my-todo/public/bootstrap
POST /api/v1/my-todo/webhooks/stripe
GET  /api/v1/my-todo/callbacks/oauth/google
```

说明：

1. 这是推荐接入规范，不代表当前仓库已经把所有模板接口都实现完
2. 当前仓库已经提供通用的 `GET /api/v1/{productKey}/public/config` 实现
3. 这条接口当前返回的是后台 `admin.delivery_config` 中维护的 app 级公共配置
4. 其他 `/public/*` 模板接口仍需按产品需要补齐

升级提醒使用独立的 `GET /api/v1/{productKey}/public/update`。它从公共
`common.release_updates` 目录按产品 key 投影，只返回当前产品启用的 target；target
用 `platform + channel` 区分平台和商店，`delivery=download` 提供包下载地址（Web 刷新当前页面，可省略 `downloadUrl`），
`delivery=store` 提供商店地址。Android 的 OPPO、荣耀和 vivo target 可返回对应的原生商店地址。该接口不负责比较客户端版本、下载、安装或提交商店审核，
这些动作由产品客户端完成。target 的 `reminder.maxCount`（0 表示不限）和
`reminder.intervalSeconds` 提供可选升级提醒的次数与最小间隔；`mandatory` 强制升级不受
提醒次数限制。产物可选提供 `messageI18n`（locale 到文本的映射），客户端只在存在当前
语言文本时显示；未配置时不显示客户端内置的替代更新消息。
AINovel 的 `GET /api/v1/ai_novel/public/config` 响应 `data.countryCode` 可选，表示根据当前请求可信代理信息或 IP 推断的 ISO 3166-1 alpha-2 国家代码；无法确定时省略。该响应为请求特定数据，设置 `Cache-Control: private, no-store`。客户端应在返回有效值时更新本地缓存。

AINovel 读取既有 `GET /api/v1/ai_novel/public/config` 时，也会在 `config.releaseUpdate`
中收到同一份 AINovel 专属投影，便于客户端减少一次请求。
Apple 客户端分别匹配 `ios/app-store` 和 `macos/app-store`。两端独立比较版本与构建号，未配置本平台时不提示。

橘子写作的 `GET /api/v1/ai_novel/public/config` 可在 `data.config` 返回独立的消息中心公告。下发时会携带 `data.noticeHost`。公告是公开内容，客户端登录后显示。示例如下。

```json
{
  "announcements": [
    {
      "version": 1,
      "publishedAt": "2026-12-19T10:00:00+08:00",
      "title": "云同步上线",
      "text": "换台设备，接着写。",
      "details": "在两台设备上登录同一个账号，开启云同步。",
      "url": "https://orangewrite.cn/"
    }
  ]
}
```

`details` 和不含凭证的 HTTPS `url` 可省略。发布新公告时递增版本号。打开消息中心即记录已展示的最高版本，无需展开。缺少数组或空数组表示没有公告。反馈提醒继续使用个人反馈接口。

该接口的 `data.config.notice` 可选，供书架展示公告。对象示例：

```json
{
  "version": 1,
  "text": "写作活动已开始",
  "url": "https://example.com/writing",
  "maxDisplays": 2
}
```

`url` 可省略，配置时使用 HTTPS，且不能包含账号密码。`version` 和 `maxDisplays` 都是正整数。
关闭才计入次数，同一次启动内关闭后隐藏，下一次启动可按剩余次数再次展示。
增加 `version` 会开始新的计数。省略 `notice` 或设置为 `null` 时隐藏。
返回公告时，`data.noticeHost` 标识本次请求的公开主机及端口，客户端用它隔离不同环境的缓存公告。

当前返回示例：

```json
{
  "appId": "flutter_demo",
  "config": {
    "app": "make_flutter_demo_great_again"
  },
  "updatedAt": "2026-04-04T02:03:31.907Z"
}
```

## 5. 命名与 Method 规则

1. 查询使用 `GET`
2. 创建使用 `POST`
3. 局部更新使用 `PATCH`
4. 删除使用 `DELETE`
5. 查询条件放 query
6. 写操作参数放 JSON body
7. 版本统一使用 `/api/v1`

推荐：

```text
GET    /api/v1/ppt/projects
POST   /api/v1/ppt/projects
PATCH  /api/v1/ppt/projects/{projectId}
POST   /api/v1/ppt/exports/pptx
```

不推荐：

```text
/api/v1/pptProjects
/api/v1/createSlide
/api/v1/magic-super-ppt-maker/projects
```

## 6. Header 约定

推荐 Header：

```http
Authorization: Bearer {token}
X-App-Id: my-todo
X-Platform: ios
X-App-Version: 1.2.0
X-Request-Id: xxxxxx
X-Did: <known-installation-id>
X-Uid: <known-user-id>
X-App-Locale: zh-CN
X-App-Country-Code: CN
Accept-Language: zh-CN,zh;q=0.9,en;q=0.8
```

说明：

0. 公共诊断头：`X-Did`、`X-Uid`（仅客户端提示）、`X-Platform`、`X-App-Version` 和 `X-Request-Id` 应由第一方 SDK 在已知时统一发送，未知则省略，不等待初始化。认证始终使用实际令牌/授权结果；无认证 UID 时为空，严禁使用 DID 或客户端 UID 猜测身份。服务端独立生成唯一 requestId，记录合法 clientRequestId；不向第三方供应商转发设备或账号标识。
1. `X-App-Id` 可用于日志、埋点、网关或前置校验
2. `X-App-Locale` 推荐传 BCP 47，如 `zh-CN`、`en-US`
3. `X-App-Country-Code` 推荐传 ISO 3166-1 alpha-2 大写值，如 `CN`、`US`
4. `Accept-Language` 可作为 Web / 浏览器环境的兜底语言来源
5. 邮件发送场景的 region 优先级是：
   `X-Country-Code（可信网关） > X-App-Country-Code > Geo`

## 7. 当前已开放的对外接口

当前仓库已经开放的对外接口，主要是平台层与产品薄代理能力：

| 方法   | Path                                       | 说明                                                                                                                                |
| ------ | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/health`                              | 健康检查                                                                                                                            |
| `POST` | `/api/v1/auth/login`                       | 密码登录                                                                                                                            |
| `POST` | `/api/v1/auth/login/email-code`            | 发送邮箱登录验证码                                                                                                                  |
| `POST` | `/api/v1/auth/login/email`                 | 使用邮箱验证码登录，必要时自动创建账号                                                                                              |
| `POST` | `/api/v1/auth/login/sms-code`              | 发送短信登录验证码                                                                                                                  |
| `POST` | `/api/v1/auth/login/sms`                   | 使用短信验证码登录，必要时自动创建账号                                                                                              |
| `POST` | `/api/v1/auth/login/one-click`             | 使用运营商一键登录 token 登录，必要时自动创建账号                                                                                   |
| `POST` | `/api/v1/auth/password/email-code`         | 发送密码设置 / 重置邮箱验证码                                                                                                       |
| `POST` | `/api/v1/auth/password/sms-code`           | 发送密码设置 / 重置短信验证码                                                                                                       |
| `POST` | `/api/v1/auth/password/set`                | 已登录的邮箱验证码账号直接设置密码，并签发新会话                                                                                    |
| `POST` | `/api/v1/auth/password/reset`              | 使用邮箱验证码重置密码，并直接签发新会话                                                                                            |
| `POST` | `/api/v1/auth/password/reset-by-sms`       | 使用短信验证码重置密码，并直接签发新会话                                                                                            |
| `POST` | `/api/v1/auth/password/change`             | 已登录用户修改密码，并直接签发新会话                                                                                                |
| `POST` | `/api/v1/auth/register/email-code`         | 发送注册邮箱验证码                                                                                                                  |
| `POST` | `/api/v1/auth/register`                    | 邮箱注册并创建账号                                                                                                                  |
| `POST` | `/api/v1/auth/register/sms-code`           | 发送注册短信验证码                                                                                                                  |
| `POST` | `/api/v1/auth/register/sms`                | 短信注册并创建账号                                                                                                                  |
| `POST` | `/api/v1/auth/qr-logins`                   | 创建扫码登录会话并生成二维码内容                                                                                                    |
| `POST` | `/api/v1/auth/qr-logins/{loginId}/confirm` | 移动端确认扫码登录                                                                                                                  |
| `GET`  | `/api/v1/auth/qr-logins/{loginId}`         | PC/Web 轮询扫码登录结果                                                                                                             |
| `POST` | `/api/v1/auth/refresh`                     | 刷新 Access Token                                                                                                                   |
| `POST` | `/api/v1/auth/logout`                      | 登出                                                                                                                                |
| `GET`  | `/api/v1/users/me`                         | 获取当前 Bearer Token 对应的用户信息                                                                                                |
| `POST` | `/api/v1/users/me/delete`                  | 删除当前产品账号访问关系与当前 app 侧个人数据                                                                                       |
| `POST` | `/api/v1/analytics/events/batch`           | 行为事件上报                                                                                                                        |
| `POST` | `/telemetry/ga4`                           | OrangeWrite 官方 GA4 Measurement Protocol JSON 透明转发                                                                            |
| `POST` | `/telemetry/sentry/api/{projectId}/envelope/` | OrangeWrite 官方 Sentry Envelope 透明转发                                                                                        |
| `POST` | `/api/v1/files/presign`                    | 获取上传预签名                                                                                                                      |
| `POST` | `/api/v1/files/confirm`                    | 确认上传完成                                                                                                                        |
| `GET`  | `/api/v1/logs/policy`                      | 获取客户端日志回捞策略                                                                                                              |
| `GET`  | `/api/v1/logs/pull-task`                   | 拉取客户端日志上传任务                                                                                                              |
| `POST` | `/api/v1/logs/tasks/{taskId}/ack`          | 客户端无日志时回执 `no_data`                                                                                                        |
| `POST` | `/api/v1/logs/upload`                      | 上传 AES-GCM + gzip + NDJSON 客户端日志                                                                                             |
| `POST` | `/api/v1/notifications/send`               | 发送通知任务                                                                                                                        |
| `GET`  | `/api/v1/{productKey}/public/config`       | 获取产品公开配置，当前数据来源于后台维护的 `admin.delivery_config`；`bodylog` 与 `lighttick` 为产品专属实现（见各产品章节）                                                                 |
| `GET`  | `/api/v1/{productKey}/public/update`      | 获取产品自己的平台 / 商店升级目录；匿名可读，`download` 目标提供下载地址，`store` 目标提供商店地址                                                                                         |
| `GET`  | `/api/v1/bodylog/profile`                  | 获取或初始化当前 BodyLog 用户的 app-scoped 公开资料                                                                                 |
| `PUT`  | `/api/v1/bodylog/profile`                  | 更新 BodyLog 昵称和预设头像；昵称会经过内容安全检查                                                                                 |
| `GET` / `POST` | `/api/v1/bodylog/friend-requests` | 查询或发起 BodyLog 好友申请                                                                                                        |
| `GET`  | `/api/v1/bodylog/leaderboards/current/public` | 获取 BodyLog 当前周公开排行榜                                                                                                   |
| `GET` / `POST` | `/api/v1/bodylog/invitations`     | 查询邀请奖励进度或创建邀请                                                                                                         |
| `GET` / `POST` | `/api/v1/bodylog/challenges`      | 查询或创建 BodyLog 好友挑战                                                                                                        |
| `POST` | `/api/v1/ai_novel/ai/chat-completions`     | AINovel chat 能力接口，需要 Bearer 鉴权，按 `scene_key` / `sceneKey` 选择服务端 scene；解密后的 inner body 可用 `stream=true` 切到 SSE |
| `GET` | `/api/v1/ai_novel/models` | 支持未登录访问；提供 Bearer 时校验 AINovel scope；返回模型及消耗倍率 |
| `POST` | `/api/v1/ai_novel/ai/embeddings`           | AINovel embeddings 能力接口，需要 Bearer 鉴权，按 `scene_key` / `sceneKey` 选择服务端 scene                                          |
| `POST` | `/api/v1/ai_novel/feedback`                | AINovel 用户反馈提交接口，需要 Bearer 鉴权；正文 trim 后 30–10,000 字，最多 5 张压缩图片；可选内部 SMTP 提醒不会影响提交结果       |
| `GET`  | `/api/v1/ai_novel/statistics`              | 获取当前 AINovel 登录用户的创作统计报告，需要 Bearer 鉴权                                                                           |
| `POST` | `/api/v1/ai_novel/statistics/snapshot`     | 上报当前账号本地写作总量与权威每日字数快照，需要 Bearer 鉴权；服务端校验账号并保留自己的 Token 用量                                  |
| `GET`  | `/api/v1/ai_novel/billing/catalog`        | 获取当前渠道可用的 Plus / Pro 月度、季度、年度商品与支付方式；按 app scope 和账号当前权益返回可用性                              |
| `POST` | `/api/v1/ai_novel/billing/sync`           | 统一同步支付宝或 RevenueCat 会员；客户端不得提交 receipt、token 或用户 ID                                              |
| `POST` | `/api/v1/ai_novel/billing/webhooks/revenuecat` | 接收 RevenueCat 事件并重新读取服务端订阅快照；仅供 RevenueCat 调用                                                       |
| `POST` | `/api/v1/ai_novel/ai-output-reports`      | 提交 AI 消息或章节 revision 举报；按客户端 `submissionId` 幂等，举报原文在服务端加密存储                                              |
| `POST` | `/api/v1/ai_novel/ai-output-reactions`    | 提交最新生成章节的轻量 reaction；当前支持 `chapter_revision + like`                                                                |
| `POST` | `/api/v1/frogsleep/auth/password/login`    | FrogSleep 密码登录，内部固定使用 `appId=frogsleep`                                                                                   |
| `POST` | `/api/v1/frogsleep/auth/token/refresh`     | FrogSleep 刷新 token                                                                                                                 |
| `GET`  | `/api/v1/frogsleep/me`                     | FrogSleep 当前用户信息                                                                                                               |
| `POST` | `/api/v1/frogsleep/devices`                | FrogSleep 设备 / push token 注册                                                                                                     |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites`    | FrogSleep 睡眠搭子邀请                                                                                                               |
| `GET`  | `/api/v1/frogsleep/sleep-buddy/invites/preview` | FrogSleep 睡眠搭子邀请预览 / 登录后恢复，不消费邀请                                                                         |
| `GET`  | `/api/v1/frogsleep/sleep-buddy/guardianship/status` | FrogSleep 共同守护状态快照                                                                                                  |
| `POST` | `/api/v1/frogsleep/sleep-buddy/shared-sessions` | FrogSleep 创建共同守护 session                                                                                              |
| `POST` | `/api/v1/frogsleep/focus-buddy/sessions`   | FrogSleep 专注 session 上报                                                                                                          |
| `POST` | `/api/v1/frogsleep/focus-buddy/match-profile` | FrogSleep 专注搭子匹配资料保存                                                                                                    |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/invite` | FrogSleep 邀请专注搭子候选人                                                                                          |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/dismiss` | FrogSleep 当前用户不再看见该专注匹配候选人                                                                              |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/report` | FrogSleep 当前用户举报该专注匹配候选人，并从后续搜索中排除                                                               |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites`    | FrogSleep 直接邀请专注搭子                                                                                                           |
| `GET`  | `/api/v1/frogsleep/focus-buddy/invites/preview` | FrogSleep 专注搭子邀请预览 / 登录后恢复，不消费邀请                                                                         |
| `GET` / `POST` | `/api/v1/frogsleep/buddy/groups`   | FrogSleep 群组搭子列表 / 创建                                                                                                        |
| `GET` / `PATCH` | `/api/v1/frogsleep/buddy/groups/{groupId}` | FrogSleep 群组搭子详情 / 更新                                                                                              |
| `GET` / `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/invitations` | FrogSleep 群组邀请查询 / 创建                                                                                    |
| `GET`  | `/frogsleep/sleep-buddy-invite`            | FrogSleep 睡眠搭子邀请浏览器中转，302 跳转到 deep link                                                                                |
| `GET`  | `/frogsleep/focus-invite`                  | FrogSleep 专注搭子邀请浏览器中转，302 跳转到 deep link                                                                                |

说明：

1. 当前仓库已经挂出产品级能力：BodyLog 资料、`ai_novel` AI 接口，以及 FrogSleep `/api/v1/frogsleep/*` 业务接口。其余 `novel`、`pomodoro`、`ppt`、`my-todo` 等完整业务路由仍未接入。
2. 新增产品时，应按本规范直接落到 `/api/v1/{productKey}/...`。
3. 扫码登录的对外接入说明见 [docs/public-api-spec.md](docs/public-api-spec.md)。
4. 邮箱验证码登录接口：
   `POST /api/v1/auth/login/email-code` 请求体为 `{ "appId": "app_a", "email": "user@example.com" }`
   `POST /api/v1/auth/login/email` 请求体为 `{ "appId": "app_a", "email": "user@example.com", "emailCode": "123456", "clientType": "app" }`
5. 短信验证码登录接口：
   `POST /api/v1/auth/login/sms-code` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "test": false }`
   `POST /api/v1/auth/login/sms` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "smsCode": "123456", "clientType": "app" }`
   `phoneNa` 可省略，默认按 `+86` 处理；服务端会把手机号标准化后再存储和查询。
   `test` 仅对短信发码接口生效；当为 `true` 时，服务端会照常生成并缓存验证码，但不会真正调用短信发送服务，适合联调和自动化测试。
   同一个验证码在有效期内最多允许输错 10 次；达到上限后，该验证码会立即失效并需要重新发码。
   默认风控阈值由 admin `common/auth-rate-limits` 工作区统一维护；当前默认值为：发码窗口 10 分钟 3 次、验证提交窗口 10 分钟 10 次、账号自然日 10 次、IP 自然小时 20 次。
6. 一键登录接口：
   `POST /api/v1/auth/login/one-click` 请求体为 `{ "appId": "app_a", "token": "native-token", "gyuid": "gyuid", "clientType": "app", "operator": "CM", "sdkPlatform": "android" }`。
   服务端使用 `common.getui_gy_service.apps[appId]` 中直接保存的个验 AppID、AppKey、AppSecret、MasterSecret 调用个验服务端取号，不接受客户端直接传手机号；后台读取配置时会对 AppKey、AppSecret、MasterSecret 脱敏，需要二级密码验证后才能查看明文。
   个验取号成功后会复用手机号登录语义：手机号不存在且 app 允许自动加入时创建 `sms-code-only` 账号并签发会话。
7. 密码相关接口：
   `POST /api/v1/auth/password/email-code` 请求体为 `{ "appId": "app_a", "email": "user@example.com" }`
   `POST /api/v1/auth/password/sms-code` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "test": false }`
   `POST /api/v1/auth/password/set` 请求体为 `{ "appId": "app_a", "password": "Password1234", "clientType": "app" }`
   `POST /api/v1/auth/password/reset` 请求体为 `{ "appId": "app_a", "email": "user@example.com", "emailCode": "123456", "password": "Password1234", "clientType": "app" }`
   `POST /api/v1/auth/password/reset-by-sms` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "smsCode": "123456", "password": "Password1234", "clientType": "app" }`
   `POST /api/v1/auth/password/change` 请求体为 `{ "appId": "app_a", "currentPassword": "OldPass1234", "newPassword": "NewPass1234", "clientType": "app" }`
   `password` / `newPassword` 当前要求为 8-64 个字符，且同时包含字母和数字。
   `password/set` 只允许当前已登录且仍为 `email-code-only` 的账号调用；如果该账号已经有密码，会返回 `409 AUTH_PASSWORD_ALREADY_SET`，此时应改走 `password/change`。
8. 注册相关接口：
   `POST /api/v1/auth/register/email-code` 请求体为 `{ "appId": "app_a", "email": "user@example.com" }`
   `POST /api/v1/auth/register` 请求体为 `{ "appId": "app_a", "email": "user@example.com", "password": "Password1234", "emailCode": "123456", "clientType": "app" }`
   `POST /api/v1/auth/register/sms-code` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "test": false }`
   `POST /api/v1/auth/register/sms` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "smsCode": "123456", "clientType": "app" }`
9. 邮箱不存在时，`POST /api/v1/auth/login/email` 在验证码校验成功后会自动创建账号并完成登录；手机号不存在时，`POST /api/v1/auth/login/sms` 也会按同样规则自动创建账号并登录。
10. `POST /api/v1/auth/password/email-code` 和 `POST /api/v1/auth/password/sms-code` 为了避免账号探测，在目标账号不存在、账号被封或当前 app 不允许该账号走密码找回时，也会返回 `{ accepted: true }`；真正的校验在 `reset` / `reset-by-sms` 阶段完成。
11. 账号删除接口：
    `POST /api/v1/users/me/delete` 需要 Bearer 鉴权，请求体为 `{ "appId": "app_a", "confirmation": "DELETE" }`。
    仅 ai_novel 在收到申请后立即撤销会话和待领取的扫码登录授权、终止未完成的换绑，并将账号置为 PENDING_DELETION。旧响应 deleted=true 表示申请已受理。168 小时内主动登录成功会取消注销，刷新会话、发验证码和未通过地区检查的登录均不会取消。到期后无法恢复，即使 worker 尚未完成清理。
    以下清理对 ai_novel 由 worker 到期执行，其他产品沿用原时机。
    删除语义是 app-scoped：服务端会把当前 `zook_app_users(appId,userId)` 标记为 `DELETED`，撤销该 app 下当前用户所有 session，并清理该 app 下可归属到该用户的运行数据；不会删除或匿名化全局 `zook_users` 身份记录，audit logs 会保留。
    删除后同一 Zook 身份不能被自动重新加入当前 app，后续登录会返回 `403 APP_MEMBER_DELETED`。
12. 当前短信验证码能力已经接入腾讯云短信发送；腾讯云图形验证码能力已在服务端预置，但目前短信主业务默认不启用验证码风控。
13. 本轮不做账号合并和手机号绑定。如果某个手机号已经属于另一条用户记录，短信注册会直接拒绝，不会自动合并或转移绑定。
14. `POST /api/v1/auth/login`、`POST /api/v1/auth/login/email`、`POST /api/v1/auth/login/sms`、`POST /api/v1/auth/password/reset`、`POST /api/v1/auth/password/reset-by-sms`、`POST /api/v1/auth/password/change`、`POST /api/v1/auth/register`、`POST /api/v1/auth/register/sms`、`POST /api/v1/auth/refresh` 以及扫码登录轮询成功时，响应体里都会直接带 `user`，客户端不需要为了首屏再补打一枪用户信息。
15. `GET /api/v1/users/me` 用于 App 重启、刷新页面或恢复登录态时重新拉取当前用户信息；它会按 Bearer Token 的 `app_id` 校验作用域，如果同时传 `X-App-Id`，必须与 token 一致。
    对支持登录方式绑定的应用，`user.accountSecurity.bindings[].maskedValue` 与 `/api/v1/auth/identity-changes` 及其发码接口中的手机号掩码由服务端生成。格式为区号、空格、本地号码前三位、逐位星号和后四位，例如 `+86 138****0001`。本地号码不足八位时保留区号和后四位，其余位用星号遮盖。客户端直接使用这些展示字段。
16. `clientType = "web"` 时，服务端会通过 `Set-Cookie` 写入 refresh token。当前 API 默认使用跨站友好的 `SameSite=None; Secure`，前端请求必须带 `credentials: "include"`；如果是同站部署，也可以通过 `AUTH_REFRESH_COOKIE_SAMESITE=Lax` 切回更保守的策略。
17. 当前 `user` 结构为：

```json
{
  "id": "user_alice",
  "name": "alice",
  "email": "alice@example.com",
  "phone": null,
  "avatarUrl": null,
  "hasPassword": true
}
```

16. 目前 `name` 会根据现有账号信息推导，优先取邮箱前缀，其次取手机号；`avatarUrl` 预留为 `null`，后续可平滑扩展。
17. `hasPassword` 用于标识当前账号是否已经设置过密码：

- `false`：当前仍是 `email-code-only` 或 `sms-code-only` 账号，前端应展示“设置密码”
- `true`：前端应展示“修改密码”

当 `hasPassword = false` 的账号尝试 `POST /api/v1/auth/login` 密码登录时，服务端返回 `401 AUTH_PASSWORD_NOT_SET`，`message` 会按请求语言本地化，提示用户先使用验证码登录并在账号设置中设置密码。
如果账号不存在，密码登录返回 `401 AUTH_ACCOUNT_NOT_FOUND`，`message` 会按请求语言本地化提示账号不存在；如果账号存在但密码错误，仍返回 `401 AUTH_INVALID_CREDENTIAL`。

登录和刷新响应中的 accessToken、refreshToken 均作为 opaque credential 使用；当前 access token 实现不是标准 JWT，客户端不得拆解 token 推断身份或权限。新签发 Access Token 默认有效期为 3600 秒，客户端以响应的 `expiresIn`（剩余秒数）为准；已签发 Token 的原有效期不变。Refresh Token 仍为 60 天滚动有效期。App 的 `scope=current` 登出须在 JSON body 提供当前 refreshToken，Web 可使用 HttpOnly refresh cookie；`scope=all` 无需 refreshToken。单设备登出撤销 refresh 凭证，不承诺立即使已发 access token 失效；健康产品另需可撤销的设备会话。

LightTick Web 使用 HttpOnly 刷新 Cookie 时，可为 `POST /api/v1/auth/refresh` 提供一次性的 UUIDv4 `Idempotency-Key`。请求体必须明确指定 `appId: "lighttick"` 和 `clientType: "web"`，并省略 `refreshToken`。同一次刷新若丢失响应，可在首次刷新后的 20 秒内用原键重试，原 Cookie 或此次已写入的 Cookie 都能取回同一仍有效的新 Cookie。重试保留原签发时计算的有效期，仍校验账号和会话当前状态。过期、撤销或不匹配的重试返回 401，格式无效的键返回 400。省略此键、其他 App 或原生凭据继续使用现有轮换流程。

18. `POST /api/v1/auth/logout` 当 `scope = “all”` 时，会立即撤销当前 app 下该用户的全部 refresh token，并使现有 access token 立刻失效；客户端收到成功响应后应直接清理本地旧 token。
19. `ai_novel` 的两个 AI 接口都要求 `Authorization: Bearer <access_token>` 与 `X-App-Id: ai_novel`；AINovel 还会发送持久设备标识 `X-Did`，Zook 将其与认证 UID 组合用于稳定的 Provider 分桶。DID 或 UID 任一清洗后不足 3 个字母数字字符时，该项使用内部随机值替代。未登录返回 `401 AUTH_BEARER_REQUIRED`，`app_id` 或 `X-App-Id` 不一致返回 `403 AUTH_APP_SCOPE_MISMATCH`。
19a. AINovel Billing 使用 `/api/v1/ai_novel/billing/...` 产品命名空间。`GET /api/v1/users/me` 的 `data.membership` 只表示当前 Bearer Token app scope 下的权益；同一用户在不同 app 的权益互不通用。App Store 与 Google Play 使用 RevenueCat；CN 中国 Android 应用商店、官网直装 Android、Web、Windows 在显式配置启用后支持一次性支付宝会员。全球 Web / Windows 用户引导至 iOS 或 Android 订阅。

公开 catalog 的每个 product 另含 `benefits:[{key,text,included,order,comingSoon}]` 和 `usage:{credits,resetPeriod:"P7D"}`。文案复用现有 locale query / X-App-Locale / Accept-Language 解析及语言回退，不在 data 回传 locale；客户端只展示排序后的文案及勾选/灰色状态，comingSoon 不显示为已可用。公共额度复用实际创作点策略，不能当个人剩余余额或授权结果。现有 app config `ai_novel.billing_benefits` 可分别覆盖 plus/pro 数组，text 使用 locale→文案的对象，`{credits}` 引用实际档位额度；未配置档位使用默认值。默认提供全部 20 种语言，缺失配置语言沿用共享语言回退。该配置不是计费或权限配置。客户端缓存需包含权益并按请求语言隔离；相同内容不闪烁，内容改变立即更新。

`products[].purchaseSubtitle` 是服务端按同一 locale 系统解析的可选支付按钮副标题（字符串或 null）。未配置、缺失、null 或空白时客户端隐藏整行，不按支付渠道/周期生成默认文案；客户端目录缓存及店铺报价适配必须保留此字段，服务端更新或清空后刷新即生效。

`products[].purchaseTitle` 是可选的本地化主按钮完整文案。非空时直接显示；缺失、null、空白时回退客户端当前语言的默认「立即开通」。客户端不得自动追加价格、分隔符或周期文案，月/季/年规则一致；不覆盖登录或渠道不可用状态。缓存及店铺报价适配同样保留此字段。

catalog 的可选 `display:{title,agreement,plusLabel,proLabel}` 与产品的 `periodLabel` 为完整本地化文案；缺失/null/空白时使用客户端对应的必要多语言默认值。`products[].displayName` 为完整商品名，不解析 productKey 拼接；`badgeText` 为可选营销标签，未配置就隐藏，不按周期推断试用或划线原价。所有展示字段随现有目录缓存保存、更新和清空。`providers[].price.localizedDisplay` 为完整格式化价格；App Store/Google Play 客户端仍以商店 SDK 返回的价格字符串优先，旧响应缺失时仅做金额格式化，不拼营销文案。

支付宝创建订单响应可选 `display:{title,hint,waiting,productName,amountText}` 供当前页二维码弹框直接展示。必要提示缺省使用客户端多语言，商品名缺省显示通用会员标题而非猜测商品 ID。`amountText` 只由订单真实 CNY 金额格式化产生，不接受营销配置覆盖；身份、金额、支付/发放验证仍以 `order` 与现有确认流程为准。

二维码展示配置不作为创建或幂等重试订单的前置校验：无关页面文案不参与此路径，错误格式的配置 JSON 视为没有展示覆盖；无效的二维码本地化字段分别回退为空，其他有效字段仍保留。客户端使用必要默认提示。此容错仅针对可选文案，不放宽订单、鉴权、金额或支付确认校验。支付按钮副标题只显示一行，超出以省略号截断，不换行。

`GET /api/v1/ai_novel/billing/catalog` 支持可选认证，但只返回公开套餐、已配置价格和渠道信息，不读取或写入个人会员数据。不发送 Authorization 时使用 `X-App-Region` 的 CN / GLOBAL 提示（缺省 GLOBAL）；有效 Bearer 使用账号持久地区。无效或过期的认证返回 401，不能降级为匿名请求。响应禁止缓存。个人购买限制由 UserInfo 的 `membership.active`、`expiresAt` 和 `source` 表达：有效且未到期的会员只能在原渠道购买，取消续订不提前解除限制。客户端复用这份会员结构展示限制，不另建重复字段。下单、订单查询、会员查询和购买确认仍要求认证，并独立校验渠道。未登录客户端保留公开价格，购买按钮先打开登录。
19b. AINovel 商品固定提供 `plus_monthly`、`plus_quarterly`、`plus_yearly`、`pro_monthly`、`pro_quarterly`、`pro_yearly` 六个逻辑商品；价格和 provider ID 由服务端 app-scoped catalog 配置返回，客户端不得提交金额或 provider 订单号。RevenueCat entitlement ID 与业务 tier 分开：`plus` 商品使用 `orangewrite_plus`，`pro` 商品使用 `orangewrite_pro`。若另一渠道仍有有效会员，当前渠道入口返回不可用并提示回到原平台管理。
19c. 登录后购买、恢复、启动及显式重查调用 `POST /api/v1/ai_novel/billing/sync`，统一入口为 `syncMembership`。body 为 `{provider: alipay|revenuecat, reason?: purchase|restore|app_start|retry, purchaseReference?: {kind: alipay_order|store_transaction,id}}`。引用只定位待验证交易，不是付款凭证；kind须匹配provider。用户/App与支付环境来自认证和服务端策略。返回 `{syncStatus: complete|pending,membership,targetPurchase,pendingOrderCount,checkedAt}`；targetPurchase为null或`{reference,status:pending|paid|closed|failed,entitlementStatus:applied|blocked|not_applicable|pending}`。当前会员与本次付款确认独立：历史订单pending不推翻本次paid/applied；已确认旧付款也可能已过期。普通业务只读本地权益按服务端时间判定，不查询供应商。

RevenueCat 的目标交易确认使用本轮完整、已校验 App/用户/环境的快照，以及经既有写入路径合并后的本地交易事实。有效期内的目标必须有其所属订阅的商品/权益证据；不能借用另一笔订阅或当前最高套餐。已验证且已结束的付款周期可以返回 `paid/applied`，当前会员仍按真实到期状态返回，不补发时长。已退款/撤销/删除账号的交易返回 `blocked`；未结束周期仍检查当前支付来源冲突，已结束的历史周期不阻止用户后续合法换渠道。有效期内的权益证据还必须通过既有快照新鲜度保护，较旧查询晚到不能误报成功；缺失目标、权益证据不足或尚未持久化保持 `pending`。

19d. RevenueCat webhook 地址为 `POST /api/v1/ai_novel/billing/webhooks/revenuecat`，按 `app_id + event.id` 幂等。部署端必须配置服务端密钥 `REVENUECAT_AI_NOVEL_SECRET_API_KEY`，以及 webhook 的 `REVENUECAT_AI_NOVEL_WEBHOOK_AUTHORIZATION`（完整 Authorization header 值）。RC Project、Apple/Google App ID 统一定义在 `src/modules/billing/ainovel-payment-config.ts`，不再通过 env 配置。RC webhook 必须配置相同静态 Authorization header；当前 HTTP 入口 JSON 解析前不保留 raw body，因此不验证 RevenueCat HMAC 签名，不能使用 HMAC-only 部署。Webhook 只触发 RevenueCat customer API 重新读取，绝不单凭 webhook body 授权；未知事件和未知用户记录为 ignored。会员投影和交易证据存 PostgreSQL 的 `ai_novel` app scope；重复同步按 provider transaction ID upsert。账号删除时会员投影软失效，订单证据保留并标记 `account_deleted_at` 供财务审计。

19e. 服务端仅使用 RevenueCat REST V2，没有 V1 fallback；V2 服务端密钥需要客户信息只读权限和 `project_configuration:products:read`，不需要退款、删除或授予权益的写权限。同步完整读取 customer subscriptions / active entitlements、验证 product.app_id、读取 subscription transactions 后统一入库；分页或任一 provider 请求失败都返回 pending，不写入部分结果。会员观察时间在查询发起时确定，避免旧查询晚到覆盖新状态；财务记录按 provider 交易时间排序，普通查询不能伪装成退款撤销。订阅金额读取单笔交易的本币 gross，而不是累计收入。V2 交易金额没有退款事件时间，负收入本身不判定为退款；财务退款/撤销记录依赖明确的已鉴权 webhook 事件，会员失效仍可由 V2 查询独立确认。Webhook 的 `api_version: 1.0` 是事件格式，与 REST V2 无关。

RevenueCat 会员快照保存原始 `auto_renewal_status`，独立于兼容字段 `autoRenew`。`autoRenew` 是宽松的续订标记：已安排续订、换套餐、待同意涨价和下一期已付款为 true；明确取消或暂停为 false；未知状态为 null。已付款下一期若 `pending_changes` 明确为取消或暂停则为 false。会员有效性仍由上游访问权限及到期时间决定，不由该标记决定。原始状态反映最后一次同步的上游快照，不保证实时。
19f. Google Play 使用六个同名 subscription，各自绑定 `auto-renew` base plan；catalog 返回的 `providerProductId` 为 `<productKey>:auto-renew`，业务 `productKey` 不变。服务端按代码中的独立 Apple/Google RC App ID 校验对应 store（不是 Android 包名）。客户端内置对应 Public SDK key；公开配置只保留可选 HTTPS `billing.revenueCat.proxyUrl`。未知 base plan、跨 App/store 商品均不能授权；仅 Google Global 包启用购买，商户与凭证未配置前不能视为真实支付可用。

19g. Alipay uses authenticated `POST /api/v1/ai_novel/billing/alipay/orders` (Bearer + `X-App-Id: ai_novel`), body `{productKey,platform,distribution,idempotencyKey,checkoutMode?}`. Supported pairs are `android` with `china_android_store`/`direct_android`, `web/web`, and `windows/windows`, CN accounts only. Mobile Web selects `mobile_web` (`alipay.trade.wap.pay`); desktop Web and Windows select `desktop_web` (`alipay.trade.page.pay`, `FAST_INSTANT_TRADE_PAY`, embedded QR mode 4). Web and Windows must supply their checkout mode; the old `qr` mode and precreate path are removed. `desktop_web` returns the existing `{type:"page",url}` signed HTTPS URL for an iframe (HtmlElementView on Web, WebView2-backed WebView on Windows), without a return URL that could navigate the parent. Browser navigation/frame events are never settlement evidence; continue querying the owned order. The merchant must have computer-website-payment capability enabled. Native Android omits mode; Windows rejects mobile_web. Six Plus/Pro monthly/quarterly/yearly keys match the store catalog. Server freezes price, mode, merchant identity and ownership before preparing checkout; the same key within one payment environment replays the same order, changed inputs return 409; production and sandbox may independently use the same key (migration 084). Response envelope data is `{order,payment}`: payment is `{type:"app",orderString}`, `{type:"page",url}`, or null for terminal/expired checkout. Checkout preparation failures retain the owned pending order for reconciliation. The provider-facing subject is the CN customer-facing product name (for example `橘子写作 Plus 年度会员`), never an internal product key. This applies to Android app, mobile Web, desktop Web and Windows checkout. Do not log these checkout payloads.

New `orderId` / Alipay `out_trade_no` format is `ow_{and|web|win}_{a01|a03|a12|b01|b03|b12}_{userId first 6 characters}_{16 random hex characters}`. `a` is Plus, `b` Pro; numbers are months. No timestamp or user hash is included. User prefixes may contain ASCII letters/digits, `_` or `-`, and are diagnostic only. Existing `ow_`/`alp_` plus 32-hex IDs remain supported and unchanged. Do not infer ownership or entitlement from order text. Apply migration 073 before deploying the new generator.

Apple App Store, Google Play and Alipay are pairwise exclusive while membership is active and unexpired, including cancelled renewal until expiry. Catalog availability reflects public channel configuration only; personal cross-channel restrictions come from UserInfo membership (active, expiresAt, source). Same-channel purchase and changing channel after expiry remain allowed. RC confirmation/webhook cannot replace an established active channel with another store's higher tier. Verified financial transactions remain recorded, server logs identify `provider_conflict`, and `/billing/sync` returns `pending` for conflicting active evidence rather than falsely confirming activation. Client hints identify the original channel using `membership.source`. These checks do not prevent charges made directly through a store by bypassed or concurrent clients; support resolves exceptional double payments.

19g-1. An authenticated CN Alipay client can request `GET /api/v1/ai_novel/billing/alipay/upgrade-quote?platform=web&distribution=web`. Send the returned Pro product key and use the quote ID as both `upgradeQuoteId` and `idempotencyKey` on the existing orders POST. The quote covers all remaining Plus periods at the matching Pro prices minus actual Plus payments, rounding remaining time up to whole hours. Payment preserves expiry and weekly usage. Existing clients omit the upgrade field for ordinary purchases. Previewing a quote does not cancel pending Plus payments. On a valid upgrade POST, Zook attempts signed Alipay closure of unpaid Plus orders, reconciles uncertain responses, and revalidates under the checkout lock. A missing trade alone cannot invalidate a live QR code. While an upgrade is pending, retries on the same channel resume its checkout and conflicting orders wait for reconciliation.

19h. `GET /api/v1/ai_novel/billing/alipay/orders/{orderId}` 仅返回已持久化的 `{order,membership}`，不查支付宝、不结算；需主动核实使用上述POST同步入口，purchaseReference.kind=alipay_order。服务端按用户与环境发现订单，本地恢复记录只用于找回丢失的下单身份。明确结果不重查，paid未应用只本地补齐；pending订单逐笔查询，每笔本轮一次。每个支付宝或RC外部HTTP查询超时20秒（RC多页各自20秒），多笔耗时累加；不设置整个同步固定总超时、不自动连重试、不合并不同请求。超时/验签失败保留待确认并继续。所有付款事实经同一短事务结算，网络请求在事务外；同等级按付款时间和稳定订单顺序累计日历月，重复确认不加时。普通读取本地区间，Pro到期可自动回落仍有效Plus。

19i. `POST /api/v1/ai_novel/billing/webhooks/alipay` accepts bounded (16 KiB), non-duplicated form fields. Official `alipay-sdk` validates RSA2 via `checkNotifySignV2`; official order queries use `validateSign:true`. Notify app/seller and all settlement order/amount/trade identifiers must match frozen order facts. Query app identity is tied to configured signed merchant SDK requests, not a presumed response app_id; optional response seller/app fields are validated. Query and notify share atomic, exactly-once settlement. Success acknowledgement is exactly raw text `success` (no quotes/newline). Deleted accounts retain financial evidence without re-granting access.

19j. Payment environment admission follows only the trusted deployment identity (`DEPLOY_SLOT`, otherwise `APP_ENV`): local/dev/development/test support both production and sandbox; online/production/missing/unknown allow production only. There is no Alipay environment selector or sandbox enable flag. Both environments reuse the same checkout, verification, settlement and recovery implementation. Code-owned merchant identities and gateways select separate fixed Secret directories (`production` and `sandbox`), with no key-path env variables. Local Secrets live under `~/.zook/secrets/ainovel-alipay`; containers use `/run/secrets/ainovel-alipay`; each environment directory contains `app-private-key.pem` and `alipay-public-key.pem`. Only complete readable keysets expose new checkout. RevenueCat API/webhook credentials retain their existing Secret injection. Notify URLs follow the trusted dev/online deployment slot; browser return targets `https://orangewrite.cn/app/#/membership` (navigation only; desktop/Windows omit it). Sandbox omits callbacks. Local production has no public notify target and confirms through verified queries/recovery. Never route local production callbacks to another deployment.
19j-1. Alipay production and sandbox share one price catalog within each deployment; local/dev/online Admin configurations remain independent. Prices are edited in Admin → ai_novel → 配置管理, under `admin.delivery_config` → `billing.alipay.prices`. All six products require integer CNY minor-unit amounts from 1 through 999999999999, matching the settlement amount format. Save and revision restore use the canonical versioned configuration path; catalog and new orders read the latest revision without restart. There is no env or code price fallback. Remove `billing.alipay` to stop new sales. Existing order amounts, idempotent replay, notifications, synchronization and recovery remain bound to the frozen order facts, including after prices are removed. App Store/Google Play localized prices remain store-owned.

19k. A verified Alipay `TRADE_CLOSED` notification with a cumulative `refund_fee` matching the frozen order amount and a valid `gmt_refund` records a full refund on the original transaction and rebuilds access from the customer's remaining orders in the same environment. The transaction retains the original payment amount. A later payment notification can fill a missing purchase timestamp while preserving the refund. Refund execution, partial-refund accounting and reconciliation for missed callbacks are outside this flow. Confirm the merchant delivers full-refund callbacks for each live checkout mode. Alipay documents desktop-web `TRADE_CLOSED` delivery as off by default. Admin pending/closed/failed quoted amounts are excluded from revenue. Billing logs contain identifiers and outcomes only. [Alipay desktop-web notification documentation](https://s.apifox.cn/apidoc/docs-site/3618910/doc-3271412)

Alipay recovery: the API process runs a startup pass and a one-minute bounded pass (20 orders maximum per allowed payment environment, sequential queries within each environment, no overlapping passes) through `syncAlipayMembership` and the same canonical settlement as notifications. Authenticated GET order reads are pure; clients explicitly call POST membership sync to verify pending payments or reconcile local grants. Each provider HTTP query has a 20-second timeout. Trusted local refunded/revoked facts revoke the corresponding grant during sync without requerying settled payments. Merchant/environment and deleted-account restrictions remain enforced. See [internal recovery operation](docs/ainovel-alipay-recovery.md).
19l. 创作点统一使用账号独立 7 天窗口，不按自然周/月刷新。Plus / Pro 的起点为服务端验证的连续会员期购买时间；连续续费只延长有效期，升级不移动窗口和已消耗量，中断后的重购开启新窗口。Free 以首次创建额度账户为起点。`GET /api/v1/ai_novel/credits` 返回精确整数微点、权威 tier 和 `refreshAt`；时区只影响客户端时间展示。旧会员缺少可信支付锚点时返回 `AINOVEL_CREDITS_MEMBERSHIP_ANCHOR_UNAVAILABLE`，应同步会员后重试，不伪造余额；过期的并发权益快照返回 `AINOVEL_CREDITS_ENTITLEMENT_STALE`，重试查询。旧测试余额迁移不额外补满。当前配置为 Free 200 / Plus 1,000 / Pro 4,000，周额度成本需重新核定；额度校验和扣费始终执行，Auto 的免扣由模型选择配置中的 `autoFree` 控制；月付/季付/年付商品不受窗口规则影响。
19m. AINovel 普通 AI 请求的并发上限为每个 API 实例、每个计费环境下同一账号 6 个。导入早期章节批量摘要（`summarize_cold_batch`）单独计数。超出相应上限时会返回 `409 AINOVEL_CREDITS_JOB_CONFLICT`，流式请求通过错误事件返回。
20. `ai_novel` 的两个 AI 接口都是 scene-first 协议：客户端必须传 `scene_key` 或 `sceneKey`；不得直传 `model`、`providerModel`、`modelKey` 这类底层选模字段。`scene_key` 只选择 Prompt、工具与响应工作流；通用 Auto 选模使用服务端版本化的 `ai_novel.model_selection.chat.default` 加权数组，并复用通用 LLM 的 `X-Did + auth UID` routing affinity。Provider 与上游模型路由仍统一归 `common.llm_service`。 `import_book_agent` 的早期章节批量摘要步骤（`context.stepName=summarize_cold_batch`）由 Zook 固定使用逻辑模型 `deepseek-v4-flash`、关闭思考，并要求调用唯一开放的提交工具 `submit_rolling_snapshot`。客户端的 Auto 或手选模型不能覆盖此步骤的模型，也不会切换到其他逻辑模型重试。供应商仍由该模型的现有路由配置决定。`admin.delivery_config.importBook.maxParallelBatches` 同时控制客户端调度和 Zook 的每账号批量摘要并发，默认 4。建议在进行中的导入结束后再下调。 早期摘要（`summarize_cold_batch`）、早期快照（`generate_cold_snapshot`）、近期精读（`read_recent_checkpoint_groups`）及新版最后三章精读（`context.stepName=read_final_hot_batch`，提供 `submit_hot_handoff` 且无 `read_imported_chapter_batch`）保留客户端传入的完整消息历史，包括工具调用、工具结果和补交提醒。早期摘要、早期快照和近期精读仅含补交提醒的后续轮次会按剩余上下文下调输出上限。`import_book_agent` 在客户端未传 `maxTokens` 时默认 49,152 输出 tokens。AINovel 最后三章精读及其补交轮使用同一额度，Zook 保留该额度。超限时返回 `AI_CONTEXT_TOO_LONG`。
21. `POST /api/v1/ai_novel/ai/chat-completions` 至少需要 `scene_key + messages`；`chat_compaction` 是无工具、可流式取消的 Pi context compaction 摘要 scene，不作为用户可见 AI 回复使用；`POST /api/v1/ai_novel/ai/embeddings` 至少需要 `scene_key + input`。
22. `ai_novel` 的两个 AI 接口使用应用层 AES-256-GCM JSON 加密 envelope；只有鉴权失败、`appId` 不匹配、外层 envelope 非法、未知 `keyId`、算法不支持、或请求解密失败时才返回明文错误。
23. 一旦 AI 请求解密成功，业务成功结果与业务错误都会加密返回；客户端需要先解密，再读取其中的标准 `code + message + data + requestId` 响应包。
24. `POST /api/v1/ai_novel/ai/chat-completions` 在 `stream=true` 时返回 `text/event-stream`；每个 SSE `data:` 事件仍是加密 outer envelope。解密后的正常事件包括 `reasoning_delta`、`content_delta`、`tool_call_delta`、`tool_call`、`usage`、`done`。`tool_call_delta` 仅是 provider/tool 参数进度，步骤 UI、重试和本地化仍由 AINovel 负责。assistant 历史可携带 `reasoningContent`，Zook 在兼容 provider 请求中转为 `reasoning_content`；`completionTokens` 已包含 reasoning 子集，客户端不得重复相加。`usage.contextWindowTokens` 是 Zook 固定下发的 256,000-token Agent operating budget，不按模型或 provider route 变化；`contextUsedRatio` 按该预算计算。所有 Agent scene 均只由 Zook 输出单轮模型结果，AINovel Pi Agent 执行工具并决定后续回合。Pi-v1 的 raw context 不进入 provider prompt；Zook 先按工具定义的版本范围与协议条件筛选，再与加密 `suppliedTools` 取交集。interactive Write Agent 在携带批准 catalog 和 `read` capability 时获得受限虚拟 `read(path)`：AINovel 在每个 app 生命周期首次通过加密 `agent-skills/query` / `agent-skills/fetch` 更新并固定本地 snapshot，Skill 与 references 的读取不在 tool round 内访问网络。旧客户端、其他 Agent scene 和 Generation Job 均不提供该 capability。Zook 不修复工具名大小写、不重写 tool payload，也不执行客户端 Skill。断开 SSE 会取消上游流；之后不保证有 `usage` 或 `done`，客户端必须持久化已收到的增量为 interrupted 状态。`AI_CONTEXT_TOO_LONG`、rate limit、timeout、provider 格式和配置错误各保留稳定业务码。
24a. `POST /api/v1/ai_novel/agent-skills/query` 与 `POST /api/v1/ai_novel/agent-skills/fetch` 都使用相同 AES-256-GCM envelope 与 `ai_novel` 鉴权。query 的解密 response 只含 manifest（Skill name、description、虚拟 location、version、hash）；fetch 必须携带该 manifest 的 `skillSetVersion` 和非空去重 Skill name 列表，才返回指定的 text-only Skill package。客户端须在 app 生命周期首次懒加载时原子固定一个本地 snapshot；`AINOVEL_SKILL_SET_STALE` 表示必须重新 query，禁止拼接不同 revision 的 package。
24b. `POST /api/v1/ai_novel/tool-usage` 使用同一加密与鉴权协议。解密请求包含 `sceneKey` 和 1–100 条 `events`，每条提供 `eventId`、`toolName`，成功读取技能入口文件时另提供 `skillName`。Zook 按鉴权 appId 与 eventId 去重；成功时解密 `data` 为 `{ "accepted": true }`。
24b. AINovel 工具按场景及每个工具定义内的版本/协议可见性筛选。新增分章场景 `import_chapter_segmentation` 的 `match`、`read_lines`、`preview_chapters`、`submit_chapters` 要求 `X-App-Version >= 1.8.0` 且解密请求为 `agentProtocol: "pi-v1"`，再与客户端本轮 `context.suppliedTools` 取交集。版本头接受 `major.minor.patch` 及可选数字 `+build`，按 release 数字比较；未传、无法识别或预发布版本不满足新工具门槛。既有无版本门槛工具继续兼容旧客户端。`visibility.maxAppVersion` 为可选的包含上界，省略表示不限制最大版本；可只设置上界，或与 `minAppVersion` 组成闭区间，最小值不得大于最大值。不可见的必需工具会在上游调用前返回加密 `REQ_INVALID_BODY`；后台结构化任务的必需提交工具也执行版本/协议规则，但不依赖客户端 `suppliedTools`。
25. **仅 local 联调环境**允许在 AI 加密 envelope 外层额外挂一个明文字段用于第 8 人员排查：客户端请求体可带 `localDebugRequestPlaintext`，服务端 chat-completion 成功响应可带 `localDebugResponseText`。这两个字段都只是调试镜像，前后端业务逻辑都不得依赖它们。
26. **仅 local / dev 环境**开放 AINovel Trace Console：`POST /api/v1/ai_novel/debug/traces` 接收稳定 `sessionId`（详情页称为 `cid`）、结构化 trace capture 与最小 metadata（`kind`、`status`、可选 `bookId` / `chapterId` / `title`），并由鉴权用户自动记录 `uid`；按 `kind + sessionId` 追加保存。`GET /api/v1/ai_novel/debug/traces/data` 支持按 `uid`、`cid`、kind、status、book、chapter 和关键词过滤，默认按最近活动返回 sessions；`GET /api/v1/ai_novel/debug/traces/{sessionId}?kind=...` 默认渲染 Sessions → Turns → request details 的 HTML，使用 `Accept: application/json` 时返回同一会话的结构化 session、manifest 列表和 normalized view model，供 Admin `/conversation-records` 直接显示；turn 按一次用户消息及其 Pi/tool loop 聚合，并显示相邻 turn 的上下文 diff、彩色消息、可折叠历史请求和原始 JSON。AINovel 不生成或上传 HTML，发送使用 5 秒上限的 best-effort 异步任务，不阻塞产品完成。写入接口要求 `Authorization: Bearer <access_token>` 与 `X-App-Id: ai_novel`；shared dev 的全部 GET 复用 Admin 认证，本机 local/test 可直接查看。所有这些路由在 online / production 或非 local/dev host 都返回 `404`：代码可随 Zook 发布，但线上既不接收 trace、也不写文件、更不暴露 Console。
27. `POST /api/v1/ai_novel/ai-output-reports` 支持 `chat_message` 与 `chapter_revision`；举报接收以 `submissionId`、target、分类、scene 和非空原文为最小必需信息，`messageId` / `sessionId` / 章节定位等相关元数据只用于尽力关联，缺失时不拒绝举报。`contentHash` 由服务端按实际收到的原文统一计算；章节 `chapterId` 为零基，第一章可传 `0`。合规举报入口不做会拒绝有效举报的同步频率限制；滥用识别和处置应在受理后异步完成。服务端只在受限 Admin detail 接口解密举报原文，普通列表、日志和 audit payload 不包含原文。`POST /api/v1/ai_novel/ai-output-reactions` 当前只接受章节 revision 的 `like`，并使用相同的零基 `chapterId`。
28. 客户端日志回捞现在使用轻量 claim 模式：先调 `GET /api/v1/logs/policy`，再用 `X-Did` 调 `GET /api/v1/logs/pull-task` 领取任务；有日志时用 `POST /api/v1/logs/upload` 并带 `X-Log-Claim-Token` 上传，无日志时用 `POST /api/v1/logs/tasks/{taskId}/ack` 回执 `no_data`。后端实现细节见 [docs/client-log-remote-pull-backend.md](docs/client-log-remote-pull-backend.md)。
29. 服务端不再把上传日志逐行落库；上传成功后会把解密解压后的 `.ndjson` 文件直接存到本地，并在 admin 的 `Remote Log Pull` 页面里提供”查看日志 / 下载原始文件”。日志浏览解析发生在前端，不做服务端分页。

30. AINovel chat completion 的解密 inner body 可选传 `agentProtocol = "pi-v1"`。该协议在保持同一 endpoint、加密 envelope 与 SSE event shape 的前提下启用按需上下文：Zook 不把 raw `context` 串行化进 system prompt 或 user message；AINovel Pi Agent 通过真实 read tool 获取 Meta、Contract、MainLine、Draft 与其他当前状态。未传字段的旧客户端保持旧 context 组装；未知值返回 `400 REQ_INVALID_BODY`。
30. 如果客户端在本地重试超过阈值后仍然上传失败，可以调用 `POST /api/v1/logs/tasks/{taskId}/fail` 主动把任务标记为 `FAILED`，并附带失败原因，方便 admin 排障。
31. admin 当前还提供 `Remote Log Pull` 的独立日志详情页：任务列表只展示摘要，点”查看日志”后进入详情页查看任务摘要、文件摘要和本地解析后的日志表格。
32. `/telemetry/ga4` 与 `/telemetry/sentry/api/{projectId}/envelope/` 是
    provider wire-format 透明网关，不使用 `/api/v1` 业务响应 envelope，也不要求
    Bearer token。服务端只接受固定 GA4 destination 与固定 Sentry
    project/public key/origin，不接受客户端指定上游。请求体、GA4 secret、Sentry
    public key 均不写日志；详细配置与边界见
    `deploy_configs/*.env.example` 和 `src/modules/telemetry/`。Sentry event ID
    响应与限流 header 会透传；Sentry Envelope 支持原生 minidump 附件，最大
    8 MiB，接收与上游期限各 30 秒；GA4 的体积与超时限制保持不变。`X-Forwarded-For` 只在直接连接来自 loopback 或
    `ZOOK_TRUSTED_PROXY_IPS` 明确列出的代理时参与每 IP 限流。

### 7.1 Registration and session recovery guarantees

- Fixed email test codes require explicit `APP_ENV=local` with `NODE_ENV` other than `production`. Missing or loopback client addresses do not enable test login.
- Email and SMS code endpoints reserve verification state and limits in a short transaction, then contact the provider outside that transaction. Email provider requests time out after 10 seconds. A late failed send cannot erase a newer challenge.
- New-user registration rolls back the identity and membership if session persistence fails. The registration code remains available for retry until successfully consumed or expired.
- Refresh validates account access before atomically committing the replacement token and indexes. Transient failures before commit allow retrying the original token. Explicit account-region denials still revoke the denied device refresh chain. Concurrent refresh has one winner; the successfully replaced token returns `AUTH_REFRESH_TOKEN_REVOKED`.
- Setting, changing, or resetting the shared password invalidates prior access and refresh tokens across all apps and issues a new session for the current app. Ordinary `logout(scope=all)` and app-account deletion retain their app-only scope.


## 8. BodyLog API

BodyLog 固定使用 `appId = "bodylog"`。登录和注册复用平台邮箱验证码接口：

```text
POST /api/v1/auth/login/email-code
POST /api/v1/auth/login/email
```

请求体中的 `appId` 必须为 `bodylog`。所有 `/api/v1/bodylog/*` 接口必须携带 BodyLog Bearer token；如传
`X-App-Id`，其值也必须为 `bodylog`。

| 方法 | Path | 请求体 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/v1/bodylog/profile` | 无 | 首次读取会创建未完成资料 |
| `PUT` | `/api/v1/bodylog/profile` | `{ "nickname": "薄荷同行者", "avatarKey": "mint_runner" }` | 完成或更新资料 |
| `GET` / `POST` | `/api/v1/bodylog/friend-requests` | POST: `{ "targetUserId": "user_456" }` | 查询待处理申请或发起好友申请 |
| `POST` | `/api/v1/bodylog/friend-requests/{requestId}/{accept\|reject}` | 无 | 接受或拒绝收到的好友申请 |
| `GET` / `DELETE` | `/api/v1/bodylog/friends[/{friendUserId}]` | 无 | 查询或删除好友 |
| `GET` / `POST` / `DELETE` | `/api/v1/bodylog/blocks[/{targetUserId}]` | POST: `{ "targetUserId": "user_456" }` | 查询、拉黑或解除拉黑 |
| `POST` | `/api/v1/bodylog/reports` | `{ "targetUserId": "user_456", "reason": "offensive_profile" }` | 使用固定原因举报用户 |
| `GET` | `/api/v1/bodylog/leaderboards/current/snapshot` | Header `X-Time-Zone` | 当前用户已冻结的参赛习惯、时区和 joined 状态；未参赛 habits 为空 |
| `POST` | `/api/v1/bodylog/leaderboards/current/join` | 当前周、时区与 1–5 个习惯快照 | 加入当前周排行榜 |
| `POST` | `/api/v1/bodylog/leaderboards/current/aggregate` | 周标识、日期与完成 habit id | 上报由服务端计分的每日聚合 |
| `DELETE` | `/api/v1/bodylog/leaderboards/current/membership` | `{ "timezone": "Asia/Shanghai" }` | 退出当前周排行榜 |
| `GET` | `/api/v1/bodylog/leaderboards/current/{public\|friends}` | Header `X-Time-Zone` | 获取公开榜或好友榜 |
| `GET` / `POST` | `/api/v1/bodylog/invitations` | POST: `{ "installId": "...", "intent"?: "general\|buddy\|group" }` | 查询邀请奖励状态或创建 14 天邀请；`intent` 缺省 `general`，决定分享链接路径 `/i/`、`/b/`、`/g/` |
| `POST` | `/api/v1/bodylog/invitations/attribute` | `{ "token": "...", "installId": "..." }` | 绑定邀请归因，禁止自己邀请和同设备归因 |
| `POST` | `/api/v1/bodylog/invitations/progress` | 当天日期与时区 | 记录邀请资格进度 |
| `GET` / `POST` | `/api/v1/bodylog/challenges` | POST: 主题、1–7 个好友和时区 | 查询或创建挑战 |
| `GET` | `/api/v1/bodylog/challenges/{challengeId}` | 无 | 获取可见挑战详情 |
| `POST` | `/api/v1/bodylog/challenges/{challengeId}/respond` | `{ "action": "accept" }` | 接受或拒绝挑战 |
| `POST` | `/api/v1/bodylog/challenges/{challengeId}/progress` | 当天日期、完成状态和时区 | 更新挑战进度 |
| `GET` | `/api/v1/bodylog/public/config` | 无（匿名） | BodyLog 专属公开配置；响应为功能开关映射（见下文），不走通用 `admin.delivery_config` 模板 |
| `POST` | `/api/v1/bodylog/buddies` | `{ "partnerUserId": "...", "sharedHabitIds": [...] }` | 发起搭子配对 |
| `GET` | `/api/v1/bodylog/buddies` | 无 | 查询我的搭子列表 |
| `GET` | `/api/v1/bodylog/buddies/{pairId}` | 无 | 搭子详情（连续天数、层级、活动） |
| `POST` | `/api/v1/bodylog/buddies/{pairId}/accept` | 无 | 接受配对邀请 |
| `POST` | `/api/v1/bodylog/buddies/{pairId}/dissolve` | 无 | 解除搭子关系 |
| `POST` | `/api/v1/bodylog/buddies/encourage` | `{ "pairId": "...", "emoji": "...", "isSameAction"?, "targetHabitId"? }` | 发送鼓励动作 |
| `POST` | `/api/v1/bodylog/buddies/checkin` | `{ "habitId": "...", "count"?: 1, "eventId"?: "local-log-id", "occurredAt"?: "ISO timestamp" }` | 记录搭子打卡同步 |
| `POST` | `/api/v1/bodylog/groups` | `{ "name": "...", "icon"?, "sharedHabitIds": [...], "completionRule"?: "all\|majority", "maxMembers"? }` | 创建打卡小组 |
| `GET` | `/api/v1/bodylog/groups` | 无 | 查询我所在的小组 |
| `GET` | `/api/v1/bodylog/groups/{groupId}` | 无 | 小组详情与成员状态；返回含 `isOwner`/`isAdmin` 权限标记，`invitationToken` 仅组长/管理员可见 |
| `POST` | `/api/v1/bodylog/groups/{groupId}/invite` | `{ "userId": "..." }` | 邀请成员加入小组 |
| `POST` | `/api/v1/bodylog/groups/{groupId}/accept` | `{ "token": "..." }` | 接受小组邀请 |
| `POST` | `/api/v1/bodylog/groups/{groupId}/leave` | 无 | 退出小组 |
| `POST` | `/api/v1/bodylog/groups/{groupId}/checkin` | `{ "habitId": "...", "count"? }` | 小组打卡 |
| `GET` | `/api/v1/bodylog/groups/{groupId}/leaderboard` | 无 | 小组排行榜（成员周统计与排名） |
| `POST` | `/api/v1/bodylog/groups/{groupId}/members/remove` | `{ "userId": "..." }` | 组长/管理员移除成员（组长可移除任意 member/admin，admin 仅可移除 member，不能移除 leader） |
| `POST` | `/api/v1/bodylog/groups/{groupId}/transfer` | `{ "userId": "..." }` | 组长转让（仅现任 leader；原组长降为 admin，新组长保持 active） |
| `POST` | `/api/v1/bodylog/seven-day-plan/enroll` | `{ "timeZone"?: "Asia/Shanghai" }` | 报名 7 天成长计划；新计划每天一条本地目标任务（需 growth 功能开关） |
| `GET` | `/api/v1/bodylog/subscription/status` | 无 | 云端有效权益 `{tier, expiresAt, autoRenew}`，无有效权益返回 free/null/false |
| `POST` | `/api/v1/bodylog/subscription/purchases` | iOS `{platform:"ios", productId, signedTransaction}`；Android `{platform:"android", productId, purchaseToken}` | 服务端验签并同步云端权益；同一商店交易不能绑定到其他 BodyLog 账号 |
| `GET` | `/api/v1/bodylog/seven-day-plan/latest` | 无 | 最近一次计划（含 completed）；支持重启后继续领奖，无计划为 null |
| `GET` | `/api/v1/bodylog/seven-day-plan/active` | 无 | 查询进行中的计划，无则返回 `null` |
| `GET` | `/api/v1/bodylog/seven-day-plan/{planId}` | 无 | 计划详情 |
| `GET` | `/api/v1/bodylog/seven-day-plan/{planId}/missions` | 无 | 计划任务列表 |
| `POST` | `/api/v1/bodylog/seven-day-plan/{planId}/daily-aggregate` | 日期、时区、达标目标数、适用目标数、定义版本和 eventId | 覆盖提交某本地日期汇总并自动重算当日任务 |
| `POST` | `/api/v1/bodylog/seven-day-plan/{planId}/missions/{missionId}/complete` | 无 | 兼容旧客户端的废弃路由；始终返回 `409 BODYLOG_GROWTH_LOCAL_EVIDENCE_REQUIRED`，不会手动完成任务 |
| `GET` | `/api/v1/bodylog/seven-day-plan/{planId}/rewards` | 无 | 计划奖励列表 |
| `POST` | `/api/v1/bodylog/seven-day-plan/{planId}/rewards/{rewardId}/claim` | 无 | 领取奖励 |
| `GET` | `/api/v1/bodylog/notification-preferences` | 无 | 查询通知偏好 |
| `PUT` | `/api/v1/bodylog/notification-preferences` | `{ "enabledCategories"?, "quietHours"?, "mergeRequests"?, "leaderboardRankPush"?, "marketingConsent"? }` | 更新通知偏好 |
| `POST` | `/api/v1/bodylog/push-devices` | `{ "deviceToken": "...", "platform": "ios\|android", "name"?: "..." }` | 注册推送设备 |
| `GET` | `/api/v1/bodylog/push-devices` | 无 | 列出推送设备 |
| `DELETE` | `/api/v1/bodylog/push-devices/{deviceId}` | 无 | 移除推送设备 |

BodyLog 新增接口约定：

- `GET /api/v1/bodylog/public/config` 匿名返回 `accountSocial`、`friends`、`competition`、`challengeCreation`、`growth` 五个布尔开关。客户端可接受 `{ code, data }` 信封；缺失/无效的开关按关闭处理。远程配置缓存超过 24 小时后不再授权远程域。
- 服务端在认证后逐域检查开关：profile/好友/邀请/搭子/小组/社交通知设备路由需 `accountSocial`；好友请求、好友、屏蔽和举报还需 `friends`；挑战与排行榜需 `competition`；仅创建挑战额外要求 `challengeCreation`；所有七日计划路由需 `growth`。开关关闭或记录缺失统一返回 `404 BODYLOG_FEATURE_DISABLED`。逐路由列表同步记录在 BodyLog OpenAPI 的 `x-bodylog-feature-gates` 扩展中。
- 关闭这些远程路由不会影响 iOS 本地习惯日志、健康提醒或 Watch 快速打卡；客户端 DEBUG 构建也遵循远程开关（仅显式 `-BodyLogGrowthFixture` 可展示本地成长 fixture）。

- 新客户端在 `/buddies/checkin` 同时传 `eventId` 与 `occurredAt`。同一账号、同一配对、同一事件重复发送不增加活动或重复入队通知；改变习惯、次数或时间后复用事件 ID 返回 409 `BODYLOG_EVENT_CONFLICT`。缺一个字段、非法 ID/时间或超过服务器时间 5 分钟的未来时间返回 400。旧版不带这两个字段仍按原有非幂等方式处理。
- `occurredAt` 使用带时区的 ISO 8601 时间；服务端按 UTC 归属活动日期。早于关系接受时间的本地记录不进入新关系；历史补报不会重新结算已结算的搭子日期。客户端只上传用户明确共享的非私密习惯。
- `/leaderboards/current/snapshot` 只返回当前认证用户的目标快照；客户端使用其中的时区、habitId 和 scheduledDates 生成每日完整聚合。聚合为覆盖更新，空数组可反映撤销；它不是多设备日志合并协议。
- `/subscription/status` 使用搭子/小组额度判断的同一份服务端权益，不接受客户端 premium 布尔值。购买成功或恢复购买后，客户端应将 StoreKit 2 JWS / Google Play purchase token 提交到 `POST /subscription/purchases`，再读取该状态接口。无效凭证返回 `400 BODYLOG_PURCHASE_INVALID`，已绑定其他账号返回 `409 BODYLOG_PURCHASE_ALREADY_CLAIMED`，商店验签配置缺失返回 `503 BODYLOG_PURCHASE_VERIFICATION_UNAVAILABLE`。
- BodyLog 推送从自己的设备表取 token，应用当前通知类别设置；`buddy_invite` 归 `friendRequest`，等级奖励归 `rewardArrived`，其他搭子动态归 `activity`。现有 quietHours 不含时区字段，按 UTC 小时判断；静默窗口内跳过本条通知。分发失败会标记 FAILED 并抛给任务队列重试。部署配置见 `docs/bodylog-client-cloud-integration.md`。


- 创建搭子返回 `{ pair, invitationUrl }`；仅被邀请者可接受，发起者不能代替对方接受。邀请接受时重新检查拉黑及双方额度。邀请 14 天后过期，不再占用额度，可重新发送；缺少发起者记录的历史邀请也需重新发送。
- 创建小组返回 `{ group, invitationUrl }`；详情返回 `{ group, members, recentActivities, weeklyRecords }`，每日记录的 `completionRate` 为 0–100 的百分数。
- 直接配对/小组链接分别为 `/b/{pairId}?token=...` 和 `/g/{groupId}?token=...`；小组接受请求从链接提取 groupId 和 token。小组共享链接有效期为创建后 7 天；定向邀请链接随通知 `data.invitation_url` 发送。`POST groups/{groupId}/invite` 返回 `{ invited: true }`。邀请归因接口生成的 `/i/{token}`、`/b/{token}`、`/g/{token}` 仍由归因接口消费。
- 小组仅活跃组长/管理员可邀请；离组组长的权限立即失效，组长转让持久化。打卡仅接受小组共同习惯和正整数 count。
- 全部 `seven-day-plan/*` 接口受 `growth` 开关控制，关闭时返回 `404 BODYLOG_FEATURE_DISABLED`。新计划按版本 1 生成 7 条 `localGoal` 日任务；每天至少达成一个明确次数/时长目标后由服务端自动完成。日汇总按账号/日期覆盖保存；同一请求重试幂等，撤销或改目标后的新汇总可重算进度。直接手动完成返回 `409 BODYLOG_GROWTH_LOCAL_EVIDENCE_REQUIRED`。奖励只能在计划完成后领取；领取奖励后锁定计划汇总，避免已发权益与回退状态冲突。
- 注册推送设备的 `name` 可省略；同一设备 token 被新账号注册后转移归属，旧账号列表不再显示该设备。
- 注销 BodyLog app 账号会清理成长计划、通知偏好、设备、订阅、搭子关系与所拥有的小组；其他小组中的个人成员和活动记录同时清理。共享 Zook 用户及其他产品数据保留。

Profile 成功响应的 `data`：

```json
{
  "userId": "user_123",
  "nickname": "薄荷同行者",
  "avatarKey": "mint_runner",
  "profileCompleted": true,
  "createdAt": "2026-07-28T00:00:00.000Z",
  "updatedAt": "2026-07-28T00:00:00.000Z"
}
```

昵称去除首尾空白后必须为 2–20 个 Unicode 字符。头像仅支持 `mint_runner`、`blue_drop`、
`orange_sun`、`purple_moon`。校验失败分别返回 `BODYLOG_NICKNAME_INVALID` 或
`BODYLOG_AVATAR_INVALID`；内容安全拦截返回 `422 BODYLOG_PROFILE_UNSAFE`。调用
`POST /api/v1/users/me/delete` 删除 BodyLog app 账号时会删除这份服务端资料，但不会删除共享
Zook 用户或其他 app 数据。

BodyLog 的完整请求、响应结构与枚举以
`api-contracts/openapi/bodylog/api.yaml` 为准。排行榜分数、邀请资格和挑战排名均由
服务端计算；客户端不得提交或覆盖最终分数。好友、邀请和挑战接口会共同执行拉黑隔离规则。

## 9. FrogSleep API

FrogSleep 是 Zook 的 app-scoped 产品，固定 app id 为：

```text
frogsleep
```

FrogSleep API 统一使用产品作用域前缀 `/api/v1/frogsleep/*`，对应 OpenAPI 合同位于 `api-contracts/openapi/frogsleep/api.yaml`，并同步生成到 `src/generated/openapi/public-contracts.generated.ts`。这些接口内部仍使用 Zook 共享账号、共享 Bearer token、app membership、通知队列和 worker。客户端不需要在 `/api/v1/frogsleep/auth/*` 公共接口里传 `appId`；服务端会自动按 `frogsleep` 处理。受保护接口必须使用 FrogSleep token，并要求当前用户仍是 active FrogSleep member；其他 app token 会返回 `403 AUTH_APP_SCOPE_MISMATCH`，已删除或封禁的 FrogSleep membership 会返回对应 app member 错误。`/v1/*` 不属于 FrogSleep 外部 API；客户端必须使用本文档和 OpenAPI 中的 canonical path。

FrogSleep 已作为 dev / online 部署槽的线上联调产品开放。`DEPLOY_SLOT=dev` 或 `DEPLOY_SLOT=online` 时会默认 seed `frogsleep` app 并分发 FrogSleep 路由；其他默认 runtime 仍保持关闭，避免影响未发布产品面。需要显式覆盖时可使用 `FROGSLEEP_ENABLED=true` / `FROGSLEEP_ENABLED=false`，测试仍可通过选项 `frogsleepEnabled` 控制。本地 iOS 联调启动 Zook 时可使用：

```bash
FROGSLEEP_ENABLED=true npm run dev
```

搭子成长能力按阶段独立灰度，默认均关闭：

```bash
FROGSLEEP_BUDDY_INBOX_ENABLED=true
FROGSLEEP_BUDDY_EXPLICIT_CONSENT_ENABLED=true
FROGSLEEP_BUDDY_GROWTH_HUB_ENABLED=true
FROGSLEEP_BUDDY_INTERACTIONS_ENABLED=true
FROGSLEEP_BUDDY_GOALS_REPORTS_ENABLED=true
FROGSLEEP_BUDDY_PUSH_ENABLED=true
FROGSLEEP_BUDDY_GROUP_ENABLED=true
```

这些开关分别控制邀请收件箱、邀请显式同意、搭子成长主页、结构化互动、共同目标/周报、Push 投递和 2-5 人群组搭子。客户端可逐项灰度；服务端关闭某项能力时不得通过旧链接绕过鉴权或显式接受规则。

FrogSleep 成功响应在迁移期采用双兼容格式：保留 Zook 标准响应包 `code + message + data + requestId`，同时把对象型 `data` 字段复制到响应根部，方便仍按 Go 后端 raw JSON 解码的 Sleep 客户端读取 `access_token`、`refresh_token`、`user_id`、`device`、`status`、`relationship_id`、`session_id`、`summary`、`recap`、`moments` 等字段。错误响应仍使用 Zook 统一错误码；常见错误包括：请求体缺字段返回 `400 REQ_INVALID_BODY`；未带 Bearer token 返回 `401 AUTH_BEARER_REQUIRED`；token 非法或过期返回 `401 AUTH_INVALID_TOKEN`；非 FrogSleep app token 访问 `/api/v1/frogsleep/*` 保护接口返回 `403 AUTH_APP_SCOPE_MISMATCH`；重复关系、重复邮箱等业务冲突返回 `409`。

对象型详情接口会同时返回根对象和嵌套对象。例如 `/api/v1/frogsleep/sleep-buddy/shared-summaries/latest` 同时包含根部 `session_id` 和 `summary.session_id`，并在 `data.summary.session_id` 下保留 Zook envelope 读法。列表接口使用根部容器字段，例如 `invites` / `pending_invites`、`sessions`、`achievements`、`candidates`、`messages`、`moments`、`sleep_reports`；客户端不应假设这些列表接口返回裸数组。业务 payload 避免使用顶层 `data` 字段，以免覆盖 Zook envelope。

### 9.1 FrogSleep Auth / Me / Device

| 方法 | Path | 说明 |
| ---- | ---- | ---- |
| `POST` | `/api/v1/frogsleep/auth/email/send-code` | 发送邮箱验证码 |
| `POST` | `/api/v1/frogsleep/auth/email/auth-code` | 发送邮箱验证码，兼容旧命名 |
| `POST` | `/api/v1/frogsleep/auth/email/change-code` | 已登录用户发送共享账号 email 变更验证码 |
| `POST` | `/api/v1/frogsleep/auth/email/login` | 邮箱验证码登录 |
| `POST` | `/api/v1/frogsleep/auth/email/complete` | 邮箱验证码登录，兼容旧命名 |
| `POST` | `/api/v1/frogsleep/auth/email/verify` | 邮箱验证码登录，兼容旧命名 |
| `POST` | `/api/v1/frogsleep/auth/email/register` | 无验证码时发送注册验证码；带验证码时邮箱 + 密码注册 |
| `POST` | `/api/v1/frogsleep/auth/password/register` | 无验证码时发送注册验证码；带验证码时邮箱 + 密码注册 |
| `POST` | `/api/v1/frogsleep/auth/password/login` | 密码登录 |
| `POST` | `/api/v1/frogsleep/auth/password/reset/request` | 发送重置密码验证码 |
| `POST` | `/api/v1/frogsleep/auth/password/reset/confirm` | 使用验证码重置密码 |
| `POST` | `/api/v1/frogsleep/auth/password/change` | 已登录用户修改密码 |
| `POST` | `/api/v1/frogsleep/auth/token/refresh` | 刷新 token |
| `POST` | `/api/v1/frogsleep/auth/logout` | 登出 |
| `GET` | `/api/v1/frogsleep/me` | 当前用户 |
| `DELETE` | `/api/v1/frogsleep/me/account` | 删除当前 FrogSleep app 账号；保留共享 Zook 用户和其他 app membership |
| `POST` | `/api/v1/frogsleep/auth/email/bind` | 使用新邮箱验证码修改当前共享账号 email |
| `POST` | `/api/v1/frogsleep/auth/email/change` | 使用新邮箱验证码修改当前共享账号 email |
| `POST` | `/api/v1/frogsleep/devices` | 注册 / 更新设备 push token |
| `DELETE` | `/api/v1/frogsleep/devices/{deviceId}` | 删除当前用户设备 |

密码登录请求示例：

```json
{
  "identifier": "alice@example.com",
  "password": "Password1234"
}
```

兼容 alias：

1. 密码登录账号字段支持 `identifier`、`account`、`email`。
2. 邮箱验证码字段支持 `code`、`email_code`、`emailCode`。
3. 邮箱验证 / 密码重置确认支持 `verification_id`、`verificationId` 作为兼容字段别名。
4. 密码重置确认的新密码字段支持 `new_password`、`newPassword`、`password`。

`/api/v1/frogsleep/auth/email/register` 和 `/api/v1/frogsleep/auth/password/register` 如果未传验证码，会发送注册验证码并返回 `accepted`、`verification_id`、`expires_at` 等字段；如果同时传 `email`、`password` 和验证码字段，会完成注册并签发 FrogSleep session。`/api/v1/frogsleep/auth/password/reset/confirm` 成功后同样返回兼容 token 响应，客户端应保存新的 `access_token` / `refresh_token` 会话。`/api/v1/frogsleep/auth/password/change` 修改的是共享 Zook 账号密码，同一账号在 ai_novel 或其他 app 的密码登录也会使用新密码。

`/api/v1/frogsleep/auth/email/bind` 和 `/api/v1/frogsleep/auth/email/change` 会修改共享 Zook 用户的 email；请求前必须在已登录状态下先对目标新邮箱调用 `/api/v1/frogsleep/auth/email/change-code`，然后提交 `{ "email": "new@example.com", "code": "123456" }`，验证码字段同样支持 `code`、`email_code`、`emailCode`。登录验证码 `/api/v1/frogsleep/auth/email/send-code` / `/api/v1/frogsleep/auth/email/auth-code` 不能用于修改共享账号 email；未验证的新邮箱不会写入共享账号。`DELETE /api/v1/frogsleep/me/account` 不需要请求体，会删除当前 FrogSleep app 账号：将当前用户的 FrogSleep membership 标记为 deleted，撤销 FrogSleep app session，并清理 FrogSleep app-scoped 设备和业务数据；它不会删除共享 Zook 用户，也不会删除同一用户在 ai_novel 或其他 app 的 membership 与业务数据。

兼容 token 响应示例。客户端既可以读根部字段，也可以读 `data`：

```json
{
  "code": "SUCCESS",
  "message": "OK",
  "requestId": "req_xxx",
  "access_token": "...",
  "access_token_expires_at": "2026-06-24T10:00:00.000Z",
  "expires_in": 900,
  "refresh_token": "...",
  "refresh_token_expires_at": "2026-08-23T10:00:00.000Z",
  "user_id": "user_alice",
  "app_id": "frogsleep",
  "user": {
    "id": "user_alice",
    "name": "alice",
    "email": "alice@example.com",
    "phone": null,
    "avatarUrl": null,
    "hasPassword": true
  },
  "data": {
    "access_token": "...",
    "access_token_expires_at": "2026-06-24T10:00:00.000Z",
    "expires_in": 900,
    "refresh_token": "...",
    "refresh_token_expires_at": "2026-08-23T10:00:00.000Z",
    "user_id": "user_alice",
    "app_id": "frogsleep",
    "user": {
      "id": "user_alice",
      "name": "alice",
      "email": "alice@example.com",
      "phone": null,
      "avatarUrl": null,
      "hasPassword": true
    }
  }
}
```

`GET /api/v1/frogsleep/me` 会返回根部和 `data` 下的 `app_id`、`user_id`、`verified_email`、`display_name`、`email_verified`、`user`。`display_name` 是响应兼容字段；专注搭子匹配资料里的 `display_name` 存在 FrogSleep app-scoped profile 中，不会写入共享用户资料。`POST /api/v1/frogsleep/auth/logout` 返回 `{ "status": "ok", "revoked": n }` 兼容字段。`DELETE /api/v1/frogsleep/me/account` 返回 `{ "status": "ok", "deleted": true, "revoked": n, "revokedSessions": n }`，删除当前 FrogSleep app 账号并清理 FrogSleep app-scoped runtime data，但保留共享用户和其他 app 数据。设备注册返回根部和 `data.device`；设备删除返回根部 `status: "deleted"`、`deleted`、`device`。

设备注册请求示例：

```json
{
  "platform": "ios",
  "push_token": "apns-or-fcm-token",
  "app_version": "1.0.0",
  "timezone": "Asia/Shanghai"
}
```

### 9.2 FrogSleep 睡眠搭子

| 方法 | Path | 说明 |
| ---- | ---- | ---- |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites` | 创建睡眠搭子邀请 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/invites/preview` | 按 `token` 或 `code` 预览邀请，不接受邀请 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/invites/pending` | 待处理邀请 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites/accept-code` | 用 code 接受邀请 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites/accept-token` | 用 token 接受邀请 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites/{inviteId}/accept` | 用 invite id 接受邀请 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites/{inviteId}/decline` | 拒绝邀请 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites/{inviteId}/cancel` | 取消邀请 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/relationships/current` | 当前睡眠搭子关系 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/pause` | 暂停关系 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/resume` | 恢复关系 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/revoke` | 解除关系 |
| `PATCH` | `/api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/preferences` | 更新当前用户守护偏好 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/guardianship/status` | 共同守护状态快照 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/shared-sessions` | 创建共同守护 session |
| `GET` | `/api/v1/frogsleep/sleep-buddy/shared-sessions/active` | 当前活跃共同守护 session |
| `POST` | `/api/v1/frogsleep/sleep-buddy/shared-sessions/{sessionId}/accept` | 接受共同守护 session |
| `POST` | `/api/v1/frogsleep/sleep-buddy/shared-sessions/{sessionId}/events` | 上报共同守护事件 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/shared-sessions/{sessionId}/pause-tonight` | 今晚暂停 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/shared-summaries/latest` | 最新个人总结 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/shared-recaps/latest` | 最新共同 recap |

邀请请求示例：

```json
{
  "invitee": "bob@example.com",
  "role": "guardian",
  "custom_label": "今晚互相监督"
}
```

邀请响应包含 canonical 字段和 rollout alias。客户端应优先读取 `invite_id`、`invite_code`、`invite_token`、`invite_link`、`invitee_email_snapshot`、`status`、`expires_at`；迁移期仍保留 `id`、`code`、`token`、`share_link` 等旧字段。用 code、token 或 invite id 接受睡眠搭子邀请时，Zook 会校验当前 FrogSleep Bearer token 对应用户的已验证邮箱与 `invitee_email_snapshot` 一致；不一致返回 `403 AUTH_APP_SCOPE_MISMATCH` 且不会创建关系。取消邀请仅邀请发起人可调用；拒绝邀请仅指定 invitee 或邮箱快照匹配的登录用户可调用。无指定目标的公开/纸条邀请不能被任意登录用户 decline，应由发起人 cancel。

`GET /api/v1/frogsleep/sleep-buddy/invites/preview?token=...` 或 `?code=...` 需要 FrogSleep Bearer 鉴权，只用于登录后恢复邀请上下文，不会创建关系、不会消耗邀请。响应包含 `invite.domain = "sleep"`、`invite_id`、`raw_invite_id`、`status`、`inviter_user_id`、`invitee_user_id`、`viewer_can_accept`、`accept_method`、`expires_at`、`share_title`、`share_subtitle`。接受成功后，关系响应会带回 `source_invite_id`、`accept_source`、`accepted_at`；邀请内部会记录 `accepted_by_user_id`，便于统计邀请转化。

邀请决定更新使用严格递增的持久化逻辑时间，已读时间追平最新决定；同毫秒操作或设备时钟回退不会吞掉新的未读状态，相同状态和版本的幂等重放保持已读。

同一对用户已有 active/paused 的睡眠或专注关系时，重复组合邀请的对应领域只读显示已连接，复用原关系 ID；此规则同时覆盖旧聚合 `/accept` 与新逐域接受产生的关系。不会新建关系、占用新 slot 或扩大任一方授权；canonical 撤销记录仍覆盖旧关系事实。

睡眠搭子关系状态机为 `active -> paused -> active`，`active|paused -> revoked`；`revoked` 是终态，不能恢复、暂停或创建新的共同守护 session。`POST /api/v1/frogsleep/sleep-buddy/shared-sessions` 可传 `joint_activity_id`（兼容别名 `jointActivityId`），将已接受并开始的 `tonight_together` 活动固定到同一个共享会话；双方跨午夜、跨时区加入、并发重试以及活动完成后的恢复均返回原会话，不再按各自 `date_anchor` 新建。活动必须属于该关系及当前参与者；错误关系/活动返回 `403`，未接受、未开始或已过期且尚无绑定会话返回 `409`。共同活动仅使用绑定会话的真实完成事实。未传活动 ID 时保留 `relationship_id + date_anchor` 的 pending/active 会话复用规则；日期键接受有效日历日期及旧 ISO 时间戳并归一为其书写日期部分（不转换为 UTC 日期），非法日期返回 `400`。

`PATCH /api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/preferences` 成功响应包含 `preferences` 和当前 `relationship`，用于 iOS 在保存守护偏好后直接刷新关系状态。请求只接受 `guard_level`、`visibility_scope`、`mute_for_tonight`、`allow_morning_summary_push`、`allow_recovery_nudges`；未知字段或类型不匹配返回 `400 REQ_INVALID_BODY`。共同守护 session 响应包含 Zook canonical 字段 `session_id`、`relationship_id`、`status`、`participant_states`、`starts_at`、`ends_at`，并额外保留 iOS 兼容字段 `shared_session_id`、`initiator_user_id`、`invite_status`、`date_anchor`、`initiator_state`、`partner_state`、`started_at`、`ended_at`；其中 `initiator_state` / `partner_state` 会把后端内部 `pending` 映射为 iOS 已有枚举 `invited`。

共同守护事件请求示例：

```json
{
  "event_type": "morning_completed",
  "occurred_at": "2026-06-24T07:30:00.000Z",
  "metadata": {
    "score": 88
  }
}
```

共同守护事件 `event_type` 支持 `sleep_started`、`ritual_completed`、`interrupted`、`returned`、`paused_tonight`、`morning_completed`。未知事件、非法 `occurred_at` 或不可见 session 返回 `400/403`，不会写入事件。`morning_completed` 与 `paused_tonight` 会生成基于共同守护事件的 summary/recap。summary 保留 `completed`、`date_anchor`、`started_at`、`ended_at`、`interrupted_count`、`returned_count`、`paused_tonight`、`telemetry_level = "shared_session_events"`，并补充 iOS 可见字段 `artifact_version`、`visible_state`、`started_on_time`、`had_recovery`、`returned_after_recovery`、`completed_morning`、`headline`。recap 保留 `participant_states`、`event_types` 等字段，并补充 `artifact_version`、`combined_result_type`、`my_result_state`、`partner_result_state`、`headline`、`supporting_line`、`recommended_next_step`。这些字段来自共同守护 session 和事件，不是睡眠阶段或医疗级睡眠评分。

### 9.3 FrogSleep 专注搭子

| 方法 | Path | 说明 |
| ---- | ---- | ---- |
| `POST` | `/api/v1/frogsleep/focus-buddy/sessions` | 上报专注 session |
| `GET` | `/api/v1/frogsleep/focus-buddy/sessions` | 查询专注 session |
| `GET` | `/api/v1/frogsleep/focus-buddy/stats/week` | 最近 7 天专注统计 |
| `GET` | `/api/v1/frogsleep/focus-buddy/achievements` | 专注成就 |
| `POST` | `/api/v1/frogsleep/focus-buddy/achievements/notify` | 标记成就通知 |
| `POST` | `/api/v1/frogsleep/focus-buddy/match-profile` | 保存匹配资料 |
| `GET` | `/api/v1/frogsleep/focus-buddy/match-profile/me` | 当前匹配资料 |
| `DELETE` | `/api/v1/frogsleep/focus-buddy/match-profile` | 删除匹配资料 |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/search` | 搜索匹配候选人 |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/invite` | 邀请候选人 |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/dismiss` | 不再看见该匹配候选人 |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/report` | 举报该匹配候选人 |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites` | 直接邀请专注搭子 |
| `GET` | `/api/v1/frogsleep/focus-buddy/invites/preview` | 按 `token` 或 `code` 预览邀请，不接受邀请 |
| `GET` | `/api/v1/frogsleep/focus-buddy/invites/pending` | 查询当前用户发出和收到的待处理专注搭子邀请 |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites/{inviteId}/decline` | 被邀请人拒绝专注搭子邀请 |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites/{inviteId}/cancel` | 邀请人取消专注搭子邀请 |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites/accept-code` | 用 code 接受专注搭子邀请 |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites/accept-token` | 用 token 接受专注搭子邀请 |
| `GET` | `/api/v1/frogsleep/buddy/invitations?direction=incoming\|outgoing` | 统一查询睡眠与专注搭子收件箱/发件箱 |
| `POST` | `/api/v1/frogsleep/buddy/invitations` | 创建睡眠、专注或两者组合邀请；`domains` 为 `sleep`/`focus` 数组 |
| `POST` | `/api/v1/frogsleep/buddy/invitation-receipts` | 记录邮箱绑定的不透明邀请回执，不创建或投递正式邀请 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/{inviteId}` | 按 ID 预览统一搭子邀请，不消费邀请 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/preview` | 按 `invitation_id`、`token`、`code` 或 `notification_id` 预览邀请，不消费邀请 |
| `GET` | `/api/v1/frogsleep/buddy/safety-baseline` | 获取版本化安全基线；要求 FrogSleep Bearer 鉴权，独立于普通搭子增长能力开关 |
| `GET` | `/api/v1/frogsleep/buddy/capabilities` | 获取版本化普通搭子命令能力；要求 FrogSleep Bearer 鉴权，不包含邀请或关系数据 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/accept` | 按 `expected_version` 显式接受邀请，要求 `idempotency_key` |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{domain}/accept` | 被邀请人按 `sleep` 或 `focus` 单独接受组合邀请中的一个领域 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{domain}/decline` | 被邀请人独立拒绝一个领域；安全命令，不受普通能力开关影响 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{domain}/cancel` | 邀请人独立取消一个领域；安全命令，不受普通能力开关影响 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/decline` | 按版本拒绝邀请，重复 idempotency key 返回同一结果 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/cancel` | 邀请人按版本取消邀请 |
| `GET` | `/api/v1/frogsleep/buddy/relationships/{relationshipId}/grants` | 关系参与者查询双方按方向、领域和类别拆分的分享授权 |
| `PATCH` | `/api/v1/frogsleep/buddy/relationships/{relationshipId}/grants/{grantId}` | 授权人用 `expected_version` 暂停或恢复自己的单项授权 |
| `GET` | `/api/v1/frogsleep/buddy/groups` | 查询当前用户参与或拥有的群组搭子 |
| `POST` | `/api/v1/frogsleep/buddy/groups` | 创建睡眠或专注群组搭子，创建者为 owner |
| `GET` | `/api/v1/frogsleep/buddy/groups/{groupId}` | 查询群组详情、成员和邀请 |
| `PATCH` | `/api/v1/frogsleep/buddy/groups/{groupId}` | owner 更新群组名称、描述和分享基线 |
| `GET` | `/api/v1/frogsleep/buddy/groups/{groupId}/hub` | 查询群组主页、成员 presence、近期活动和当前用户可执行动作 |
| `GET` / `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/invitations` | 查询或创建群组邀请 |
| `POST` | `/api/v1/frogsleep/buddy/groups/invitations/{invitationId}/{action}` | 群组邀请 `accept`、`decline` 或 `cancel` |
| `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/members/{userId}` | owner/moderator 移除非 owner 成员 |
| `PATCH` | `/api/v1/frogsleep/buddy/groups/{groupId}/members/{userId}/role` | owner 调整非 owner 成员角色 |
| `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/{action}` | 群组 `leave`、`pause`、`resume` 或 `dissolve` |
| `GET` | `/api/v1/frogsleep/buddy/groups/{groupId}/grants` | 查询群组成员共享基线授权视图 |

受保护的搭子数据按方向授权分类校验：`presence` 用于在线/专注状态，`daily_summary` 用于睡眠总结与联合回顾，`weekly_trend` 用于专注对比，`shared_activity` 用于共享时刻、结构化消息和共同睡眠活动。关系暂停、撤销、拉黑或对应方向授权撤销后，新读取和新互动立即拒绝。在方向授权上线前已接受的旧关系会幂等回填双向默认授权，以保持原有共享行为；新关系只使用接受预览中明示的分类。

`GET /api/v1/frogsleep/buddy/safety-baseline` 返回标准 Zook envelope，并提供 `schema_version: "1"`、`minimum_client_version: "1.0.0"`、ISO-8601 `server_time` 以及始终为 `true` 的 `safety_commands.decline`、`cancel`、`pause`、`revoke`、`block`。响应头固定为 `Cache-Control: private, max-age=300`。该接口不返回邀请、关系、授权或能力开关，且不受普通搭子增长能力开关影响；未携带 FrogSleep Bearer token 时返回现有 `401 AUTH_BEARER_REQUIRED` 错误 envelope。

`GET /api/v1/frogsleep/buddy/capabilities` 返回标准 Zook envelope，并提供 `schema_version: "1"`、`buddy_api_version: "1"`、`minimum_client_version: "1.0.0"`、最多五分钟后过期的 ISO-8601 `expires_at`，以及 `commands.create`、`accept`、`activity`、`share`、`focus_matching`、`group_buddies` 等显式布尔值。`create` 与 `accept` 仅在普通邀请收件箱和显式邀请同意能力均启用时为 `true`；`activity` 与 `share` 仅在结构化互动能力启用时为 `true`；`group_buddies` 仅在 `FROGSLEEP_BUDDY_GROUP_ENABLED=true` 时为 `true`。响应头固定为 `Cache-Control: private, max-age=300`，未携带 FrogSleep Bearer token 时返回现有 `401 AUTH_BEARER_REQUIRED` 错误 envelope。此普通能力文档不返回安全命令、邀请、关系、授权、账户或功能开关元数据；它可以全部为 `false`，而独立的 safety baseline 仍保持可用。

群组搭子接口要求 FrogSleep Bearer 鉴权并受 `group_buddies` 能力开关控制，关闭时返回未命中路由。群组 `domain` 只允许 `sleep` 或 `focus`，`group_name` 为 1-40 字符，`group_description` 最长 160 字符，`sharing_baseline` 只允许 `presence`、`daily_summary`、`weekly_trend`、`shared_activity`。每组最多 5 名 active 成员；每个 owner 最多 5 个未解散群组。群组状态为 `forming`、`active`、`paused`、`dissolved`；首个成员创建后为 `forming`，第二名成员接受邀请后进入 `active`。owner 可更新、暂停、恢复、解散和改角色；owner/moderator 可邀请或移除普通成员；owner 不能直接离开最后一个 owner 身份。常见业务错误包括 `400 BUDDY_GROUP_LIMIT`、`400 BUDDY_GROUP_FULL`、`400 BUDDY_GROUP_INVITATION_NOT_FOUND`、`400 BUDDY_GROUP_INVITATION_EXPIRED`、`403 BUDDY_GROUP_FORBIDDEN`、`403 BUDDY_GROUP_NOT_MEMBER`、`403 BUDDY_GROUP_PAUSED` 和 `409 BUDDY_GROUP_CONFLICT`。

`POST /api/v1/frogsleep/buddy/invitation-receipts` 要求 FrogSleep Bearer 鉴权和普通 `create` 能力。请求体只接受邮箱语法合法的 `email` 与非空、不重复的 `domains`（`sleep`、`focus`）；邮箱会先 `trim().toLowerCase()`，服务端仅保存其 SHA-256 小写十六进制哈希。响应为标准 envelope，`data` 只含不透明 `receipt_id`、固定 `status: "recorded"` 和七天后过期的 ISO-8601 `expires_at`。同一邀请人、规范化邮箱和领域集合重复提交会返回原回执。已注册且合格的账户会在内部绑定不可变用户 ID；未注册、本人或不合格目标会记录同形 decoy 回执。该命令不泄露账户、投递或领域信息，当前只记录邀请回执，不代表已经投递、接受、创建邀请、关系、通知、定位器或分享链接。

统一邀请的列表与预览 `status` 按 `domain_results` 的有效状态聚合：只要仍有待处理领域即为 `pending`，全部接受后为 `accepted`，客户端不应继续对已处理领域展示接受按钮。同一对用户在某领域已有 active/paused 关系时，新邀请该领域返回只读 `accepted`、既有 `relationship_id` 和空 `viewer_actions`；不重复创建子邀请或关系，不重置既有授权，其它领域仍可独立操作。过期旧关系的原 decision 不会借用新关系恢复。

邀请列表 `unread` 由当前查看者的持久化阅读时间与邀请/逐域决定更新时间比较生成。按 ID、code 或 token 成功预览后会标记当前查看者已读；随后产生的新决定会重新变为未读。发起者创建邀请时视为已读，另一方初次查看前为未读。预览只更新阅读状态，不接受、拒绝或取消邀请。

`POST /api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{domain}/accept` 要求 FrogSleep Bearer 鉴权和普通 `accept` 能力，`domain` 仅支持 `sleep`、`focus`。请求体必须包含 JSON number 类型的正整数 `expected_version` 和非空 `idempotency_key`；字符串或布尔型版本不会被转换。调用者必须是邀请绑定的收件用户，或当前邮箱与未认领邀请目标匹配的用户，且该领域必须属于邀请；错误账户或不存在的邀请统一返回 `404 REQ_ROUTE_NOT_FOUND`。成功只接受指定领域，在一个事务中创建该领域关系、占用双方领域 slot、递增该领域 decision 版本，并向邀请人写入一条去重 outbox 事件；同步该领域兼容子邀请的终态，保留另一领域及既有关系，不隐式开启任何分享授权。单域关系建立时在同一事务内初始化双方各四类、共八条 `revoked` grant；不会沿用旧关系的自动补授逻辑。随后可通过该 `relationship_id` 查询 grants，各用户仅可 PATCH 自己作为 grantor 的记录；授权失败只重试 grant 更新，不重新接受另一个域。Bundle 预览的 `domain_results` 按实际领域 decision 返回 `status`、`decision_version` 和匹配该次接受的 `relationship_id`，不能使用 Bundle 总版本代替领域 decision 版本。旧领域关系已不可用时返回空关系 ID 和 `BUDDY_RELATIONSHIP_UNAVAILABLE`，不会从新 slot 恢复旧关系。

`POST /api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{domain}/decline` 与 `/cancel` 是始终可用的安全命令：均要求 FrogSleep Bearer 鉴权，但不受普通搭子能力、邀请收件箱、显式同意或双向 block 影响。`domain` 仅支持 `sleep`、`focus`，请求体使用与单领域 accept 相同的正整数 JSON `expected_version` 和非空 `idempotency_key`。`decline` 仅允许绑定收件用户或当前邮箱匹配的未认领邀请收件用户，`cancel` 仅允许邀请人；错误账户或不存在的邀请统一返回 `404 REQ_ROUTE_NOT_FOUND`。成功时只更新指定领域 decision（分别为 `declined` 或 `cancelled`）并向对方写入一条去重 outbox 事件，同步对应兼容子邀请的终态，保留其它领域、slot、关系和授权。相同行为和 idempotency key 可在组合邀请过期或终态后无写入重放；不同 key 或冲突版本返回现有 `409` 冲突响应。安全命令的成功响应 `data` **只**包含 `invitation_id`、`domain`、`decision_status`、`decision_version`。

`accept` 成功响应的 `data` 仅包含 `invitation_id`、`domain`、`decision_status`、`decision_version`、`relationship_id`、`relationship_status`。相同 idempotency key 重放返回已有权威结果，即使旧 bundle 随后过期或进入旧终态也不增加版本或 outbox；重放仍校验不可变被邀请人和领域归属。不同 key 的终态重放或 `expected_version` 过期返回 `409 REQ_INVALID_BODY`。任一参与者的领域 slot 已占用时返回 `409 BUDDY_DOMAIN_SLOT_OCCUPIED`，且 decision、slot、关系和 outbox 均不产生部分写入。
已生成的共享总结或联合回顾在授权移除后只返回 `redacted=true` 的稳定占位对象。运营元数据与 Push 路由仅允许不透明资源 ID 和路由枚举；邀请 token/code、私密总结、备注、自定义文本和原始记录会被丢弃，不进入日志、分析、Push 或错误轨迹。
邀请创建、code/token 预览、终态响应和重复未授权访问均按用户与操作域限流。超限返回 `429 AUTH_RATE_LIMITED`，`details.retry_after_seconds` 指示可重试时间；不同用户和操作域互不影响。
通知 worker 在投递前重新校验目标。邀请已过期、目标已删除/撤销或双方已拉黑时，outbox 直接转为 `dead_letter`，`last_error_code` 分别为 `TARGET_EXPIRED`、`TARGET_REVOKED` 或 `TARGET_BLOCKED`，不生成站内通知也不发 Push。短暂投递失败最多重试 5 次，之后以 `DELIVERY_FAILED` 进入 dead-letter 供运维查询。

统一邀请创建和终态响应会各写入一条去重 notification outbox 事件。旧组合邀请终态响应仍产生 bundle 级事件；新的单领域接受命令按领域各产生一条事件。安全路由只包含邀请 ID、领域和目标类型，不包含 token、code 或数据摘要。

| `GET` | `/api/v1/frogsleep/buddy/notifications` | 游标分页查询当前用户的搭子站内通知 |
| `GET` / `PATCH` | `/api/v1/frogsleep/buddy/notifications/preferences` | 查询/更新分类开关、安静时段、时区偏移、同类冷却和每日 Push 预算 |
| `GET` | `/api/v1/frogsleep/buddy/hub` | 查询按当前查看者授权过滤的搭子成长快照 |
| `GET` | `/api/v1/frogsleep/buddy/activity` | 游标分页查询结构化分享、受限互动和共同活动 |
| `POST` | `/api/v1/frogsleep/buddy/shares` | 创建带过期时间的最小结构化进度快照 |
| `POST` | `/api/v1/frogsleep/buddy/interactions` | 发送鼓励、赞美、支持、下次一起或今晚一起等受限回应 |
| `POST` | `/api/v1/frogsleep/buddy/joint-activities` | 发起联合专注或今晚一起睡的共同活动 |
| `POST` | `/api/v1/frogsleep/buddy/joint-activities/{activityId}/{action}` | 接受、拒绝、取消或完成共同活动 |
| `GET` | `/api/v1/frogsleep/buddy/goals` | 查询当前用户可见的共同目标、双方同意与已验证进度；可按 `relationship_id` 过滤 |
| `POST` | `/api/v1/frogsleep/buddy/goals` | 提议共同目标，要求 `relationship_id`、支持的 `type`、`target`、IANA `timezone` 和 `idempotency_key` |
| `POST` | `/api/v1/frogsleep/buddy/goals/{goalId}/{action}` | 使用 `expected_version` 和 `idempotency_key` 接受、调整、暂停或完成目标 |
| `GET` | `/api/v1/frogsleep/buddy/milestones` | 查询当前关系可见的去重里程碑；可按 `relationship_id` 过滤 |
| `GET` | `/api/v1/frogsleep/buddy/weekly-reports` | 查询按当前查看者和方向授权生成的共同周报版本 |
| `GET` | `/api/v1/frogsleep/buddy/weekly-reports/{reportId}` | 读取单份周报，读时再次校验关系与当前 `weekly_trend` 授权 |
| `GET` | `/api/v1/frogsleep/buddy/groups` | 查询当前用户参与或拥有的群组搭子 |
| `POST` | `/api/v1/frogsleep/buddy/groups` | 创建睡眠或专注群组搭子，创建者为 owner |
| `GET` / `PATCH` | `/api/v1/frogsleep/buddy/groups/{groupId}` | 查询或更新群组详情 |
| `GET` | `/api/v1/frogsleep/buddy/groups/{groupId}/hub` | 查询群组主页 |
| `GET` / `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/invitations` | 查询或创建群组邀请 |
| `POST` | `/api/v1/frogsleep/buddy/groups/invitations/{invitationId}/{action}` | 群组邀请 `accept`、`decline` 或 `cancel` |
| `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/members/{userId}` | 移除群组成员 |
| `PATCH` | `/api/v1/frogsleep/buddy/groups/{groupId}/members/{userId}/role` | 调整成员角色 |
| `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/{action}` | 群组 `leave`、`pause`、`resume` 或 `dissolve` |
| `GET` | `/api/v1/frogsleep/buddy/groups/{groupId}/grants` | 查询群组共享基线授权 |
| `GET` | `/api/v1/frogsleep/buddy/notifications/unread-count` | 查询搭子通知未读数 |
| `POST` | `/api/v1/frogsleep/buddy/notifications/{notificationId}/read` | 标记当前用户的一条通知已读 |
| `POST` | `/api/v1/frogsleep/buddy/notifications/mark-all-read` | 标记当前用户全部搭子通知已读 |
| `GET` | `/api/v1/frogsleep/buddy/notifications/{notificationId}/route` | 鉴权后解析仍有效的安全目标路由 |

notification worker 每分钟幂等物化 outbox：站内通知按 `outbox_id` 去重，并分别记录 `in_app` 与 `apns` delivery attempt。APNs payload 只携带 opaque `notification_id` 和安全路由元数据，受保护内容必须登录后从通知 feed 获取。

共同目标首批模板为 `focus_days`、`focus_minutes`、`sleep_schedule_days`、`daily_encouragement`。服务端根据提议者 IANA timezone 计算周一至下周一 UTC 窗口；提议者默认同意，对方必须显式接受才进入 `active`。任意一方调整目标后重新进入双边确认；暂停和完成使用中性状态。进度只由服务端可验证的专注 session、睡眠摘要、结构化互动或共同活动来源事件累计，同一 source event 幂等去重。
周报 worker 按每个查看者最新设备时区生成上一个已结束周窗口，只保存验证进度数、互动数、共同活动数和中性下一步。对方数据需要对方→查看者的 `weekly_trend` 授权；授权撤销后旧报告读取立即返回 `redacted` 并移除 partner 字段。晚到事件只在过滤后内容变化时生成新 version。里程碑覆盖首次有意义互动、首次共同行动和已结束周内两次有意义成长行为，按规则与窗口去重。
| `GET` | `/api/v1/frogsleep/focus-buddy/relationships/current` | 当前专注搭子关系 |
| `POST` | `/api/v1/frogsleep/focus-buddy/relationships/{relationshipId}/{action}` | 关系动作，仅支持 `accept`、`decline`、`revoke` |
| `POST` | `/api/v1/frogsleep/focus-buddy/messages` | 发送搭子消息 |
| `GET` | `/api/v1/frogsleep/focus-buddy/messages` | 查询搭子消息 |
| `GET` | `/api/v1/frogsleep/focus-buddy/presence` | 查询搭子 presence |
| `GET` | `/api/v1/frogsleep/focus-buddy/comparison` | 查询搭子对比 |
| `GET` | `/api/v1/frogsleep/focus-buddy/shared` | 查询共同专注时刻 |

匹配资料请求示例：

```json
{
  "display_name": "Alice",
  "study_types": ["deep_work"],
  "scene_tags": ["morning", "reading"],
  "active_period": "morning"
}
```

专注 session 请求示例：

```json
{
  "started_at": "2026-06-24T10:00:00.000Z",
  "ended_at": "2026-06-24T10:30:00.000Z",
  "room": "reading",
  "goal": "30m"
}
```

私人专注上报支持可选 `session_id`（兼容 `sessionId`）：1–128字符、至少包含一个非空白字符、大小写敏感，不自动trim或按UUID改写；两者都传时必须相同。幂等键为认证推导的 `(app_id, owner_user_id, client_session_id)`，请求体伪造owner/app不改变归属。相同内容重试返回相同的 `session_id`（服务端实体ID）、`id`（客户端ID）及创建时间，并保留首次省略时间字段时的服务端默认值；并发重复上报只产生一条有效记录。同键内容修正更新原记录，保留服务端ID/创建时间，周/日统计按最新内容计一次；按数据库最后接受的写入为准，尚无客户端revision排序。首次里程碑/共享检测仅在插入时触发，不因重试或私人修正重复创建。省略两个ID继续旧客户端每次新增行为；显式null、非字符串、全空白、超长或两个别名冲突返回 `400 REQ_INVALID_BODY`。

迁移 `021_frogsleep_focus_session_idempotency.sql` 对既有同app/user/client ID重复行保留最早实体ID和created_at、采用最新updated_at内容，其余软删除，并重接历史共享时刻的session引用；无有效客户端ID的旧记录保持原状。唯一索引与整理同事务安装，需要先在dev验证迁移与候选版本；没有自动发布授权。请求分析事件仍记录上报请求次数，唯一session数量以历史/统计接口为准。

专注 session 上报会校验 `started_at`、`ended_at` 为 ISO 时间，且 `ended_at >= started_at`；`planned_minutes`、`actual_minutes`、`interrupt_count` 必须是有限非负数，超出范围返回 `400 REQ_INVALID_BODY`。`status` 支持完成态 `completed`、`abandoned`、`interrupted`、`cancelled`，以及 presence 推导使用的进行态 `active`、`in_progress`、`focusing`。`GET /api/v1/frogsleep/focus-buddy/sessions`、`GET /api/v1/frogsleep/focus-buddy/achievements`、`GET /api/v1/frogsleep/focus-buddy/messages`、`GET /api/v1/frogsleep/focus-buddy/shared` 支持 `limit`、`cursor`，响应保留原列表容器字段并额外返回 `pagination = { limit, next_cursor, has_more }`。`limit` 默认 50，最大 100。

专注匹配搜索只返回已开启 `matching_consent`、仍有公开资料、与当前用户匹配条件兼容、且未与当前用户存在 pending / accepted 专注关系的候选人。候选响应除 `score`、`matched_scenes`、`matched_study_types`、`explanation` 外，还会带 `recommendation_type = "controlled_focus_partner"`、`privacy_note_key = "buddy_match.privacy.summary_only"`、`why_recommended`、`invite_prompt_key = "buddy_match.invite.controlled_prompt"`，用于客户端展示受控推荐理由和隐私边界。如果当前用户已有未过期的 outgoing pending 专注邀请，`/api/v1/frogsleep/focus-buddy/matches/search` 会直接返回空候选，并在 `empty_state` 中给出 `reason = "pending_invites"`、`title_key`、`subtitle_key`、`pending_relationship_id`、`pending_user_id`，客户端应引导用户回到待处理邀请状态；如果关联邀请已过期，搜索会先刷新过期状态，不继续卡住匹配。`dismiss` 与 `report` 都是当前用户维度的匹配反馈：请求体可传 `reason`、`note`，成功后该候选人会从当前用户后续匹配搜索中排除；不能对自己执行 dismiss / report。搜索内部会批量读取当前用户的 dismiss/report 反馈，避免按候选逐个查询。

专注搭子邀请响应同时包含 `share_link` / `expires_at` 与 iOS 读取的 `invite_link` / `invite_expires_at`。`GET /api/v1/frogsleep/focus-buddy/invites/preview?token=...` 或 `?code=...` 需要 FrogSleep Bearer 鉴权，只用于登录后恢复邀请上下文，不会创建关系、不会消耗邀请。响应包含 `invite.domain = "focus"`、`invite_id`、`raw_invite_id`、`status`、`inviter_user_id`、`invitee_user_id`、`viewer_can_accept`、`accept_method`、`expires_at`、`share_title`、`share_subtitle`。接受成功后，关系响应会带回 `source_invite_id`、`accept_source`、`accepted_at`；邀请内部会记录 `accepted_by_user_id`，便于统计邀请转化。

专注关系 `revoked` 是终态，不能再次 accept/decline/revoke，也不能用于消息、presence、共同专注时刻等搭子互动。搭子消息请求必须包含 `receiver_user_id` 以及 `template_key` 或 `custom_text`，`custom_text` 最大 280 字符；响应保留 snake_case 字段 `sender_user_id`、`receiver_user_id`、`template_key`、`custom_text`、`sent_at`，并提供 `senderUserId`、`receiverUserId`、`templateKey`、`customText`、`context`、`sentAt`、`readAt` camelCase alias。查询消息支持 `receiver_user_id` / `receiverUserId` 和 `since`，后端会先按指定搭子与时间过滤，再分页；非法 `since` 返回 `400 REQ_INVALID_BODY`。presence 需要 `buddy_user_id` / `buddyUserId`，仅接受已建立的专注搭子关系，状态由最近 session、消息和共同专注时刻推导，可能返回 `focusing`、`recently_active`、`idle`、`stale`，并保留 `buddy_user_id`、`status`、`updated_at`，可选返回 `active_session_id`、`goal_tag`、`started_at`、`ends_at`。comparison 支持 `week_start=YYYY-MM-DD` 或 ISO 时间，缺省使用服务端当前 UTC 周；shared moments 支持 `room_id` / `roomId`、`from`、`to`，非法时间或 `from > to` 返回 `400 REQ_INVALID_BODY`。`GET /api/v1/frogsleep/focus-buddy/achievements` 返回的每个成就包含 `id`、`milestone_id`、`type`、`title`、`description`、`earned_at`、`notified`、`unlocked`、`metadata`。

### 9.4 FrogSleep 云端产品数据

这些接口只保存需要跨设备同步、重装恢复或服务端校验的派生数据；实时音频/噪声采集、Screen Time shield、Widget、Watch、Live Activity 运行态仍由本地系统能力负责。

| 方法 | Path | 说明 |
| ---- | ---- | ---- |
| `POST` | `/api/v1/frogsleep/product-data/sleep-reports` | 保存睡眠报告快照 |
| `GET` | `/api/v1/frogsleep/product-data/sleep-reports?since={iso}&limit={n}&cursor={cursor}` | 查询当前用户睡眠报告快照（支持增量同步） |
| `PUT/PATCH` | `/api/v1/frogsleep/product-data/progress/{namespace}` | upsert 当前用户进度快照 |
| `GET` | `/api/v1/frogsleep/product-data/progress/{namespace}` | 查询当前用户进度快照 |
| `GET` | `/api/v1/frogsleep/product-data/entitlements/current` | 查询当前 FrogSleep 权益状态 |
| `POST` | `/api/v1/frogsleep/account/guest-sessions` | 创建/恢复受限云游客；独立设备密钥与幂等 key |
| `POST` | `/api/v1/frogsleep/account/upgrade` | 正式账号凭据升级游客；旧设备ID正文仍409 |
| `POST/GET` | `/api/v1/frogsleep/product-data/sleep-sessions` | 原始终态睡眠创建/固定边界恢复，含墓碑 |
| `GET/PUT/PATCH/DELETE` | `/api/v1/frogsleep/product-data/sleep-sessions/{sessionId}` | 本人原始历史读取、修正和墓碑删除 |

睡眠报告请求必须包含 `snapshot_id`（或 `report_id` / `id`）、`schema_version`（或 `version`）、`recorded_at` ISO 时间和对象型 `data`。响应会把报告内容放在 `snapshot_data`，避免覆盖 Zook envelope 的 `data`。列表响应返回 `sleep_reports`、兼容 alias `reports` 与 `pagination`。`GET` 支持 `limit`（1–100，默认50）和不透明 `cursor`；按规范报告时间、稳定资源ID倒序在数据库分页，持续使用 `pagination.next_cursor` 直到 `has_more=false`，可恢复超过500条的完整历史。游标绑定认证身份和固定恢复边界，非法游标返回409 `FROGSLEEP_SYNC_CURSOR_INVALID`。

列表查询支持增量同步参数：
- `since`: ISO 8601 时间戳，返回 `recorded_at > since` 的报告；修订和删除使用changes
- `limit`: 最大返回记录数（默认 50，最大 100）
- `cursor`: 分页游标

进度快照 `namespace` 当前支持 `habit_progress`、`companion_state`、`cat_state`、`onboarding`、`report_preferences`。请求必须包含 `schema_version`（或 `version`）和对象型 `state`（或 `data`）；未知 namespace 返回 `400 REQ_INVALID_BODY`。权益查询返回当前 app-scoped entitlement；无记录时返回 `{ state: "unknown", plan: "free", source: "none" }`。FrogSleep logout 只注销 App 登录态，不删除报告、进度、权益记录，也不删除 Zook 全局账号。

`POST /api/v1/frogsleep/account/guest-sessions` 接收安全随机 `device_secret`、`device_id`、`platform`，必填 `Idempotency-Key`；返回受限 Bearer/refresh 和独立升级凭据，身份有效期30天。正式账号以自己的 Bearer、当前 `X-Sync-Epoch`、`Idempotency-Key`、来源 `guest_user_id/guest_upgrade_token/device_id` 及 `confirmed:true` 原子升级私人原始睡眠、报告和偏好。目标相同数据去重，不同正文或墓碑冲突整次回滚；成功撤销来源访问，原请求可重放确认。游客只能访问私人同步和本人会话，不能使用公共平台、搭子、专注或设备管理。旧 `guest_device_id` 单字段请求仍409 `FROGSLEEP_GUEST_UPGRADE_UNSUPPORTED`，设备ID不证明归属。完整请求、错误、限额与重试见 [游客升级专题](docs/public-frogsleep-guest-upgrade.md)。

### 9.5 FrogSleep 邀请链接与推送

后台 Web server 对 `/frogsleep/buddy-invitation`、`/frogsleep/sleep-buddy-invite`、`/frogsleep/focus-invite` 三个精确 GET 路径转发到同槽位 `ADMIN_API_PROXY_TARGET`，保留 query 与深链跳转，强制 no-store/no-referrer，避免 Admin SPA fallback 吞掉邀请页；其他方法返回405。可用 `python3 build_scripts/frogsleep_domain_acceptance.py --base-url https://app-dev.youwoai.net --expected-version <发布版本>` 验证实际页面内容。外层代理日志仍需运维核定，直接代理示例见 `deploy_configs/nginx/frogsleep-links.conf.example`。这不自动启用 Universal Links/App Links，也不能复用 HabitTap 的 AASA 身份；真实设备唤起与无安装场景仍须单独验收。

FrogSleep 邀请响应会包含 canonical 分享字段和兼容字段 alias。睡眠搭子邀请优先使用 `invite_code`、`invite_token`、`invite_link`、`invitee_email_snapshot`，同时保留 `code`、`token`、`share_link`、`share_title`、`share_subtitle`。链接 base URL 来自 `frogsleep` app 的 `admin.delivery_config.inviteLinks`：

```json
{
  "inviteLinks": {
    "sleepBuddyBaseUrl": "frogsleep://sleep-buddy-invite",
    "focusBuddyBaseUrl": "frogsleep://focus-invite"
  }
}
```

浏览器中转接口：

| 方法 | Path | 说明 |
| ---- | ---- | ---- |
| `GET` | `/frogsleep/sleep-buddy-invite?token=...&code=...` | 302 到带 `mode=preview` 的 App 预览路由；该链接只定位邀请，不表达接受同意 |
| `GET` | `/frogsleep/focus-invite?token=...&code=...` | 302 到带 `mode=preview` 的 App 预览路由；该链接只定位邀请，不表达接受同意 |

中转接口不要求登录、不消费邀请；服务端会尽力记录打开行为到邀请 payload，包括 `first_opened_at`、`last_opened_at`、`open_count`、`last_open_source = "redirect"`、`last_open_user_agent`。即使打开记录写入失败，中转仍返回 302，避免分享链路被统计失败阻断。

完整邀请 handoff 行为见 [docs/public-frogsleep-invites.md](docs/public-frogsleep-invites.md)。

FrogSleep push 使用 Zook 通知队列，设备来源是 `/api/v1/frogsleep/devices` 注册的 app-scoped 设备。当前支持的 payload 类型包括：

- `sleep_buddy_invite`
- `shared_session_invite`
- `shared_session_interrupted`
- `shared_session_returned`
- `morning_summary`
- `focus_buddy_invite`
- `focus_achievement`

睡眠 session 邀请、恢复动态与晨报推送在入队及投递前读取接收方的最新关系和偏好：`mute_for_tonight=true` 抑制这些推送，`allow_recovery_nudges=false` 抑制 interrupted/returned，`allow_morning_summary_push=false` 抑制晨报。已入队后关闭偏好也会抑制投递；这些设置不阻止个人流程或共享事件/晨报保存。

通知任务只有提供方成功接受后才记录 `SENT`，不代表设备已经展示。无有效设备或投递被禁止时记录 `SUPPRESSED`；缺少 APNs/FCM 配置或目标平台 dispatcher 时记录 `FAILED` 并保留 failed-event 补偿，日志回退不能算作发送成功。恢复配置后，worker 可重投失败事件。

APNs / FCM 返回不可恢复的无效 token 错误时，服务端会仅将当前 app、当前用户、当前 push token 对应的 FrogSleep device 软删除或禁用，后续不会继续向该无效 token 发送；provider 429/5xx 等可重试错误仍保留原有 failed event / retry 行为，不会清理设备。

## 9. 统一响应格式

成功响应：

```json
{
  "code": "OK",
  "message": "success",
  "data": {},
  "requestId": "req_xxx"
}
```

失败响应：

```json
{
  "code": "AUTH_INVALID_TOKEN",
  "message": "Bearer token is expired or malformed.",
  "data": null,
  "requestId": "req_xxx"
}
```

客户端应优先根据 `HTTP Status + code` 做分支处理。

PostgreSQL 连接等待超过 5 秒，或处理请求的事务连接被关闭时，服务端可返回 `503 SYS_DATABASE_UNAVAILABLE`。客户端重试写操作时继续使用该接口原有的幂等标识。

## 10. 常用错误码

| HTTP Status | code                                | 说明                                 |
| ----------- | ----------------------------------- | ------------------------------------ |
| `400`       | `REQ_INVALID_BODY`                  | 请求体不合法或缺字段                 |
| `400`       | `REQ_INVALID_QUERY`                 | 查询参数不合法                       |
| `404`       | `REQ_ROUTE_NOT_FOUND`               | 请求路径不存在或当前环境未开放       |
| `401`       | `AUTH_BEARER_REQUIRED`              | 缺失 Bearer Token                    |
| `401`       | `AUTH_INVALID_TOKEN`                | Token 非法、签名错误或过期           |
| `401`       | `AUTH_REFRESH_TOKEN_REQUIRED`       | 需要 Refresh Token 但未提供          |
| `401`       | `AUTH_REFRESH_TOKEN_REVOKED`        | Refresh Token 已失效或已撤销         |
| `401`       | `AUTH_VERIFICATION_CODE_REQUIRED`   | 验证码缺失                           |
| `401`       | `AUTH_VERIFICATION_CODE_INVALID`    | 验证码错误、过期或已失效             |
| `401`       | `AUTH_ACCOUNT_NOT_FOUND`            | 账号不存在                           |
| `401`       | `AUTH_PASSWORD_NOT_SET`             | 账号未设置密码                       |
| `401`       | `AUTH_QR_LOGIN_TOKEN_REQUIRED`      | 扫码登录所需的一次性 token 缺失      |
| `401`       | `AUTH_QR_LOGIN_INVALID`             | 扫码登录会话或 token 非法            |
| `401`       | `AUTH_QR_LOGIN_EXPIRED`             | 扫码登录二维码已过期                 |
| `401`       | `AUTH_ONE_CLICK_TOKEN_INVALID`      | 一键登录 token 非法或已失效          |
| `403`       | `AUTH_APP_SCOPE_MISMATCH`           | Header、Path、Token 的产品标识不一致 |
| `403`       | `IAM_PERMISSION_DENIED`             | 当前用户没有对应权限                 |
| `409`       | `AUTH_ACCOUNT_ALREADY_EXISTS`       | 邮箱已注册                           |
| `409`       | `AUTH_QR_LOGIN_ALREADY_USED`        | 扫码登录会话已确认或已消费           |
| `429`       | `AUTH_RATE_LIMITED`                 | 提交频率过高                         |
| `503`       | `ONE_CLICK_SERVICE_NOT_CONFIGURED`  | 一键登录服务未配置                   |
| `502`       | `ONE_CLICK_PROVIDER_REQUEST_FAILED` | 个验服务端校验失败或不可用           |
| `500`       | `SYS_INTERNAL_ERROR`                | 服务端内部异常                       |

## 11. FrogSleep 统一搭子邀请（canonical）

统一入口覆盖睡眠、专注及组合邀请。所有请求均使用 FrogSleep Bearer Token：

| 方法 | Path | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/frogsleep/buddy/invitations` | 通过邮箱或 FrogSleep user ID 创建邀请 |
| `GET` | `/api/v1/frogsleep/buddy/invitations?direction=incoming\|outgoing` | 当前账号收件箱/发件箱 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/preview?code=...` | 按手工码预览 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/preview?token=...` | 按链接 token 预览 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/{invitationId}` | 按 ID 预览 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{invitationId}/accept` | 显式同意并建立所选领域关系 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{invitationId}/decline` | 拒绝 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{invitationId}/cancel` | 发起人取消 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/{invitationId}/delivery` | 发起人查看邮件投递状态 |

创建请求：

```json
{
  "target": { "email": "buddy@example.com" },
  "domains": ["sleep", "focus"]
}
```

`target` 也可为 `{"user_id":"..."}` 或兼容字符串。邮箱统一去空格并转小写；响应不会披露该邮箱是否已注册。成功响应的 `data` 包含 `invitation_id`、`domains`、`version`、`share_code`、HTTPS `share_link`、`expires_at`、`domain_results` 和可选 `delivery`。邮件状态为 `queued`、`processing`、`provider_accepted`、`delivered`、`bounced`、`suppressed`、`retryable_failed` 或 `dead_letter`；邮件失败不使 code/link 失效。

接受请求必须携带创建/预览响应中的版本和调用方生成的稳定幂等键：

```json
{
  "expected_version": 1,
  "idempotency_key": "client-generated-stable-key",
  "sharing_categories": ["presence", "daily_summary"]
}
```

响应 `results` 按 `sleep`/`focus` 返回 `relationship_id`、`status` 和可选 `error_code`。只有已绑定用户或已验证邮箱与邀请邮箱一致的账号可以预览/接受；未授权和不存在统一使用隐私安全的 `404 REQ_ROUTE_NOT_FOUND`。版本或终态冲突返回 `409 REQ_INVALID_BODY`，限流返回 `429 AUTH_RATE_LIMITED`。

公开 handoff `GET /frogsleep/buddy-invitation?token=...` 返回 `no-store` 的安全页面，尝试打开 `frogsleep://buddy-invitation` 并提供手工码路径，不展示邮箱或用户资料。

以下路径仅为兼容旧客户端的非 canonical 路径，新接入不得使用：`/api/v1/frogsleep/sleep-buddy/invites*`、`/api/v1/frogsleep/focus-buddy/invites*`、`/frogsleep/sleep-buddy-invite`、`/frogsleep/focus-invite`。

### LightTick 账号时区与个人偏好

`PATCH /api/v1/lighttick/profile` 首次保存时使用 `base_version: 0`、有效的 IANA `timezone` 及 `Idempotency-Key`。仅创建本人设置，返回版本 1，默认语言为 `zh-CN`、节奏为 `balanced`，入门状态为 `not_started`。已有设置用最新正版本修改，仍支持无幂等键的既有客户端。带相同键的原请求重放原回执。不同键再次尝试版本 0 时返回 409，客户端可刷新本人设置后核对。首次保存时区不创建目标或行动。

### LightTick 周承诺状态

`GET /api/v1/lighttick/onboarding/commitment` 返回当前鉴权账户的 `{ commitment_mode, valid_action_count, required_action_count: 2, eligible }`。未选择或无 profile 时 mode 为 null。模式为 recovery/light/standard/sprint；读取无副作用，访客可用，账户隔离。计数与 POST 使用相同有效行动规则，deep_planning 不改写 eligible。

LightTick 周承诺保存仍要求两次有效行动（或用户明确 deep_planning）；无 profile 时返回 404，不再返回未实际保存的成功。客户端仅在写入成功后更新选择，失败保留原值；重启从 GET 恢复，不用当日完成项推算累计资格。新客户端应在此接口部署后启用；旧服务不支持 GET 时显示“暂时无法核对本周投入”并保留其他 Journey 能力。

### 对话规划会话（P2，默认关闭）

新写入由 `LIGHTTICK_CONVERSATIONAL_PLANNING_ENABLED` 和版本权限控制。以下接口要求 LightTick 注册用户 token 和有效 app membership。模型未启用时仍可读取已保存的会话和按原请求核对回执。确认新周期会保留已有活跃计划与其任务。

| 方法与路径（前缀 /api/v1/lighttick） | 请求与结果 |
| --- | --- |
# API Interface Specification

Grow React Web（2026-11-03本地候选）是LightTick的Web客户端，复用已有`/api/v1/auth/login|refresh|logout`的web会话（HttpOnly刷新Cookie、响应无refreshToken）以及`/api/v1/lighttick/records`、manual-plans、today/tasks；不新增grow App、Python代理或平行API。旧原生字段/版本保持兼容，范围和未完成项见[首批报告](docs/verification/grow-react-u1-20261103/README.md)。

### AINovel 试运营额度（2026-10-20）

Free / Plus / Pro 的独立 7 天周期额度分别为 200 / 1000 / 4000 credits。
公开套餐权益中的免费额度倍率由同一额度策略计算，Plus 为 5X，Pro 为 20X，
随现有 locale 系统本地化下发。既有 Free 账号在同周期首次同步时仅补 180 credits
差额，保留已消耗量、活动余额与刷新日期；重复读取不重复补发。购买时长与额度
重置周期无关。个人剩余额度仍通过原有受认证的 credits 接口读取。

## 1. 文档目标

本文档只面向外部 App / Web / H5 接入方。

它回答的是：

1. 别的产品如果要接入 Zook 服务，路径应该怎么设计
2. 当前有哪些对外可调用接口
3. Header、鉴权、作用域、响应格式应该怎么遵守

不包含：

1. `admin` 后台接口
2. 内部配置管理接口
3. Zook 运营后台自己的协议细节

内部运营与后台接口请看：

- [docs/admin-api-spec.md](docs/admin-api-spec.md)
- [docs/frogsleep-buddy-operations-runbook.md](docs/frogsleep-buddy-operations-runbook.md)
- [docs/frogsleep-buddy-security-review.md](docs/frogsleep-buddy-security-review.md)

### 2026-10-25 合同校验对齐

公共合同补齐既有鉴权/参数错误响应，并将日志、文件、通知、配置、FrogSleep 私有同步与邀请、LightTick 资源响应接到对应的数据模型；未新增运行时接口。FrogSleep 通知类型继续允许兼容及未来字符串，邀请投递允许 `not_queued` 且该状态不要求尝试次数。邀请落地链接仍为 302 预览跳转，旧 BodyLog 手动完成接口仍返回 409。加密 AI 接口的 `x-decrypted-*` 引用只说明加密内层模型，不是明文网络载荷。

规则检查和逐节点语义例外说明见 [OpenAPI 质量记录](docs/openapi-quality-20261025.md)，唯一合同来源仍为 `api-contracts/openapi/`。

## 2. 核心原则

统一业务前缀：

```text
/api/v1
```

健康检查：

```text
/api/health
```

核心原则只有一句：

```text
平台能力平台化，产品能力产品化。
```

路径决策规则：

1. 如果接口是可复用平台能力，使用 `/api/v1/{commonScope}/...`，例如 `/api/v1/auth/...`、`/api/v1/users/...`、`/api/v1/logs/...`。
2. 如果接口是某个产品独有的业务能力，必须使用 `/api/v1/{productKey}/...`，例如 `/api/v1/ai_novel/...`、`/api/v1/frogsleep/...`。
3. 非标准历史路径只能作为临时兼容 alias，不能作为新客户端 canonical path；文档中必须同时写出 canonical `/api/v1/{productKey}/...` 路径。
4. `productKey` 是 URL namespace；`appId` 是 token、membership、配置与数据隔离使用的运行时作用域键。通常二者相同，但文档模板中路径写 `productKey`，鉴权/数据作用域写 `appId`。

LightTick 固定使用 `productKey = appId = lighttick`。其 canonical 合同位于
`api-contracts/openapi/lighttick/api.yaml`；所有私有业务接口均位于
`/api/v1/lighttick/...`，并要求 Bearer Token、活跃 app membership 与 app scope
一致。客户端应从固定 Zook commit 生成类型，不得把旧 Flutter/Go 项目中的 DTO
视为线上合同。

## 3. 路径分层

| 层级         | Path 模板                   | 说明                           | 示例                   |
| ------------ | --------------------------- | ------------------------------ | ---------------------- |
| 平台公共能力 | `/api/v1/{commonScope}/...` | 登录、用户、文件、通知、统计等 | `/api/v1/auth/login`   |
| 产品业务能力 | `/api/v1/{productKey}/...`  | 某个产品独有的业务接口         | `/api/v1/ppt/projects` |

平台公共模块推荐固定为：

```text
/api/v1/auth/...
/api/v1/users/...
/api/v1/files/...
/api/v1/notifications/...
/api/v1/analytics/...
```

产品路径规则：

1. 使用稳定技术 key，不用营销名
2. 路径统一小写
3. 单词优先使用中划线
4. 如果 Path、Header、Token 同时带产品标识，它们必须一致，否则返回 `403 AUTH_APP_SCOPE_MISMATCH`

## 4. 产品接入模板

假设新增产品 key 为 `my-todo`。

### 4.1 私有业务接口

```text
GET    /api/v1/my-todo/todos
POST   /api/v1/my-todo/todos
GET    /api/v1/my-todo/todos/{todoId}
PATCH  /api/v1/my-todo/todos/{todoId}
DELETE /api/v1/my-todo/todos/{todoId}
```

如果新增产品 key 为 `frogsleep`，canonical 路径应类似：

```text
POST   /api/v1/frogsleep/auth/password/login
GET    /api/v1/frogsleep/me
POST   /api/v1/frogsleep/devices
POST   /api/v1/frogsleep/sleep-buddy/invites
POST   /api/v1/frogsleep/sleep-buddy/shared-sessions
POST   /api/v1/frogsleep/focus-buddy/sessions
POST   /api/v1/frogsleep/focus-buddy/match-profile
```

不要把产品业务 canonical 路径设计成：

```text
/v1/...
/api/v1/sleep-buddy/...
/api/v1/focus-buddy/...
```

新账号无需先调用 AI 入门接口即可配置时区：`GET /api/v1/lighttick/profile` 对尚无偏好的账号返回 `version:0,onboarding_state:"not_started"`；`PATCH` 携带 `{base_version:0,timezone:"Asia/Shanghai"}` 原子创建偏好，返回第1版。不创建目标、任务或AI run；首次保存必须明确提供有效IANA时区。已有偏好继续使用当前 `base_version` 更新，重复首次保存或并发旧版保存返回409，不覆盖他端配置。

LightTick 原生客户端使用以下核心接口族：

```text
GET       /api/v1/lighttick/public/config
POST      /api/v1/lighttick/account/guest-sessions
GET       /api/v1/lighttick/account/session
POST      /api/v1/lighttick/account/upgrade
POST      /api/v1/lighttick/account/reauthentication
GET/PATCH /api/v1/lighttick/profile
POST      /api/v1/lighttick/onboarding
POST      /api/v1/lighttick/onboarding/starter
POST      /api/v1/lighttick/onboarding/first-action
POST      /api/v1/lighttick/onboarding/commitment
GET/POST  /api/v1/lighttick/goals
POST      /api/v1/lighttick/plan-runs
GET        /api/v1/lighttick/today
GET        /api/v1/lighttick/tasks/{taskId}
POST       /api/v1/lighttick/tasks/{taskId}/{command}
POST       /api/v1/lighttick/tasks/{taskId}/variant
GET/POST   /api/v1/lighttick/reviews...
GET/POST   /api/v1/lighttick/change-proposals...
POST/GET   /api/v1/lighttick/sync/{push|pull}
POST/DELETE /api/v1/lighttick/devices...
DELETE     /api/v1/lighttick/me/account
```

`GET /api/v1/lighttick/public/config` 无需登录，即使 LightTick 业务能力默认关闭也可读取。

公开配置中的隐私政策、用户协议与支持链接默认使用当前部署的 Zook Web 域名。默认路径为 `/legal/lighttick/privacy`、`/legal/lighttick/terms` 和 `/support/lighttick`。旧 `api.zook.dev` 默认链接自动映射到当前默认值，已配置的其他 HTTPS 地址继续生效。默认页面支持匿名 GET 和 HEAD，未安装正式正文时返回 503。
它只返回固定 `app_id=lighttick`、`local/dev/online` 环境、配置版本、双端最低版本、
游客有效期、公开功能开关及 HTTPS 法律/支持地址。响应由 `admin.delivery_config` 的
显式白名单字段投影生成；密钥、Token、内部地址和其他管理配置不会透传。运行时
`LIGHTTICK_ENABLED` 与后台 `enabled` 必须同时为真，公开功能开关才可能开启。

当前版本范围由同一版本化配置的 `settings.runtimeScope` 裁决，公开配置新增可选 `runtime_scope=core|full` 并返回 `Cache-Control: no-store`。未配置、非法／未知值或配置读取失败时，运行时按 `core` 处理；旧服务缺失此响应字段时，新Web同样按core处理。该字段不替代身份、membership、既有能力或历史迁移授权。

`GET /api/v1/lighttick/form-records/receipts/{request_key}` 只读核对本人表单保存／按栏提交／清空的历史回执，返回原FormSnapshot，不重放写入、不恢复旧数据覆盖当前版本。key须为8–128位字母数字／下划线／连字符；未知、其他owner或非表单key均404，撤权仍403，账号删除后回执不可读。core下同样可用，浏览器应明确标注“当时结果”。

`core` 保留手动目标／计划／行动／复盘、独立记录、已发布学习及私人学习、已有数据读取、导出、任务取消和监控停止；投资研究、旧局部表单、外部设置、课程创作／生成及AI新命令返回 `503 LIGHTTICK_CAPABILITY_UNAVAILABLE`，保留输入与原key/body，使用现有GET回执／历史接口核对，不自动重试或换源。只核对回执不意味着允许再执行一条新命令；原修改请求在core下仍受限制。`full` 只解除这层版本限制，原权限／CAS／限额／产品能力校验继续生效。

服务端统一限制直接API、入队、恢复扫描、调度与执行，计算／网络调用完成后在原owner事务中重新核验；配置收紧期间不发布迟到结果。尚未执行的队列消息延期60秒且不消耗失败次数，保留原jobId、body和key；恢复full后仍核对租约／fence／撤权，已取消任务不恢复。部分已运行任务按原领域规则记录失败或等待租约恢复，不删除原请求、输入和既有结果。通知和基础执行聚合不受专题范围限制。此行为不代表真实模型质量、全量迁移或正式发布已通过。

游客创建接口是唯一无需 Bearer Token 的账户接口，请求必须携带稳定
`Idempotency-Key`，并提交 `device_id` 与至少 32 字符、由设备生成且保存在
Keychain/Keystore 的 `device_secret`。服务端只保存设备密钥与升级证明的哈希，签发 30 天有效的
LightTick-only guest identity、LightTick membership、access/refresh token 和后续升级
证明；同一设备恢复必须再次提供正确设备证明。每个来源 IP 每小时最多发起 5 次，
超限返回 `429 RATE_LIMITED`。游客不能访问其他 Zook 产品，也不能访问 LightTick
review、sync、设备注册、完整规划和删除等敏感能力；刷新凭据后可调用
`GET /api/v1/lighttick/account/session` 恢复账户类型和游客到期时间。

LightTick 推送设备通过 `POST /api/v1/lighttick/devices` 注册或更新，并通过
`DELETE /api/v1/lighttick/devices/{deviceId}` 软删除。注册必须提交匹配的
`ios/apns` 或 `android/fcm`、IANA timezone、locale、app version 和 push token，且受
Bearer token 的 `lighttick` membership 隔离。通知总开关、每日提醒时间、复盘提醒和
安静时段通过 `PATCH /api/v1/lighttick/profile` 的 `notification_preferences` 更新；部分更新会与
现有偏好合并。服务端按 app/user/type/resource/business date 幂等调度，暂停目标会抑制任务压力类通知，
APNs/FCM 的不可恢复 token 只会禁用匹配的 LightTick 设备，429/5xx 仍按队列退避重试。
Provider payload 只含安全展示文案、类型、可选资源 ID 和 `sync=true`，不含任务笔记、Coach 文本或凭据。
Android 的原生 `HttpURLConnection` 可对该 profile 路由发送 `POST` 并携带
`X-HTTP-Method-Override: PATCH`；此兼容头只允许用于该路径，其他路径或方法会返回
`400 REQ_METHOD_OVERRIDE_INVALID`。标准客户端仍直接使用 OpenAPI 中的 `PATCH`。

LightTick Phase 2（以下路径均以 `/api/v1/lighttick` 为前缀）：

目标创建和更新可选携带 `review_cadence: { layers: ["day", "week", "month"] }`。
空数组表示关闭该目标的复盘；省略时默认每周复盘。目标响应会返回实际生效的
复盘层级。`POST /review-runs` 的 `period` 支持 `daily/weekly/monthly`；daily
复盘按单日任务执行事实生成，weekly 和 monthly 复盘保留既有的数据充分性门槛。

| 方法 | 路径 | 请求与响应 `data` |
| --- | --- | --- |
| GET | `/execution-facts` | 可选 `from`（含）/`to`（不含）时间戳；返回 `window/completed_count/average_deviation_minutes/by_lineage/by_slot/consecutive_skips/feedback`，读取同时记录 insight audit |
| POST | `/coach-runs` | `scene=chat`、`goal_id`、`message`（去空白后 1–4000 字符），可选 `thread_id/plan_id/task_id/review_id`；返回 202 AI run，并含 `thread_id/message_id` |
| GET | `/chat/messages` | 必填 `goal_id`，可选 `thread_id`（默认 goal_id）、`limit`（1–200，默认 50）；返回 `{ thread_id, goal_id, items }`，最近消息按时间升序排列 |
| GET | `/chat/intents` | 返回 `{ intents: [{ key, label, message }] }` 快捷话术 |
| GET | `/dna/insights` | 同步并返回 `{ items, next_cursor: null }`；可选 `goal_id` 仅过滤绑定该目标的记录，当前自动生成的洞察未绑定目标 |
| POST | `/dna/insights/{insightId}/feedback` | `action=confirm/deny/correct/dismiss`；correct 必须提供去空白后 2–500 字符 `correction`；返回洞察 |
| POST | `/proposals/from-facts` | `{ goal_id }`；返回 `{ items, suppressed? }`，只生成待确认提案，不直接改计划 |
| GET | `/reviews/{reviewId}/actions` | 返回 `{ review, recommendations, action_state }`，推荐包含稳定 id、证据及可选 proposedTasks |
| POST | `/reviews/{reviewId}/actions` | `action=accept_all/accept_partial/ignore`；partial 必填非空 `recommendation_ids`，ignore 可选 `ignore_reason`（最多 500 字符，省略或空白按未提供处理，非空内容去除首尾空白后保存）；返回 `{ review, action, selected_recommendation_ids, proposed_plan?, recommendations }` |
| GET | `/today/rhythm-suggestion` | 返回 `{ suggestion }` 或 `{ reason }`；reason 为 `no_today_tasks/no_confirmed_insight/no_matching_task` |
| POST | `/today/rhythm-suggestion/feedback` | `{ insight_id, action: accept/dismiss }`；返回 `{ id, rule_id, status, user_feedback?, updated_at }` |

Coach目标隔离：聊天历史按当前账户、`goal_id`和`thread_id`共同筛选后再取limit；同名thread不共享不同目标消息，同一时间按消息ID稳定排序。发送前校验plan/review/task的所有权与目标，另有plan_id时task必须属于该计划。资源不存在或跨账户返回404；同账户目标或任务/计划不匹配返回422，不保存消息或创建run。异步执行时再次校验引用；执行事实仅统计本目标现存任务事件，无法确定归属的历史事件排除。当前上下文未引入跨目标共享容量，不能将单目标统计解释为全人可用预算。

- 以上能力仅限正式 LightTick membership 的 Bearer Token；游客返回 `403 APP_SCOPE_FORBIDDEN`，产品关闭返回 `503 LIGHTTICK_APP_DISABLED`。数据按 app/user 隔离。
- chat 必须携带 8–128 字符 `Idempotency-Key`；消息发出即保存，异步结果通过 `/runs/{runId}` 和消息列表读取，同 key 不同内容返回 `409 LIGHTTICK_IDEMPOTENCY_MISMATCH`。其他 Phase 2 写接口不要求该 header。
- 复盘采纳在同一事务中创建 proposed plan 并保存决策；仍须走计划确认流程才生效。重复决策返回 `409 LIGHTTICK_REVIEW_ACTION_ALREADY_DECIDED`，并发竞争也可能返回 `409 LIGHTTICK_VERSION_CONFLICT`；失败不遗留计划。无可操作推荐返回 `409 LIGHTTICK_REVIEW_NO_ACTIONABLE_RECOMMENDATIONS`。
- 完成事件会中断同 lineage 的连续跳过。已有 pending 提案返回 `suppressed=duplicate_pending`，7 天内拒绝至少 3 次返回 `rejection_dampening`。
- `POST /tasks/{taskId}/complete` 提供 `actual_duration_minutes` 时，任务响应额外包含 `feedback: { rule_id, kind, message, evidence_count, data_range, confident }`，只描述本次事实，不推断稳定偏好。
- DNA hypothesis 不能确认生效，返回 `409 LIGHTTICK_INSIGHT_NOT_ACTIONABLE`；只有用户确认的 rule 获得 allowed_effects。节奏建议使用持久化数值证据：实际耗时大于预计建议上调，小于预计建议下调；零偏差或历史记录缺少数值证据时不输出方向性建议。
- rhythm accept 只记录意向，不修改任务或计划；dismiss 退出建议流。`suggestion` 顶层保留 `insightId/ruleId/evidenceCount` 等 camelCase，内层 task 使用 `estimated_minutes/selected_variant`；复盘响应的 `proposed_plan` 保留存储行 camelCase（如 goalId/periodStart/createdAt），其他字段形状以 OpenAPI 为准。

正式 LightTick 账户使用自己的 Bearer Token 调用 `/account/upgrade`，同时提交原游客
`guest_user_id`、设备绑定的 `guest_upgrade_token`、`device_id` 和稳定 `Idempotency-Key`。
服务端在同一 PostgreSQL 事务中迁移游客资料、目标、计划、任务、事件、操作、设备和同步
位置，并删除游客 membership；正式账户已有偏好优先，重复 operation 只有内容完全一致时
才会去重。响应丢失后使用相同 key 和请求重试会返回原结果，改变请求则返回
`LIGHTTICK_IDEMPOTENCY_MISMATCH`。成功后旧游客 access/refresh session 全部失效。

删除 LightTick 产品账号前，正式密码账户先调用 `/account/reauthentication` 提交
`current_password`，取得 5 分钟有效、仅可使用一次且绑定当前 LightTick membership 的
`reauthentication_token`；随后将该证明与 `confirmation=DELETE` 一并提交到
`DELETE /api/v1/lighttick/me/account`。旧 LightTick 会员进入 `DELETED` 终态，原会话失效。完成邮箱或手机号验证后可注册为全新的 LightTick 会员，既有联系人在其他应用的登录保持有效；重新注册不会恢复旧数据。登出只撤销会话，不删除服务端产品数据。

写命令使用 `Idempotency-Key`；可并发修改资源的命令同时携带
`base_version`。2026-11-03：sync push 对每个受支持 task 命令在同一事务内提交状态、变更日志与操作回执；并发相同已接受请求返回 duplicate，已冲突/拒绝的原请求重放仍保留 conflict/rejected，不能被客户端误当成功清队列。存储故障回滚当前操作；同批此前已提交的操作不回滚，客户端使用原 operation_id 与原 payload 重试。当前通用 push 不接受 record/learning 写入，它们继续使用各自领域接口与持久请求。

离线同步单批最多 50 个 operation、pull 单页默认 100 条且最多
500 条，准确值和稳定错误码以 OpenAPI 为准。

渐进式启动是 additive 能力：`/onboarding/starter` 只要求模糊愿望和 IANA
timezone，并保证用确定性模板返回一个 5–15 分钟推荐动作和两个备选；它不依赖
LLM 成功。`/onboarding/first-action` 记录实际时长、难度和所选强度，只返回事实
反馈与三日预览，不产生稳定偏好推断。累计两次有效行动（或显式
`deep_planning=true`）后，`/onboarding/commitment` 才允许选择周承诺。

任务变体固定为 `standard | light | minimum`，三者共享 `lineage_id`；切换变体不
新增贡献，终态任务不可切换。目标暂停可携带原因、预计恢复时间、轻任务和通知
策略；恢复模式为 `original_pace | recovery_mode | adjust_goal`。现有
`POST /api/v1/lighttick/onboarding` 的 plan-first 行为继续兼容。

### 4.2 产品公开接口

推荐对外结构：

```text
/api/v1/{productKey}/public/...
/api/v1/{productKey}/callbacks/...
/api/v1/{productKey}/webhooks/...
```

例如：

```text
GET  /api/v1/my-todo/public/config
GET  /api/v1/my-todo/public/bootstrap
POST /api/v1/my-todo/webhooks/stripe
GET  /api/v1/my-todo/callbacks/oauth/google
```

说明：

1. 这是推荐接入规范，不代表当前仓库已经把所有模板接口都实现完
2. 当前仓库已经提供通用的 `GET /api/v1/{productKey}/public/config` 实现
3. 这条接口当前返回的是后台 `admin.delivery_config` 中维护的 app 级公共配置
4. 其他 `/public/*` 模板接口仍需按产品需要补齐

升级提醒使用独立的 `GET /api/v1/{productKey}/public/update`。它从公共
`common.release_updates` 目录按产品 key 投影，只返回当前产品启用的 target；target
用 `platform + channel` 区分平台和商店，`delivery=download` 提供包下载地址（Web 刷新当前页面，可省略 `downloadUrl`），
`delivery=store` 提供商店地址。Android 的 OPPO、荣耀和 vivo target 可返回对应的原生商店地址。该接口不负责比较客户端版本、下载、安装或提交商店审核，
这些动作由产品客户端完成。target 的 `reminder.maxCount`（0 表示不限）和
`reminder.intervalSeconds` 提供可选升级提醒的次数与最小间隔；`mandatory` 强制升级不受
提醒次数限制。产物可选提供 `messageI18n`（locale 到文本的映射），客户端只在存在当前
语言文本时显示；未配置时不显示客户端内置的替代更新消息。
AINovel 的 `GET /api/v1/ai_novel/public/config` 响应 `data.countryCode` 可选，表示根据当前请求可信代理信息或 IP 推断的 ISO 3166-1 alpha-2 国家代码；无法确定时省略。该响应为请求特定数据，设置 `Cache-Control: private, no-store`。客户端应在返回有效值时更新本地缓存。

AINovel 读取既有 `GET /api/v1/ai_novel/public/config` 时，也会在 `config.releaseUpdate`
中收到同一份 AINovel 专属投影，便于客户端减少一次请求。
Apple 客户端分别匹配 `ios/app-store` 和 `macos/app-store`。两端独立比较版本与构建号，未配置本平台时不提示。

该接口的 `data.config.notice` 可选，供书架展示公告。对象示例：

```json
{
  "version": 1,
  "text": "写作活动已开始",
  "url": "https://example.com/writing",
  "maxDisplays": 2
}
```

`url` 可省略，配置时使用 HTTPS，且不能包含账号密码。`version` 和 `maxDisplays` 都是正整数。
关闭才计入次数，同一次启动内关闭后隐藏，下一次启动可按剩余次数再次展示。
增加 `version` 会开始新的计数。省略 `notice` 或设置为 `null` 时隐藏。
返回公告时，`data.noticeHost` 标识本次请求的公开主机及端口，客户端用它隔离不同环境的缓存公告。

当前返回示例：

```json
{
  "appId": "flutter_demo",
  "config": {
    "app": "make_flutter_demo_great_again"
  },
  "updatedAt": "2026-04-04T02:03:31.907Z"
}
```

## 5. 命名与 Method 规则

1. 查询使用 `GET`
2. 创建使用 `POST`
3. 局部更新使用 `PATCH`
4. 删除使用 `DELETE`
5. 查询条件放 query
6. 写操作参数放 JSON body
7. 版本统一使用 `/api/v1`

推荐：

```text
GET    /api/v1/ppt/projects
POST   /api/v1/ppt/projects
PATCH  /api/v1/ppt/projects/{projectId}
POST   /api/v1/ppt/exports/pptx
```

不推荐：

```text
/api/v1/pptProjects
/api/v1/createSlide
/api/v1/magic-super-ppt-maker/projects
```

## 6. Header 约定

推荐 Header：

```http
Authorization: Bearer {token}
X-App-Id: my-todo
X-Platform: ios
X-App-Version: 1.2.0
X-Request-Id: xxxxxx
X-Did: <known-installation-id>
X-Uid: <known-user-id>
X-App-Locale: zh-CN
X-App-Country-Code: CN
Accept-Language: zh-CN,zh;q=0.9,en;q=0.8
```

说明：

0. 公共诊断头：`X-Did`、`X-Uid`（仅客户端提示）、`X-Platform`、`X-App-Version` 和 `X-Request-Id` 应由第一方 SDK 在已知时统一发送，未知则省略，不等待初始化。认证始终使用实际令牌/授权结果；无认证 UID 时为空，严禁使用 DID 或客户端 UID 猜测身份。服务端独立生成唯一 requestId，记录合法 clientRequestId；不向第三方供应商转发设备或账号标识。
1. `X-App-Id` 可用于日志、埋点、网关或前置校验
2. `X-App-Locale` 推荐传 BCP 47，如 `zh-CN`、`en-US`
3. `X-App-Country-Code` 推荐传 ISO 3166-1 alpha-2 大写值，如 `CN`、`US`
4. `Accept-Language` 可作为 Web / 浏览器环境的兜底语言来源
5. 邮件发送场景的 region 优先级是：
   `X-Country-Code（可信网关） > X-App-Country-Code > Geo`

## 7. 当前已开放的对外接口

当前仓库已经开放的对外接口，主要是平台层与产品薄代理能力：

| 方法   | Path                                       | 说明                                                                                                                                |
| ------ | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/health`                              | 健康检查                                                                                                                            |
| `POST` | `/api/v1/auth/login`                       | 密码登录                                                                                                                            |
| `POST` | `/api/v1/auth/login/email-code`            | 发送邮箱登录验证码                                                                                                                  |
| `POST` | `/api/v1/auth/login/email`                 | 使用邮箱验证码登录，必要时自动创建账号                                                                                              |
| `POST` | `/api/v1/auth/login/sms-code`              | 发送短信登录验证码                                                                                                                  |
| `POST` | `/api/v1/auth/login/sms`                   | 使用短信验证码登录，必要时自动创建账号                                                                                              |
| `POST` | `/api/v1/auth/login/one-click`             | 使用运营商一键登录 token 登录，必要时自动创建账号                                                                                   |
| `POST` | `/api/v1/auth/password/email-code`         | 发送密码设置 / 重置邮箱验证码                                                                                                       |
| `POST` | `/api/v1/auth/password/sms-code`           | 发送密码设置 / 重置短信验证码                                                                                                       |
| `POST` | `/api/v1/auth/password/set`                | 已登录的邮箱验证码账号直接设置密码，并签发新会话                                                                                    |
| `POST` | `/api/v1/auth/password/reset`              | 使用邮箱验证码重置密码，并直接签发新会话                                                                                            |
| `POST` | `/api/v1/auth/password/reset-by-sms`       | 使用短信验证码重置密码，并直接签发新会话                                                                                            |
| `POST` | `/api/v1/auth/password/change`             | 已登录用户修改密码，并直接签发新会话                                                                                                |
| `POST` | `/api/v1/auth/register/email-code`         | 发送注册邮箱验证码                                                                                                                  |
| `POST` | `/api/v1/auth/register`                    | 邮箱注册并创建账号                                                                                                                  |
| `POST` | `/api/v1/auth/register/sms-code`           | 发送注册短信验证码                                                                                                                  |
| `POST` | `/api/v1/auth/register/sms`                | 短信注册并创建账号                                                                                                                  |
| `POST` | `/api/v1/auth/qr-logins`                   | 创建扫码登录会话并生成二维码内容                                                                                                    |
| `POST` | `/api/v1/auth/qr-logins/{loginId}/confirm` | 移动端确认扫码登录                                                                                                                  |
| `GET`  | `/api/v1/auth/qr-logins/{loginId}`         | PC/Web 轮询扫码登录结果                                                                                                             |
| `POST` | `/api/v1/auth/refresh`                     | 刷新 Access Token                                                                                                                   |
| `POST` | `/api/v1/auth/logout`                      | 登出                                                                                                                                |
| `GET`  | `/api/v1/users/me`                         | 获取当前 Bearer Token 对应的用户信息                                                                                                |
| `POST` | `/api/v1/users/me/delete`                  | 删除当前产品账号访问关系与当前 app 侧个人数据                                                                                       |
| `POST` | `/api/v1/analytics/events/batch`           | 行为事件上报                                                                                                                        |
| `POST` | `/telemetry/ga4`                           | OrangeWrite 官方 GA4 Measurement Protocol JSON 透明转发                                                                            |
| `POST` | `/telemetry/sentry/api/{projectId}/envelope/` | OrangeWrite 官方 Sentry Envelope 透明转发                                                                                        |
| `POST` | `/api/v1/files/presign`                    | 获取上传预签名                                                                                                                      |
| `POST` | `/api/v1/files/confirm`                    | 确认上传完成                                                                                                                        |
| `GET`  | `/api/v1/logs/policy`                      | 获取客户端日志回捞策略                                                                                                              |
| `GET`  | `/api/v1/logs/pull-task`                   | 拉取客户端日志上传任务                                                                                                              |
| `POST` | `/api/v1/logs/tasks/{taskId}/ack`          | 客户端无日志时回执 `no_data`                                                                                                        |
| `POST` | `/api/v1/logs/upload`                      | 上传 AES-GCM + gzip + NDJSON 客户端日志                                                                                             |
| `POST` | `/api/v1/notifications/send`               | 发送通知任务                                                                                                                        |
| `GET`  | `/api/v1/{productKey}/public/config`       | 获取产品公开配置，当前数据来源于后台维护的 `admin.delivery_config`；`bodylog` 与 `lighttick` 为产品专属实现（见各产品章节）                                                                 |
| `GET`  | `/api/v1/{productKey}/public/update`      | 获取产品自己的平台 / 商店升级目录；匿名可读，`download` 目标提供下载地址，`store` 目标提供商店地址                                                                                         |
| `GET`  | `/api/v1/bodylog/profile`                  | 获取或初始化当前 BodyLog 用户的 app-scoped 公开资料                                                                                 |
| `PUT`  | `/api/v1/bodylog/profile`                  | 更新 BodyLog 昵称和预设头像；昵称会经过内容安全检查                                                                                 |
| `GET` / `POST` | `/api/v1/bodylog/friend-requests` | 查询或发起 BodyLog 好友申请                                                                                                        |
| `GET`  | `/api/v1/bodylog/leaderboards/current/public` | 获取 BodyLog 当前周公开排行榜                                                                                                   |
| `GET` / `POST` | `/api/v1/bodylog/invitations`     | 查询邀请奖励进度或创建邀请                                                                                                         |
| `GET` / `POST` | `/api/v1/bodylog/challenges`      | 查询或创建 BodyLog 好友挑战                                                                                                        |
| `POST` | `/api/v1/ai_novel/ai/chat-completions`     | AINovel chat 能力接口，需要 Bearer 鉴权，按 `scene_key` / `sceneKey` 选择服务端 scene；解密后的 inner body 可用 `stream=true` 切到 SSE |
| `GET` | `/api/v1/ai_novel/models` | 支持未登录访问；提供 Bearer 时校验 AINovel scope；返回模型及消耗倍率 |
| `POST` | `/api/v1/ai_novel/ai/embeddings`           | AINovel embeddings 能力接口，需要 Bearer 鉴权，按 `scene_key` / `sceneKey` 选择服务端 scene                                          |
| `POST` | `/api/v1/ai_novel/feedback`                | AINovel 用户反馈提交接口，需要 Bearer 鉴权；正文 trim 后 20–10,000 字，最多 5 张压缩图片；可选内部 SMTP 提醒不会影响提交结果       |
| `GET` | `/api/v1/ai_novel/feedback` | 列出当前账号的反馈，按最近消息排序，返回 `items`、`hasUnread` 及可选 `nextCursor`。已结单对话收到新的用户消息后重新进入待回复，重复提交同一消息不会重开 |
| `GET` | `/api/v1/ai_novel/feedback/{feedbackId}` | 读取当前账号的反馈对话。页内从旧到新，`cursor` 用于读取更早消息 |
| `POST` | `/api/v1/ai_novel/feedback/{feedbackId}/messages` | 回复文字、图片或图文。传 `submissionKey`，重试时复用同一个值 |
| `POST` | `/api/v1/ai_novel/feedback/{feedbackId}/read` | 传 `messageId`，将该消息及之前的回复标为已读 |
| `GET` | `/api/v1/ai_novel/feedback/{feedbackId}/attachments/{attachmentId}` | 经 Bearer 鉴权读取当前账号反馈中的私有图片 |
| `GET`  | `/api/v1/ai_novel/statistics`              | 获取当前 AINovel 登录用户的创作统计报告，需要 Bearer 鉴权                                                                           |
| `POST` | `/api/v1/ai_novel/statistics/snapshot`     | 上报当前账号本地写作总量与权威每日字数快照，需要 Bearer 鉴权；服务端校验账号并保留自己的 Token 用量                                  |
| `GET`  | `/api/v1/ai_novel/billing/catalog`        | 获取当前渠道可用的 Plus / Pro 月度、季度、年度商品与支付方式；按 app scope 和账号当前权益返回可用性                              |
| `POST` | `/api/v1/ai_novel/billing/sync`           | 统一同步支付宝或 RevenueCat 会员；客户端不得提交 receipt、token 或用户 ID                                              |
| `POST` | `/api/v1/ai_novel/billing/webhooks/revenuecat` | 接收 RevenueCat 事件并重新读取服务端订阅快照；仅供 RevenueCat 调用                                                       |
| `POST` | `/api/v1/ai_novel/ai-output-reports`      | 提交 AI 消息或章节 revision 举报；按客户端 `submissionId` 幂等，举报原文在服务端加密存储                                              |
| `POST` | `/api/v1/ai_novel/ai-output-reactions`    | 提交最新生成章节的轻量 reaction；当前支持 `chapter_revision + like`                                                                |
| `POST` | `/api/v1/frogsleep/auth/password/login`    | FrogSleep 密码登录，内部固定使用 `appId=frogsleep`                                                                                   |
| `POST` | `/api/v1/frogsleep/auth/token/refresh`     | FrogSleep 刷新 token                                                                                                                 |
| `GET`  | `/api/v1/frogsleep/me`                     | FrogSleep 当前用户信息                                                                                                               |
| `POST` | `/api/v1/frogsleep/devices`                | FrogSleep 设备 / push token 注册                                                                                                     |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites`    | FrogSleep 睡眠搭子邀请                                                                                                               |
| `GET`  | `/api/v1/frogsleep/sleep-buddy/invites/preview` | FrogSleep 睡眠搭子邀请预览 / 登录后恢复，不消费邀请                                                                         |
| `GET`  | `/api/v1/frogsleep/sleep-buddy/guardianship/status` | FrogSleep 共同守护状态快照                                                                                                  |
| `POST` | `/api/v1/frogsleep/sleep-buddy/shared-sessions` | FrogSleep 创建共同守护 session                                                                                              |
| `POST` | `/api/v1/frogsleep/focus-buddy/sessions`   | FrogSleep 专注 session 上报                                                                                                          |
| `POST` | `/api/v1/frogsleep/focus-buddy/match-profile` | FrogSleep 专注搭子匹配资料保存                                                                                                    |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/invite` | FrogSleep 邀请专注搭子候选人                                                                                          |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/dismiss` | FrogSleep 当前用户不再看见该专注匹配候选人                                                                              |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/report` | FrogSleep 当前用户举报该专注匹配候选人，并从后续搜索中排除                                                               |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites`    | FrogSleep 直接邀请专注搭子                                                                                                           |
| `GET`  | `/api/v1/frogsleep/focus-buddy/invites/preview` | FrogSleep 专注搭子邀请预览 / 登录后恢复，不消费邀请                                                                         |
| `GET` / `POST` | `/api/v1/frogsleep/buddy/groups`   | FrogSleep 群组搭子列表 / 创建                                                                                                        |
| `GET` / `PATCH` | `/api/v1/frogsleep/buddy/groups/{groupId}` | FrogSleep 群组搭子详情 / 更新                                                                                              |
| `GET` / `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/invitations` | FrogSleep 群组邀请查询 / 创建                                                                                    |
| `GET`  | `/frogsleep/sleep-buddy-invite`            | FrogSleep 睡眠搭子邀请浏览器中转，302 跳转到 deep link                                                                                |
| `GET`  | `/frogsleep/focus-invite`                  | FrogSleep 专注搭子邀请浏览器中转，302 跳转到 deep link                                                                                |

说明：

1. 当前仓库已经挂出产品级能力：BodyLog 资料、`ai_novel` AI 接口，以及 FrogSleep `/api/v1/frogsleep/*` 业务接口。其余 `novel`、`pomodoro`、`ppt`、`my-todo` 等完整业务路由仍未接入。
2. 新增产品时，应按本规范直接落到 `/api/v1/{productKey}/...`。
3. 扫码登录的对外接入说明见 [docs/public-api-spec.md](docs/public-api-spec.md)。
4. 邮箱验证码登录接口：
   `POST /api/v1/auth/login/email-code` 请求体为 `{ "appId": "app_a", "email": "user@example.com" }`
   `POST /api/v1/auth/login/email` 请求体为 `{ "appId": "app_a", "email": "user@example.com", "emailCode": "123456", "clientType": "app" }`
5. 短信验证码登录接口：
   `POST /api/v1/auth/login/sms-code` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "test": false }`
   `POST /api/v1/auth/login/sms` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "smsCode": "123456", "clientType": "app" }`
   `phoneNa` 可省略，默认按 `+86` 处理；服务端会把手机号标准化后再存储和查询。
   `test` 仅对短信发码接口生效；当为 `true` 时，服务端会照常生成并缓存验证码，但不会真正调用短信发送服务，适合联调和自动化测试。
   同一个验证码在有效期内最多允许输错 10 次；达到上限后，该验证码会立即失效并需要重新发码。
   默认风控阈值由 admin `common/auth-rate-limits` 工作区统一维护；当前默认值为：发码窗口 10 分钟 3 次、验证提交窗口 10 分钟 10 次、账号自然日 10 次、IP 自然小时 20 次。
6. 一键登录接口：
   `POST /api/v1/auth/login/one-click` 请求体为 `{ "appId": "app_a", "token": "native-token", "gyuid": "gyuid", "clientType": "app", "operator": "CM", "sdkPlatform": "android" }`。
   服务端使用 `common.getui_gy_service.apps[appId]` 中直接保存的个验 AppID、AppKey、AppSecret、MasterSecret 调用个验服务端取号，不接受客户端直接传手机号；后台读取配置时会对 AppKey、AppSecret、MasterSecret 脱敏，需要二级密码验证后才能查看明文。
   个验取号成功后会复用手机号登录语义：手机号不存在且 app 允许自动加入时创建 `sms-code-only` 账号并签发会话。
7. 密码相关接口：
   `POST /api/v1/auth/password/email-code` 请求体为 `{ "appId": "app_a", "email": "user@example.com" }`
   `POST /api/v1/auth/password/sms-code` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "test": false }`
   `POST /api/v1/auth/password/set` 请求体为 `{ "appId": "app_a", "password": "Password1234", "clientType": "app" }`
   `POST /api/v1/auth/password/reset` 请求体为 `{ "appId": "app_a", "email": "user@example.com", "emailCode": "123456", "password": "Password1234", "clientType": "app" }`
   `POST /api/v1/auth/password/reset-by-sms` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "smsCode": "123456", "password": "Password1234", "clientType": "app" }`
   `POST /api/v1/auth/password/change` 请求体为 `{ "appId": "app_a", "currentPassword": "OldPass1234", "newPassword": "NewPass1234", "clientType": "app" }`
   `password` / `newPassword` 当前要求为 8-64 个字符，且同时包含字母和数字。
   `password/set` 只允许当前已登录且仍为 `email-code-only` 的账号调用；如果该账号已经有密码，会返回 `409 AUTH_PASSWORD_ALREADY_SET`，此时应改走 `password/change`。
8. 注册相关接口：
   `POST /api/v1/auth/register/email-code` 请求体为 `{ "appId": "app_a", "email": "user@example.com" }`
   `POST /api/v1/auth/register` 请求体为 `{ "appId": "app_a", "email": "user@example.com", "password": "Password1234", "emailCode": "123456", "clientType": "app" }`
   `POST /api/v1/auth/register/sms-code` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "test": false }`
   `POST /api/v1/auth/register/sms` 请求体为 `{ "appId": "app_a", "phone": "18710100985", "phoneNa": "+86", "smsCode": "123456", "clientType": "app" }`
9. 邮箱不存在时，`POST /api/v1/auth/login/email` 在验证码校验成功后会自动创建账号并完成登录；手机号不存在时，`POST /api/v1/auth/login/sms` 也会按同样规则自动创建账号并登录。
10. `POST /api/v1/auth/password/email-code` 和 `POST /api/v1/auth/password/sms-code` 为了避免账号探测，在目标账号不存在、账号被封或当前 app 不允许该账号走密码找回时，也会返回 `{ accepted: true }`；真正的校验在 `reset` / `reset-by-sms` 阶段完成。
11. 账号删除接口：
    `POST /api/v1/users/me/delete` 需要 Bearer 鉴权，请求体为 `{ "appId": "app_a", "confirmation": "DELETE" }`。
    仅 ai_novel 在收到申请后立即撤销会话和待领取的扫码登录授权、终止未完成的换绑，并将账号置为 PENDING_DELETION。旧响应 deleted=true 表示申请已受理。168 小时内主动登录成功会取消注销，刷新会话、发验证码和未通过地区检查的登录均不会取消。到期后无法恢复，即使 worker 尚未完成清理。
    以下清理对 ai_novel 由 worker 到期执行，其他产品沿用原时机。
    删除语义是 app-scoped：服务端会把当前 `zook_app_users(appId,userId)` 标记为 `DELETED`，撤销该 app 下当前用户所有 session，并清理该 app 下可归属到该用户的运行数据；不会删除或匿名化全局 `zook_users` 身份记录，audit logs 会保留。
    删除后同一 Zook 身份不能被自动重新加入当前 app，后续登录会返回 `403 APP_MEMBER_DELETED`。
12. 当前短信验证码能力已经接入腾讯云短信发送；腾讯云图形验证码能力已在服务端预置，但目前短信主业务默认不启用验证码风控。
13. 本轮不做账号合并和手机号绑定。如果某个手机号已经属于另一条用户记录，短信注册会直接拒绝，不会自动合并或转移绑定。
14. `POST /api/v1/auth/login`、`POST /api/v1/auth/login/email`、`POST /api/v1/auth/login/sms`、`POST /api/v1/auth/password/reset`、`POST /api/v1/auth/password/reset-by-sms`、`POST /api/v1/auth/password/change`、`POST /api/v1/auth/register`、`POST /api/v1/auth/register/sms`、`POST /api/v1/auth/refresh` 以及扫码登录轮询成功时，响应体里都会直接带 `user`，客户端不需要为了首屏再补打一枪用户信息。
15. `GET /api/v1/users/me` 用于 App 重启、刷新页面或恢复登录态时重新拉取当前用户信息；它会按 Bearer Token 的 `app_id` 校验作用域，如果同时传 `X-App-Id`，必须与 token 一致。
    对支持登录方式绑定的应用，`user.accountSecurity.bindings[].maskedValue` 与 `/api/v1/auth/identity-changes` 及其发码接口中的手机号掩码由服务端生成。格式为区号、空格、本地号码前三位、逐位星号和后四位，例如 `+86 138****0001`。本地号码不足八位时保留区号和后四位，其余位用星号遮盖。客户端直接使用这些展示字段。
16. `clientType = "web"` 时，服务端会通过 `Set-Cookie` 写入 refresh token。当前 API 默认使用跨站友好的 `SameSite=None; Secure`，前端请求必须带 `credentials: "include"`；如果是同站部署，也可以通过 `AUTH_REFRESH_COOKIE_SAMESITE=Lax` 切回更保守的策略。
17. 当前 `user` 结构为：

```json
{
  "id": "user_alice",
  "name": "alice",
  "email": "alice@example.com",
  "phone": null,
  "avatarUrl": null,
  "hasPassword": true
}
```

16. 目前 `name` 会根据现有账号信息推导，优先取邮箱前缀，其次取手机号；`avatarUrl` 预留为 `null`，后续可平滑扩展。
17. `hasPassword` 用于标识当前账号是否已经设置过密码：

- `false`：当前仍是 `email-code-only` 或 `sms-code-only` 账号，前端应展示“设置密码”
- `true`：前端应展示“修改密码”

当 `hasPassword = false` 的账号尝试 `POST /api/v1/auth/login` 密码登录时，服务端返回 `401 AUTH_PASSWORD_NOT_SET`，`message` 会按请求语言本地化，提示用户先使用验证码登录并在账号设置中设置密码。
如果账号不存在，密码登录返回 `401 AUTH_ACCOUNT_NOT_FOUND`，`message` 会按请求语言本地化提示账号不存在；如果账号存在但密码错误，仍返回 `401 AUTH_INVALID_CREDENTIAL`。

登录和刷新响应中的 accessToken、refreshToken 均作为 opaque credential 使用；当前 access token 实现不是标准 JWT，客户端不得拆解 token 推断身份或权限。新签发 Access Token 默认有效期为 3600 秒，客户端以响应的 `expiresIn`（剩余秒数）为准；已签发 Token 的原有效期不变。Refresh Token 仍为 60 天滚动有效期。App 的 `scope=current` 登出须在 JSON body 提供当前 refreshToken，Web 可使用 HttpOnly refresh cookie；`scope=all` 无需 refreshToken。单设备登出撤销 refresh 凭证，不承诺立即使已发 access token 失效；健康产品另需可撤销的设备会话。

18. `POST /api/v1/auth/logout` 当 `scope = “all”` 时，会立即撤销当前 app 下该用户的全部 refresh token，并使现有 access token 立刻失效；客户端收到成功响应后应直接清理本地旧 token。
19. `ai_novel` 的两个 AI 接口都要求 `Authorization: Bearer <access_token>` 与 `X-App-Id: ai_novel`；AINovel 还会发送持久设备标识 `X-Did`，Zook 将其与认证 UID 组合用于稳定的 Provider 分桶。DID 或 UID 任一清洗后不足 3 个字母数字字符时，该项使用内部随机值替代。未登录返回 `401 AUTH_BEARER_REQUIRED`，`app_id` 或 `X-App-Id` 不一致返回 `403 AUTH_APP_SCOPE_MISMATCH`。
19a. AINovel Billing 使用 `/api/v1/ai_novel/billing/...` 产品命名空间。`GET /api/v1/users/me` 的 `data.membership` 只表示当前 Bearer Token app scope 下的权益；同一用户在不同 app 的权益互不通用。App Store 与 Google Play 使用 RevenueCat；CN 中国 Android 应用商店、官网直装 Android、Web、Windows 在显式配置启用后支持一次性支付宝会员。全球 Web / Windows 用户引导至 iOS 或 Android 订阅。

公开 catalog 的每个 product 另含 `benefits:[{key,text,included,order,comingSoon}]` 和 `usage:{credits,resetPeriod:"P7D"}`。文案复用现有 locale query / X-App-Locale / Accept-Language 解析及语言回退，不在 data 回传 locale；客户端只展示排序后的文案及勾选/灰色状态，comingSoon 不显示为已可用。公共额度复用实际创作点策略，不能当个人剩余余额或授权结果。现有 app config `ai_novel.billing_benefits` 可分别覆盖 plus/pro 数组，text 使用 locale→文案的对象，`{credits}` 引用实际档位额度；未配置档位使用默认值。默认提供全部 20 种语言，缺失配置语言沿用共享语言回退。该配置不是计费或权限配置。客户端缓存需包含权益并按请求语言隔离；相同内容不闪烁，内容改变立即更新。

`products[].purchaseSubtitle` 是服务端按同一 locale 系统解析的可选支付按钮副标题（字符串或 null）。未配置、缺失、null 或空白时客户端隐藏整行，不按支付渠道/周期生成默认文案；客户端目录缓存及店铺报价适配必须保留此字段，服务端更新或清空后刷新即生效。

`products[].purchaseTitle` 是可选的本地化主按钮完整文案。非空时直接显示；缺失、null、空白时回退客户端当前语言的默认「立即开通」。客户端不得自动追加价格、分隔符或周期文案，月/季/年规则一致；不覆盖登录或渠道不可用状态。缓存及店铺报价适配同样保留此字段。

catalog 的可选 `display:{title,agreement,plusLabel,proLabel}` 与产品的 `periodLabel` 为完整本地化文案；缺失/null/空白时使用客户端对应的必要多语言默认值。`products[].displayName` 为完整商品名，不解析 productKey 拼接；`badgeText` 为可选营销标签，未配置就隐藏，不按周期推断试用或划线原价。所有展示字段随现有目录缓存保存、更新和清空。`providers[].price.localizedDisplay` 为完整格式化价格；App Store/Google Play 客户端仍以商店 SDK 返回的价格字符串优先，旧响应缺失时仅做金额格式化，不拼营销文案。

支付宝创建订单响应可选 `display:{title,hint,waiting,productName,amountText}` 供当前页二维码弹框直接展示。必要提示缺省使用客户端多语言，商品名缺省显示通用会员标题而非猜测商品 ID。`amountText` 只由订单真实 CNY 金额格式化产生，不接受营销配置覆盖；身份、金额、支付/发放验证仍以 `order` 与现有确认流程为准。

二维码展示配置不作为创建或幂等重试订单的前置校验：无关页面文案不参与此路径，错误格式的配置 JSON 视为没有展示覆盖；无效的二维码本地化字段分别回退为空，其他有效字段仍保留。客户端使用必要默认提示。此容错仅针对可选文案，不放宽订单、鉴权、金额或支付确认校验。支付按钮副标题只显示一行，超出以省略号截断，不换行。

`GET /api/v1/ai_novel/billing/catalog` 支持可选认证，但只返回公开套餐、已配置价格和渠道信息，不读取或写入个人会员数据。不发送 Authorization 时使用 `X-App-Region` 的 CN / GLOBAL 提示（缺省 GLOBAL）；有效 Bearer 使用账号持久地区。无效或过期的认证返回 401，不能降级为匿名请求。响应禁止缓存。个人购买限制由 UserInfo 的 `membership.active`、`expiresAt` 和 `source` 表达：有效且未到期的会员只能在原渠道购买，取消续订不提前解除限制。客户端复用这份会员结构展示限制，不另建重复字段。下单、订单查询、会员查询和购买确认仍要求认证，并独立校验渠道。未登录客户端保留公开价格，购买按钮先打开登录。
19b. AINovel 商品固定提供 `plus_monthly`、`plus_quarterly`、`plus_yearly`、`pro_monthly`、`pro_quarterly`、`pro_yearly` 六个逻辑商品；价格和 provider ID 由服务端 app-scoped catalog 配置返回，客户端不得提交金额或 provider 订单号。RevenueCat entitlement ID 与业务 tier 分开：`plus` 商品使用 `orangewrite_plus`，`pro` 商品使用 `orangewrite_pro`。若另一渠道仍有有效会员，当前渠道入口返回不可用并提示回到原平台管理。
19c. 登录后购买、恢复、启动及显式重查调用 `POST /api/v1/ai_novel/billing/sync`，统一入口为 `syncMembership`。body 为 `{provider: alipay|revenuecat, reason?: purchase|restore|app_start|retry, purchaseReference?: {kind: alipay_order|store_transaction,id}}`。引用只定位待验证交易，不是付款凭证；kind须匹配provider。用户/App与支付环境来自认证和服务端策略。返回 `{syncStatus: complete|pending,membership,targetPurchase,pendingOrderCount,checkedAt}`；targetPurchase为null或`{reference,status:pending|paid|closed|failed,entitlementStatus:applied|blocked|not_applicable|pending}`。当前会员与本次付款确认独立：历史订单pending不推翻本次paid/applied；已确认旧付款也可能已过期。普通业务只读本地权益按服务端时间判定，不查询供应商。

RevenueCat 的目标交易确认使用本轮完整、已校验 App/用户/环境的快照，以及经既有写入路径合并后的本地交易事实。有效期内的目标必须有其所属订阅的商品/权益证据；不能借用另一笔订阅或当前最高套餐。已验证且已结束的付款周期可以返回 `paid/applied`，当前会员仍按真实到期状态返回，不补发时长。已退款/撤销/删除账号的交易返回 `blocked`；未结束周期仍检查当前支付来源冲突，已结束的历史周期不阻止用户后续合法换渠道。有效期内的权益证据还必须通过既有快照新鲜度保护，较旧查询晚到不能误报成功；缺失目标、权益证据不足或尚未持久化保持 `pending`。

19d. RevenueCat webhook 地址为 `POST /api/v1/ai_novel/billing/webhooks/revenuecat`，按 `app_id + event.id` 幂等。部署端必须配置服务端密钥 `REVENUECAT_AI_NOVEL_SECRET_API_KEY`，以及 webhook 的 `REVENUECAT_AI_NOVEL_WEBHOOK_AUTHORIZATION`（完整 Authorization header 值）。RC Project、Apple/Google App ID 统一定义在 `src/modules/billing/ainovel-payment-config.ts`，不再通过 env 配置。RC webhook 必须配置相同静态 Authorization header；当前 HTTP 入口 JSON 解析前不保留 raw body，因此不验证 RevenueCat HMAC 签名，不能使用 HMAC-only 部署。Webhook 只触发 RevenueCat customer API 重新读取，绝不单凭 webhook body 授权；未知事件和未知用户记录为 ignored。会员投影和交易证据存 PostgreSQL 的 `ai_novel` app scope；重复同步按 provider transaction ID upsert。账号删除时会员投影软失效，订单证据保留并标记 `account_deleted_at` 供财务审计。

19e. 服务端仅使用 RevenueCat REST V2，没有 V1 fallback；V2 服务端密钥需要客户信息只读权限和 `project_configuration:products:read`，不需要退款、删除或授予权益的写权限。同步完整读取 customer subscriptions / active entitlements、验证 product.app_id、读取 subscription transactions 后统一入库；分页或任一 provider 请求失败都返回 pending，不写入部分结果。会员观察时间在查询发起时确定，避免旧查询晚到覆盖新状态；财务记录按 provider 交易时间排序，普通查询不能伪装成退款撤销。订阅金额读取单笔交易的本币 gross，而不是累计收入。V2 交易金额没有退款事件时间，负收入本身不判定为退款；财务退款/撤销记录依赖明确的已鉴权 webhook 事件，会员失效仍可由 V2 查询独立确认。Webhook 的 `api_version: 1.0` 是事件格式，与 REST V2 无关。

RevenueCat 会员快照保存原始 `auto_renewal_status`，独立于兼容字段 `autoRenew`。`autoRenew` 是宽松的续订标记：已安排续订、换套餐、待同意涨价和下一期已付款为 true；明确取消或暂停为 false；未知状态为 null。已付款下一期若 `pending_changes` 明确为取消或暂停则为 false。会员有效性仍由上游访问权限及到期时间决定，不由该标记决定。原始状态反映最后一次同步的上游快照，不保证实时。
19f. Google Play 使用六个同名 subscription，各自绑定 `auto-renew` base plan；catalog 返回的 `providerProductId` 为 `<productKey>:auto-renew`，业务 `productKey` 不变。服务端按代码中的独立 Apple/Google RC App ID 校验对应 store（不是 Android 包名）。客户端内置对应 Public SDK key；公开配置只保留可选 HTTPS `billing.revenueCat.proxyUrl`。未知 base plan、跨 App/store 商品均不能授权；仅 Google Global 包启用购买，商户与凭证未配置前不能视为真实支付可用。

19g. Alipay uses authenticated `POST /api/v1/ai_novel/billing/alipay/orders` (Bearer + `X-App-Id: ai_novel`), body `{productKey,platform,distribution,idempotencyKey,checkoutMode?}`. Supported pairs are `android` with `china_android_store`/`direct_android`, `web/web`, and `windows/windows`, CN accounts only. Mobile Web selects `mobile_web` (`alipay.trade.wap.pay`); desktop Web and Windows select `desktop_web` (`alipay.trade.page.pay`, `FAST_INSTANT_TRADE_PAY`, embedded QR mode 4). Web and Windows must supply their checkout mode; the old `qr` mode and precreate path are removed. `desktop_web` returns the existing `{type:"page",url}` signed HTTPS URL for an iframe (HtmlElementView on Web, WebView2-backed WebView on Windows), without a return URL that could navigate the parent. Browser navigation/frame events are never settlement evidence; continue querying the owned order. The merchant must have computer-website-payment capability enabled. Native Android omits mode; Windows rejects mobile_web. Six Plus/Pro monthly/quarterly/yearly keys match the store catalog. Server freezes price, mode, merchant identity and ownership before preparing checkout; the same key within one payment environment replays the same order, changed inputs return 409; production and sandbox may independently use the same key (migration 084). Response envelope data is `{order,payment}`: payment is `{type:"app",orderString}`, `{type:"page",url}`, or null for terminal/expired checkout. Checkout preparation failures retain the owned pending order for reconciliation. The provider-facing subject is the CN customer-facing product name (for example `橘子写作 Plus 年度会员`), never an internal product key. This applies to Android app, mobile Web, desktop Web and Windows checkout. Do not log these checkout payloads.

New `orderId` / Alipay `out_trade_no` format is `ow_{and|web|win}_{a01|a03|a12|b01|b03|b12}_{userId first 6 characters}_{16 random hex characters}`. `a` is Plus, `b` Pro; numbers are months. No timestamp or user hash is included. User prefixes may contain ASCII letters/digits, `_` or `-`, and are diagnostic only. Existing `ow_`/`alp_` plus 32-hex IDs remain supported and unchanged. Do not infer ownership or entitlement from order text. Apply migration 073 before deploying the new generator.

Apple App Store, Google Play and Alipay are pairwise exclusive while membership is active and unexpired, including cancelled renewal until expiry. Catalog availability reflects public channel configuration only; personal cross-channel restrictions come from UserInfo membership (active, expiresAt, source). Same-channel purchase and changing channel after expiry remain allowed. RC confirmation/webhook cannot replace an established active channel with another store's higher tier. Verified financial transactions remain recorded, server logs identify `provider_conflict`, and `/billing/sync` returns `pending` for conflicting active evidence rather than falsely confirming activation. Client hints identify the original channel using `membership.source`. These checks do not prevent charges made directly through a store by bypassed or concurrent clients; support resolves exceptional double payments.

19h. `GET /api/v1/ai_novel/billing/alipay/orders/{orderId}` 仅返回已持久化的 `{order,membership}`，不查支付宝、不结算；需主动核实使用上述POST同步入口，purchaseReference.kind=alipay_order。服务端按用户与环境发现订单，本地恢复记录只用于找回丢失的下单身份。明确结果不重查，paid未应用只本地补齐；pending订单逐笔查询，每笔本轮一次。每个支付宝或RC外部HTTP查询超时20秒（RC多页各自20秒），多笔耗时累加；不设置整个同步固定总超时、不自动连重试、不合并不同请求。超时/验签失败保留待确认并继续。所有付款事实经同一短事务结算，网络请求在事务外；同等级按付款时间和稳定订单顺序累计日历月，重复确认不加时。普通读取本地区间，Pro到期可自动回落仍有效Plus。

19i. `POST /api/v1/ai_novel/billing/webhooks/alipay` accepts bounded (16 KiB), non-duplicated form fields. Official `alipay-sdk` validates RSA2 via `checkNotifySignV2`; official order queries use `validateSign:true`. Notify app/seller and all settlement order/amount/trade identifiers must match frozen order facts. Query app identity is tied to configured signed merchant SDK requests, not a presumed response app_id; optional response seller/app fields are validated. Query and notify share atomic, exactly-once settlement. Success acknowledgement is exactly raw text `success` (no quotes/newline). Deleted accounts retain financial evidence without re-granting access.

19j. Payment environment admission follows only the trusted deployment identity (`DEPLOY_SLOT`, otherwise `APP_ENV`): local/dev/development/test support both production and sandbox; online/production/missing/unknown allow production only. There is no Alipay environment selector or sandbox enable flag. Both environments reuse the same checkout, verification, settlement and recovery implementation. Code-owned merchant identities and gateways select separate fixed Secret directories (`production` and `sandbox`), with no key-path env variables. Local Secrets live under `~/.zook/secrets/ainovel-alipay`; containers use `/run/secrets/ainovel-alipay`; each environment directory contains `app-private-key.pem` and `alipay-public-key.pem`. Only complete readable keysets expose new checkout. RevenueCat API/webhook credentials retain their existing Secret injection. Notify URLs follow the trusted dev/online deployment slot; browser return targets `https://orangewrite.cn/app/#/membership` (navigation only; desktop/Windows omit it). Sandbox omits callbacks. Local production has no public notify target and confirms through verified queries/recovery. Never route local production callbacks to another deployment.
19j-1. Alipay production and sandbox share one price catalog within each deployment; local/dev/online Admin configurations remain independent. Prices are edited in Admin → ai_novel → 配置管理, under `admin.delivery_config` → `billing.alipay.prices`. All six products require integer CNY minor-unit amounts from 1 through 999999999999, matching the settlement amount format. Save and revision restore use the canonical versioned configuration path; catalog and new orders read the latest revision without restart. There is no env or code price fallback. Remove `billing.alipay` to stop new sales. Existing order amounts, idempotent replay, notifications, synchronization and recovery remain bound to the frozen order facts, including after prices are removed. App Store/Google Play localized prices remain store-owned.

19k. A verified Alipay `TRADE_CLOSED` notification with a cumulative `refund_fee` matching the frozen order amount and a valid `gmt_refund` records a full refund on the original transaction and rebuilds access from the customer's remaining orders in the same environment. The transaction retains the original payment amount. A later payment notification can fill a missing purchase timestamp while preserving the refund. Refund execution, partial-refund accounting and reconciliation for missed callbacks are outside this flow. Confirm the merchant delivers full-refund callbacks for each live checkout mode. Alipay documents desktop-web `TRADE_CLOSED` delivery as off by default. Admin pending/closed/failed quoted amounts are excluded from revenue. Billing logs contain identifiers and outcomes only. [Alipay desktop-web notification documentation](https://s.apifox.cn/apidoc/docs-site/3618910/doc-3271412)

Alipay recovery: the API process runs a startup pass and a one-minute bounded pass (20 orders maximum per allowed payment environment, sequential queries within each environment, no overlapping passes) through `syncAlipayMembership` and the same canonical settlement as notifications. Authenticated GET order reads are pure; clients explicitly call POST membership sync to verify pending payments or reconcile local grants. Each provider HTTP query has a 20-second timeout. Trusted local refunded/revoked facts revoke the corresponding grant during sync without requerying settled payments. Merchant/environment and deleted-account restrictions remain enforced. See [internal recovery operation](docs/ainovel-alipay-recovery.md).
19l. 创作点统一使用账号独立 7 天窗口，不按自然周/月刷新。Plus / Pro 的起点为服务端验证的连续会员期购买时间；连续续费只延长有效期，升级不移动窗口和已消耗量，中断后的重购开启新窗口。Free 以首次创建额度账户为起点。`GET /api/v1/ai_novel/credits` 返回精确整数微点、权威 tier 和 `refreshAt`；时区只影响客户端时间展示。旧会员缺少可信支付锚点时返回 `AINOVEL_CREDITS_MEMBERSHIP_ANCHOR_UNAVAILABLE`，应同步会员后重试，不伪造余额；过期的并发权益快照返回 `AINOVEL_CREDITS_ENTITLEMENT_STALE`，重试查询。旧测试余额迁移不额外补满。当前配置为 Free 200 / Plus 1,000 / Pro 4,000，周额度成本需重新核定；额度校验和扣费始终执行，Auto 的免扣由模型选择配置中的 `autoFree` 控制；月付/季付/年付商品不受窗口规则影响。
19m. AINovel 普通 AI 请求的并发上限为每个 API 实例、每个计费环境下同一账号 6 个。导入早期章节批量摘要（`summarize_cold_batch`）单独计数。超出相应上限时会返回 `409 AINOVEL_CREDITS_JOB_CONFLICT`，流式请求通过错误事件返回。
20. `ai_novel` 的两个 AI 接口都是 scene-first 协议：客户端必须传 `scene_key` 或 `sceneKey`；不得直传 `model`、`providerModel`、`modelKey` 这类底层选模字段。`scene_key` 只选择 Prompt、工具与响应工作流；通用 Auto 选模使用服务端版本化的 `ai_novel.model_selection.chat.default` 加权数组，并复用通用 LLM 的 `X-Did + auth UID` routing affinity。Provider 与上游模型路由仍统一归 `common.llm_service`。 `import_book_agent` 的早期章节批量摘要步骤（`context.stepName=summarize_cold_batch`）由 Zook 固定使用逻辑模型 `deepseek-v4-flash`、关闭思考，并要求调用唯一开放的提交工具 `submit_rolling_snapshot`。客户端的 Auto 或手选模型不能覆盖此步骤的模型，也不会切换到其他逻辑模型重试。供应商仍由该模型的现有路由配置决定。`admin.delivery_config.importBook.maxParallelBatches` 同时控制客户端调度和 Zook 的每账号批量摘要并发，默认 4。建议在进行中的导入结束后再下调。 早期摘要（`summarize_cold_batch`）、早期快照（`generate_cold_snapshot`）、近期精读（`read_recent_checkpoint_groups`）及新版最后三章精读（`context.stepName=read_final_hot_batch`，提供 `submit_hot_handoff` 且无 `read_imported_chapter_batch`）保留客户端传入的完整消息历史，包括工具调用、工具结果和补交提醒。早期摘要、早期快照和近期精读仅含补交提醒的后续轮次会按剩余上下文下调输出上限。`import_book_agent` 在客户端未传 `maxTokens` 时默认 49,152 输出 tokens。AINovel 最后三章精读及其补交轮使用同一额度，Zook 保留该额度。超限时返回 `AI_CONTEXT_TOO_LONG`。
21. `POST /api/v1/ai_novel/ai/chat-completions` 至少需要 `scene_key + messages`；`chat_compaction` 是无工具、可流式取消的 Pi context compaction 摘要 scene，不作为用户可见 AI 回复使用；`POST /api/v1/ai_novel/ai/embeddings` 至少需要 `scene_key + input`。
22. `ai_novel` 的两个 AI 接口使用应用层 AES-256-GCM JSON 加密 envelope；只有鉴权失败、`appId` 不匹配、外层 envelope 非法、未知 `keyId`、算法不支持、或请求解密失败时才返回明文错误。
23. 一旦 AI 请求解密成功，业务成功结果与业务错误都会加密返回；客户端需要先解密，再读取其中的标准 `code + message + data + requestId` 响应包。
24. `POST /api/v1/ai_novel/ai/chat-completions` 在 `stream=true` 时返回 `text/event-stream`；每个 SSE `data:` 事件仍是加密 outer envelope。解密后的正常事件包括 `reasoning_delta`、`content_delta`、`tool_call_delta`、`tool_call`、`usage`、`done`。`tool_call_delta` 仅是 provider/tool 参数进度，步骤 UI、重试和本地化仍由 AINovel 负责。assistant 历史可携带 `reasoningContent`，Zook 在兼容 provider 请求中转为 `reasoning_content`；`completionTokens` 已包含 reasoning 子集，客户端不得重复相加。`usage.contextWindowTokens` 是 Zook 固定下发的 256,000-token Agent operating budget，不按模型或 provider route 变化；`contextUsedRatio` 按该预算计算。所有 Agent scene 均只由 Zook 输出单轮模型结果，AINovel Pi Agent 执行工具并决定后续回合。Pi-v1 的 raw context 不进入 provider prompt；Zook 先按工具定义的版本范围与协议条件筛选，再与加密 `suppliedTools` 取交集。interactive Write Agent 在携带批准 catalog 和 `read` capability 时获得受限虚拟 `read(path)`：AINovel 在每个 app 生命周期首次通过加密 `agent-skills/query` / `agent-skills/fetch` 更新并固定本地 snapshot，Skill 与 references 的读取不在 tool round 内访问网络。旧客户端、其他 Agent scene 和 Generation Job 均不提供该 capability。Zook 不修复工具名大小写、不重写 tool payload，也不执行客户端 Skill。断开 SSE 会取消上游流；之后不保证有 `usage` 或 `done`，客户端必须持久化已收到的增量为 interrupted 状态。`AI_CONTEXT_TOO_LONG`、rate limit、timeout、provider 格式和配置错误各保留稳定业务码。
24a. `POST /api/v1/ai_novel/agent-skills/query` 与 `POST /api/v1/ai_novel/agent-skills/fetch` 都使用相同 AES-256-GCM envelope 与 `ai_novel` 鉴权。query 的解密 response 只含 manifest（Skill name、description、虚拟 location、version、hash）；fetch 必须携带该 manifest 的 `skillSetVersion` 和非空去重 Skill name 列表，才返回指定的 text-only Skill package。客户端须在 app 生命周期首次懒加载时原子固定一个本地 snapshot；`AINOVEL_SKILL_SET_STALE` 表示必须重新 query，禁止拼接不同 revision 的 package。
24b. `POST /api/v1/ai_novel/tool-usage` 使用同一加密与鉴权协议。解密请求包含 `sceneKey` 和 1–100 条 `events`，每条提供 `eventId`、`toolName`，成功读取技能入口文件时另提供 `skillName`。Zook 按鉴权 appId 与 eventId 去重；成功时解密 `data` 为 `{ "accepted": true }`。
24b. AINovel 工具按场景及每个工具定义内的版本/协议可见性筛选。新增分章场景 `import_chapter_segmentation` 的 `match`、`read_lines`、`preview_chapters`、`submit_chapters` 要求 `X-App-Version >= 1.8.0` 且解密请求为 `agentProtocol: "pi-v1"`，再与客户端本轮 `context.suppliedTools` 取交集。版本头接受 `major.minor.patch` 及可选数字 `+build`，按 release 数字比较；未传、无法识别或预发布版本不满足新工具门槛。既有无版本门槛工具继续兼容旧客户端。`visibility.maxAppVersion` 为可选的包含上界，省略表示不限制最大版本；可只设置上界，或与 `minAppVersion` 组成闭区间，最小值不得大于最大值。不可见的必需工具会在上游调用前返回加密 `REQ_INVALID_BODY`；后台结构化任务的必需提交工具也执行版本/协议规则，但不依赖客户端 `suppliedTools`。
25. **仅 local 联调环境**允许在 AI 加密 envelope 外层额外挂一个明文字段用于第 8 人员排查：客户端请求体可带 `localDebugRequestPlaintext`，服务端 chat-completion 成功响应可带 `localDebugResponseText`。这两个字段都只是调试镜像，前后端业务逻辑都不得依赖它们。
26. **仅 local / dev 环境**开放 AINovel Trace Console：`POST /api/v1/ai_novel/debug/traces` 接收稳定 `sessionId`（详情页称为 `cid`）、结构化 trace capture 与最小 metadata（`kind`、`status`、可选 `bookId` / `chapterId` / `title`），并由鉴权用户自动记录 `uid`；按 `kind + sessionId` 追加保存。`GET /api/v1/ai_novel/debug/traces/data` 支持按 `uid`、`cid`、kind、status、book、chapter 和关键词过滤，默认按最近活动返回 sessions；`GET /api/v1/ai_novel/debug/traces/{sessionId}?kind=...` 默认渲染 Sessions → Turns → request details 的 HTML，使用 `Accept: application/json` 时返回同一会话的结构化 session、manifest 列表和 normalized view model，供 Admin `/conversation-records` 直接显示；turn 按一次用户消息及其 Pi/tool loop 聚合，并显示相邻 turn 的上下文 diff、彩色消息、可折叠历史请求和原始 JSON。AINovel 不生成或上传 HTML，发送使用 5 秒上限的 best-effort 异步任务，不阻塞产品完成。写入接口要求 `Authorization: Bearer <access_token>` 与 `X-App-Id: ai_novel`；shared dev 的全部 GET 复用 Admin 认证，本机 local/test 可直接查看。所有这些路由在 online / production 或非 local/dev host 都返回 `404`：代码可随 Zook 发布，但线上既不接收 trace、也不写文件、更不暴露 Console。
27. `POST /api/v1/ai_novel/ai-output-reports` 支持 `chat_message` 与 `chapter_revision`；举报接收以 `submissionId`、target、分类、scene 和非空原文为最小必需信息，`messageId` / `sessionId` / 章节定位等相关元数据只用于尽力关联，缺失时不拒绝举报。`contentHash` 由服务端按实际收到的原文统一计算；章节 `chapterId` 为零基，第一章可传 `0`。合规举报入口不做会拒绝有效举报的同步频率限制；滥用识别和处置应在受理后异步完成。服务端只在受限 Admin detail 接口解密举报原文，普通列表、日志和 audit payload 不包含原文。`POST /api/v1/ai_novel/ai-output-reactions` 当前只接受章节 revision 的 `like`，并使用相同的零基 `chapterId`。
28. 客户端日志回捞现在使用轻量 claim 模式：先调 `GET /api/v1/logs/policy`，再用 `X-Did` 调 `GET /api/v1/logs/pull-task` 领取任务；有日志时用 `POST /api/v1/logs/upload` 并带 `X-Log-Claim-Token` 上传，无日志时用 `POST /api/v1/logs/tasks/{taskId}/ack` 回执 `no_data`。后端实现细节见 [docs/client-log-remote-pull-backend.md](docs/client-log-remote-pull-backend.md)。
29. 服务端不再把上传日志逐行落库；上传成功后会把解密解压后的 `.ndjson` 文件直接存到本地，并在 admin 的 `Remote Log Pull` 页面里提供”查看日志 / 下载原始文件”。日志浏览解析发生在前端，不做服务端分页。

30. AINovel chat completion 的解密 inner body 可选传 `agentProtocol = "pi-v1"`。该协议在保持同一 endpoint、加密 envelope 与 SSE event shape 的前提下启用按需上下文：Zook 不把 raw `context` 串行化进 system prompt 或 user message；AINovel Pi Agent 通过真实 read tool 获取 Meta、Contract、MainLine、Draft 与其他当前状态。未传字段的旧客户端保持旧 context 组装；未知值返回 `400 REQ_INVALID_BODY`。
30. 如果客户端在本地重试超过阈值后仍然上传失败，可以调用 `POST /api/v1/logs/tasks/{taskId}/fail` 主动把任务标记为 `FAILED`，并附带失败原因，方便 admin 排障。
31. admin 当前还提供 `Remote Log Pull` 的独立日志详情页：任务列表只展示摘要，点”查看日志”后进入详情页查看任务摘要、文件摘要和本地解析后的日志表格。
32. `/telemetry/ga4` 与 `/telemetry/sentry/api/{projectId}/envelope/` 是
    provider wire-format 透明网关，不使用 `/api/v1` 业务响应 envelope，也不要求
    Bearer token。服务端只接受固定 GA4 destination 与固定 Sentry
    project/public key/origin，不接受客户端指定上游。请求体、GA4 secret、Sentry
    public key 均不写日志；详细配置与边界见
    `deploy_configs/*.env.example` 和 `src/modules/telemetry/`。Sentry event ID
    响应与限流 header 会透传；Sentry Envelope 支持原生 minidump 附件，最大
    8 MiB，接收与上游期限各 30 秒；GA4 的体积与超时限制保持不变。`X-Forwarded-For` 只在直接连接来自 loopback 或
    `ZOOK_TRUSTED_PROXY_IPS` 明确列出的代理时参与每 IP 限流。

### 7.1 Registration and session recovery guarantees

- Fixed email test codes require explicit `APP_ENV=local` with `NODE_ENV` other than `production`. Missing or loopback client addresses do not enable test login.
- Email and SMS code endpoints reserve verification state and limits in a short transaction, then contact the provider outside that transaction. Email provider requests time out after 10 seconds. A late failed send cannot erase a newer challenge.
- New-user registration rolls back the identity and membership if session persistence fails. The registration code remains available for retry until successfully consumed or expired.
- Refresh validates account access before atomically committing the replacement token and indexes. Transient failures before commit allow retrying the original token. Explicit account-region denials still revoke the denied device refresh chain. Concurrent refresh has one winner; the successfully replaced token returns `AUTH_REFRESH_TOKEN_REVOKED`.
- Setting, changing, or resetting the shared password invalidates prior access and refresh tokens across all apps and issues a new session for the current app. Ordinary `logout(scope=all)` and app-account deletion retain their app-only scope.


## 8. BodyLog API

BodyLog 固定使用 `appId = "bodylog"`。登录和注册复用平台邮箱验证码接口：

```text
POST /api/v1/auth/login/email-code
POST /api/v1/auth/login/email
```

请求体中的 `appId` 必须为 `bodylog`。所有 `/api/v1/bodylog/*` 接口必须携带 BodyLog Bearer token；如传
`X-App-Id`，其值也必须为 `bodylog`。

| 方法 | Path | 请求体 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/v1/bodylog/profile` | 无 | 首次读取会创建未完成资料 |
| `PUT` | `/api/v1/bodylog/profile` | `{ "nickname": "薄荷同行者", "avatarKey": "mint_runner" }` | 完成或更新资料 |
| `GET` / `POST` | `/api/v1/bodylog/friend-requests` | POST: `{ "targetUserId": "user_456" }` | 查询待处理申请或发起好友申请 |
| `POST` | `/api/v1/bodylog/friend-requests/{requestId}/{accept\|reject}` | 无 | 接受或拒绝收到的好友申请 |
| `GET` / `DELETE` | `/api/v1/bodylog/friends[/{friendUserId}]` | 无 | 查询或删除好友 |
| `GET` / `POST` / `DELETE` | `/api/v1/bodylog/blocks[/{targetUserId}]` | POST: `{ "targetUserId": "user_456" }` | 查询、拉黑或解除拉黑 |
| `POST` | `/api/v1/bodylog/reports` | `{ "targetUserId": "user_456", "reason": "offensive_profile" }` | 使用固定原因举报用户 |
| `GET` | `/api/v1/bodylog/leaderboards/current/snapshot` | Header `X-Time-Zone` | 当前用户已冻结的参赛习惯、时区和 joined 状态；未参赛 habits 为空 |
| `POST` | `/api/v1/bodylog/leaderboards/current/join` | 当前周、时区与 1–5 个习惯快照 | 加入当前周排行榜 |
| `POST` | `/api/v1/bodylog/leaderboards/current/aggregate` | 周标识、日期与完成 habit id | 上报由服务端计分的每日聚合 |
| `DELETE` | `/api/v1/bodylog/leaderboards/current/membership` | `{ "timezone": "Asia/Shanghai" }` | 退出当前周排行榜 |
| `GET` | `/api/v1/bodylog/leaderboards/current/{public\|friends}` | Header `X-Time-Zone` | 获取公开榜或好友榜 |
| `GET` / `POST` | `/api/v1/bodylog/invitations` | POST: `{ "installId": "...", "intent"?: "general\|buddy\|group" }` | 查询邀请奖励状态或创建 14 天邀请；`intent` 缺省 `general`，决定分享链接路径 `/i/`、`/b/`、`/g/` |
| `POST` | `/api/v1/bodylog/invitations/attribute` | `{ "token": "...", "installId": "..." }` | 绑定邀请归因，禁止自己邀请和同设备归因 |
| `POST` | `/api/v1/bodylog/invitations/progress` | 当天日期与时区 | 记录邀请资格进度 |
| `GET` / `POST` | `/api/v1/bodylog/challenges` | POST: 主题、1–7 个好友和时区 | 查询或创建挑战 |
| `GET` | `/api/v1/bodylog/challenges/{challengeId}` | 无 | 获取可见挑战详情 |
| `POST` | `/api/v1/bodylog/challenges/{challengeId}/respond` | `{ "action": "accept" }` | 接受或拒绝挑战 |
| `POST` | `/api/v1/bodylog/challenges/{challengeId}/progress` | 当天日期、完成状态和时区 | 更新挑战进度 |
| `GET` | `/api/v1/bodylog/public/config` | 无（匿名） | BodyLog 专属公开配置；响应为功能开关映射（见下文），不走通用 `admin.delivery_config` 模板 |
| `POST` | `/api/v1/bodylog/buddies` | `{ "partnerUserId": "...", "sharedHabitIds": [...] }` | 发起搭子配对 |
| `GET` | `/api/v1/bodylog/buddies` | 无 | 查询我的搭子列表 |
| `GET` | `/api/v1/bodylog/buddies/{pairId}` | 无 | 搭子详情（连续天数、层级、活动） |
| `POST` | `/api/v1/bodylog/buddies/{pairId}/accept` | 无 | 接受配对邀请 |
| `POST` | `/api/v1/bodylog/buddies/{pairId}/dissolve` | 无 | 解除搭子关系 |
| `POST` | `/api/v1/bodylog/buddies/encourage` | `{ "pairId": "...", "emoji": "...", "isSameAction"?, "targetHabitId"? }` | 发送鼓励动作 |
| `POST` | `/api/v1/bodylog/buddies/checkin` | `{ "habitId": "...", "count"?: 1, "eventId"?: "local-log-id", "occurredAt"?: "ISO timestamp" }` | 记录搭子打卡同步 |
| `POST` | `/api/v1/bodylog/groups` | `{ "name": "...", "icon"?, "sharedHabitIds": [...], "completionRule"?: "all\|majority", "maxMembers"? }` | 创建打卡小组 |
| `GET` | `/api/v1/bodylog/groups` | 无 | 查询我所在的小组 |
| `GET` | `/api/v1/bodylog/groups/{groupId}` | 无 | 小组详情与成员状态；返回含 `isOwner`/`isAdmin` 权限标记，`invitationToken` 仅组长/管理员可见 |
| `POST` | `/api/v1/bodylog/groups/{groupId}/invite` | `{ "userId": "..." }` | 邀请成员加入小组 |
| `POST` | `/api/v1/bodylog/groups/{groupId}/accept` | `{ "token": "..." }` | 接受小组邀请 |
| `POST` | `/api/v1/bodylog/groups/{groupId}/leave` | 无 | 退出小组 |
| `POST` | `/api/v1/bodylog/groups/{groupId}/checkin` | `{ "habitId": "...", "count"? }` | 小组打卡 |
| `GET` | `/api/v1/bodylog/groups/{groupId}/leaderboard` | 无 | 小组排行榜（成员周统计与排名） |
| `POST` | `/api/v1/bodylog/groups/{groupId}/members/remove` | `{ "userId": "..." }` | 组长/管理员移除成员（组长可移除任意 member/admin，admin 仅可移除 member，不能移除 leader） |
| `POST` | `/api/v1/bodylog/groups/{groupId}/transfer` | `{ "userId": "..." }` | 组长转让（仅现任 leader；原组长降为 admin，新组长保持 active） |
| `POST` | `/api/v1/bodylog/seven-day-plan/enroll` | `{ "timeZone"?: "Asia/Shanghai" }` | 报名 7 天成长计划；新计划每天一条本地目标任务（需 growth 功能开关） |
| `GET` | `/api/v1/bodylog/subscription/status` | 无 | 云端有效权益 `{tier, expiresAt, autoRenew}`，无有效权益返回 free/null/false |
| `POST` | `/api/v1/bodylog/subscription/purchases` | iOS `{platform:"ios", productId, signedTransaction}`；Android `{platform:"android", productId, purchaseToken}` | 服务端验签并同步云端权益；同一商店交易不能绑定到其他 BodyLog 账号 |
| `GET` | `/api/v1/bodylog/seven-day-plan/latest` | 无 | 最近一次计划（含 completed）；支持重启后继续领奖，无计划为 null |
| `GET` | `/api/v1/bodylog/seven-day-plan/active` | 无 | 查询进行中的计划，无则返回 `null` |
| `GET` | `/api/v1/bodylog/seven-day-plan/{planId}` | 无 | 计划详情 |
| `GET` | `/api/v1/bodylog/seven-day-plan/{planId}/missions` | 无 | 计划任务列表 |
| `POST` | `/api/v1/bodylog/seven-day-plan/{planId}/daily-aggregate` | 日期、时区、达标目标数、适用目标数、定义版本和 eventId | 覆盖提交某本地日期汇总并自动重算当日任务 |
| `POST` | `/api/v1/bodylog/seven-day-plan/{planId}/missions/{missionId}/complete` | 无 | 兼容旧客户端的废弃路由；始终返回 `409 BODYLOG_GROWTH_LOCAL_EVIDENCE_REQUIRED`，不会手动完成任务 |
| `GET` | `/api/v1/bodylog/seven-day-plan/{planId}/rewards` | 无 | 计划奖励列表 |
| `POST` | `/api/v1/bodylog/seven-day-plan/{planId}/rewards/{rewardId}/claim` | 无 | 领取奖励 |
| `GET` | `/api/v1/bodylog/notification-preferences` | 无 | 查询通知偏好 |
| `PUT` | `/api/v1/bodylog/notification-preferences` | `{ "enabledCategories"?, "quietHours"?, "mergeRequests"?, "leaderboardRankPush"?, "marketingConsent"? }` | 更新通知偏好 |
| `POST` | `/api/v1/bodylog/push-devices` | `{ "deviceToken": "...", "platform": "ios\|android", "name"?: "..." }` | 注册推送设备 |
| `GET` | `/api/v1/bodylog/push-devices` | 无 | 列出推送设备 |
| `DELETE` | `/api/v1/bodylog/push-devices/{deviceId}` | 无 | 移除推送设备 |

BodyLog 新增接口约定：

- `GET /api/v1/bodylog/public/config` 匿名返回 `accountSocial`、`friends`、`competition`、`challengeCreation`、`growth` 五个布尔开关。客户端可接受 `{ code, data }` 信封；缺失/无效的开关按关闭处理。远程配置缓存超过 24 小时后不再授权远程域。
- 服务端在认证后逐域检查开关：profile/好友/邀请/搭子/小组/社交通知设备路由需 `accountSocial`；好友请求、好友、屏蔽和举报还需 `friends`；挑战与排行榜需 `competition`；仅创建挑战额外要求 `challengeCreation`；所有七日计划路由需 `growth`。开关关闭或记录缺失统一返回 `404 BODYLOG_FEATURE_DISABLED`。逐路由列表同步记录在 BodyLog OpenAPI 的 `x-bodylog-feature-gates` 扩展中。
- 关闭这些远程路由不会影响 iOS 本地习惯日志、健康提醒或 Watch 快速打卡；客户端 DEBUG 构建也遵循远程开关（仅显式 `-BodyLogGrowthFixture` 可展示本地成长 fixture）。

- 新客户端在 `/buddies/checkin` 同时传 `eventId` 与 `occurredAt`。同一账号、同一配对、同一事件重复发送不增加活动或重复入队通知；改变习惯、次数或时间后复用事件 ID 返回 409 `BODYLOG_EVENT_CONFLICT`。缺一个字段、非法 ID/时间或超过服务器时间 5 分钟的未来时间返回 400。旧版不带这两个字段仍按原有非幂等方式处理。
- `occurredAt` 使用带时区的 ISO 8601 时间；服务端按 UTC 归属活动日期。早于关系接受时间的本地记录不进入新关系；历史补报不会重新结算已结算的搭子日期。客户端只上传用户明确共享的非私密习惯。
- `/leaderboards/current/snapshot` 只返回当前认证用户的目标快照；客户端使用其中的时区、habitId 和 scheduledDates 生成每日完整聚合。聚合为覆盖更新，空数组可反映撤销；它不是多设备日志合并协议。
- `/subscription/status` 使用搭子/小组额度判断的同一份服务端权益，不接受客户端 premium 布尔值。购买成功或恢复购买后，客户端应将 StoreKit 2 JWS / Google Play purchase token 提交到 `POST /subscription/purchases`，再读取该状态接口。无效凭证返回 `400 BODYLOG_PURCHASE_INVALID`，已绑定其他账号返回 `409 BODYLOG_PURCHASE_ALREADY_CLAIMED`，商店验签配置缺失返回 `503 BODYLOG_PURCHASE_VERIFICATION_UNAVAILABLE`。
- BodyLog 推送从自己的设备表取 token，应用当前通知类别设置；`buddy_invite` 归 `friendRequest`，等级奖励归 `rewardArrived`，其他搭子动态归 `activity`。现有 quietHours 不含时区字段，按 UTC 小时判断；静默窗口内跳过本条通知。分发失败会标记 FAILED 并抛给任务队列重试。部署配置见 `docs/bodylog-client-cloud-integration.md`。


- 创建搭子返回 `{ pair, invitationUrl }`；仅被邀请者可接受，发起者不能代替对方接受。邀请接受时重新检查拉黑及双方额度。邀请 14 天后过期，不再占用额度，可重新发送；缺少发起者记录的历史邀请也需重新发送。
- 创建小组返回 `{ group, invitationUrl }`；详情返回 `{ group, members, recentActivities, weeklyRecords }`，每日记录的 `completionRate` 为 0–100 的百分数。
- 直接配对/小组链接分别为 `/b/{pairId}?token=...` 和 `/g/{groupId}?token=...`；小组接受请求从链接提取 groupId 和 token。小组共享链接有效期为创建后 7 天；定向邀请链接随通知 `data.invitation_url` 发送。`POST groups/{groupId}/invite` 返回 `{ invited: true }`。邀请归因接口生成的 `/i/{token}`、`/b/{token}`、`/g/{token}` 仍由归因接口消费。
- 小组仅活跃组长/管理员可邀请；离组组长的权限立即失效，组长转让持久化。打卡仅接受小组共同习惯和正整数 count。
- 全部 `seven-day-plan/*` 接口受 `growth` 开关控制，关闭时返回 `404 BODYLOG_FEATURE_DISABLED`。新计划按版本 1 生成 7 条 `localGoal` 日任务；每天至少达成一个明确次数/时长目标后由服务端自动完成。日汇总按账号/日期覆盖保存；同一请求重试幂等，撤销或改目标后的新汇总可重算进度。直接手动完成返回 `409 BODYLOG_GROWTH_LOCAL_EVIDENCE_REQUIRED`。奖励只能在计划完成后领取；领取奖励后锁定计划汇总，避免已发权益与回退状态冲突。
- 注册推送设备的 `name` 可省略；同一设备 token 被新账号注册后转移归属，旧账号列表不再显示该设备。
- 注销 BodyLog app 账号会清理成长计划、通知偏好、设备、订阅、搭子关系与所拥有的小组；其他小组中的个人成员和活动记录同时清理。共享 Zook 用户及其他产品数据保留。

Profile 成功响应的 `data`：

```json
{
  "userId": "user_123",
  "nickname": "薄荷同行者",
  "avatarKey": "mint_runner",
  "profileCompleted": true,
  "createdAt": "2026-07-28T00:00:00.000Z",
  "updatedAt": "2026-07-28T00:00:00.000Z"
}
```

昵称去除首尾空白后必须为 2–20 个 Unicode 字符。头像仅支持 `mint_runner`、`blue_drop`、
`orange_sun`、`purple_moon`。校验失败分别返回 `BODYLOG_NICKNAME_INVALID` 或
`BODYLOG_AVATAR_INVALID`；内容安全拦截返回 `422 BODYLOG_PROFILE_UNSAFE`。调用
`POST /api/v1/users/me/delete` 删除 BodyLog app 账号时会删除这份服务端资料，但不会删除共享
Zook 用户或其他 app 数据。

BodyLog 的完整请求、响应结构与枚举以
`api-contracts/openapi/bodylog/api.yaml` 为准。排行榜分数、邀请资格和挑战排名均由
服务端计算；客户端不得提交或覆盖最终分数。好友、邀请和挑战接口会共同执行拉黑隔离规则。

## 9. FrogSleep API

FrogSleep 是 Zook 的 app-scoped 产品，固定 app id 为：

```text
frogsleep
```

FrogSleep API 统一使用产品作用域前缀 `/api/v1/frogsleep/*`，对应 OpenAPI 合同位于 `api-contracts/openapi/frogsleep/api.yaml`，并同步生成到 `src/generated/openapi/public-contracts.generated.ts`。这些接口内部仍使用 Zook 共享账号、共享 Bearer token、app membership、通知队列和 worker。客户端不需要在 `/api/v1/frogsleep/auth/*` 公共接口里传 `appId`；服务端会自动按 `frogsleep` 处理。受保护接口必须使用 FrogSleep token，并要求当前用户仍是 active FrogSleep member；其他 app token 会返回 `403 AUTH_APP_SCOPE_MISMATCH`，已删除或封禁的 FrogSleep membership 会返回对应 app member 错误。`/v1/*` 不属于 FrogSleep 外部 API；客户端必须使用本文档和 OpenAPI 中的 canonical path。

FrogSleep 已作为 dev / online 部署槽的线上联调产品开放。`DEPLOY_SLOT=dev` 或 `DEPLOY_SLOT=online` 时会默认 seed `frogsleep` app 并分发 FrogSleep 路由；其他默认 runtime 仍保持关闭，避免影响未发布产品面。需要显式覆盖时可使用 `FROGSLEEP_ENABLED=true` / `FROGSLEEP_ENABLED=false`，测试仍可通过选项 `frogsleepEnabled` 控制。本地 iOS 联调启动 Zook 时可使用：

```bash
FROGSLEEP_ENABLED=true npm run dev
```

搭子成长能力按阶段独立灰度，默认均关闭：

```bash
FROGSLEEP_BUDDY_INBOX_ENABLED=true
FROGSLEEP_BUDDY_EXPLICIT_CONSENT_ENABLED=true
FROGSLEEP_BUDDY_GROWTH_HUB_ENABLED=true
FROGSLEEP_BUDDY_INTERACTIONS_ENABLED=true
FROGSLEEP_BUDDY_GOALS_REPORTS_ENABLED=true
FROGSLEEP_BUDDY_PUSH_ENABLED=true
FROGSLEEP_BUDDY_GROUP_ENABLED=true
```

这些开关分别控制邀请收件箱、邀请显式同意、搭子成长主页、结构化互动、共同目标/周报、Push 投递和 2-5 人群组搭子。客户端可逐项灰度；服务端关闭某项能力时不得通过旧链接绕过鉴权或显式接受规则。

FrogSleep 成功响应在迁移期采用双兼容格式：保留 Zook 标准响应包 `code + message + data + requestId`，同时把对象型 `data` 字段复制到响应根部，方便仍按 Go 后端 raw JSON 解码的 Sleep 客户端读取 `access_token`、`refresh_token`、`user_id`、`device`、`status`、`relationship_id`、`session_id`、`summary`、`recap`、`moments` 等字段。错误响应仍使用 Zook 统一错误码；常见错误包括：请求体缺字段返回 `400 REQ_INVALID_BODY`；未带 Bearer token 返回 `401 AUTH_BEARER_REQUIRED`；token 非法或过期返回 `401 AUTH_INVALID_TOKEN`；非 FrogSleep app token 访问 `/api/v1/frogsleep/*` 保护接口返回 `403 AUTH_APP_SCOPE_MISMATCH`；重复关系、重复邮箱等业务冲突返回 `409`。

对象型详情接口会同时返回根对象和嵌套对象。例如 `/api/v1/frogsleep/sleep-buddy/shared-summaries/latest` 同时包含根部 `session_id` 和 `summary.session_id`，并在 `data.summary.session_id` 下保留 Zook envelope 读法。列表接口使用根部容器字段，例如 `invites` / `pending_invites`、`sessions`、`achievements`、`candidates`、`messages`、`moments`、`sleep_reports`；客户端不应假设这些列表接口返回裸数组。业务 payload 避免使用顶层 `data` 字段，以免覆盖 Zook envelope。

### 9.1 FrogSleep Auth / Me / Device

| 方法 | Path | 说明 |
| ---- | ---- | ---- |
| `POST` | `/api/v1/frogsleep/auth/email/send-code` | 发送邮箱验证码 |
| `POST` | `/api/v1/frogsleep/auth/email/auth-code` | 发送邮箱验证码，兼容旧命名 |
| `POST` | `/api/v1/frogsleep/auth/email/change-code` | 已登录用户发送共享账号 email 变更验证码 |
| `POST` | `/api/v1/frogsleep/auth/email/login` | 邮箱验证码登录 |
| `POST` | `/api/v1/frogsleep/auth/email/complete` | 邮箱验证码登录，兼容旧命名 |
| `POST` | `/api/v1/frogsleep/auth/email/verify` | 邮箱验证码登录，兼容旧命名 |
| `POST` | `/api/v1/frogsleep/auth/email/register` | 无验证码时发送注册验证码；带验证码时邮箱 + 密码注册 |
| `POST` | `/api/v1/frogsleep/auth/password/register` | 无验证码时发送注册验证码；带验证码时邮箱 + 密码注册 |
| `POST` | `/api/v1/frogsleep/auth/password/login` | 密码登录 |
| `POST` | `/api/v1/frogsleep/auth/password/reset/request` | 发送重置密码验证码 |
| `POST` | `/api/v1/frogsleep/auth/password/reset/confirm` | 使用验证码重置密码 |
| `POST` | `/api/v1/frogsleep/auth/password/change` | 已登录用户修改密码 |
| `POST` | `/api/v1/frogsleep/auth/token/refresh` | 刷新 token |
| `POST` | `/api/v1/frogsleep/auth/logout` | 登出 |
| `GET` | `/api/v1/frogsleep/me` | 当前用户 |
| `DELETE` | `/api/v1/frogsleep/me/account` | 删除当前 FrogSleep app 账号；保留共享 Zook 用户和其他 app membership |
| `POST` | `/api/v1/frogsleep/auth/email/bind` | 使用新邮箱验证码修改当前共享账号 email |
| `POST` | `/api/v1/frogsleep/auth/email/change` | 使用新邮箱验证码修改当前共享账号 email |
| `POST` | `/api/v1/frogsleep/devices` | 注册 / 更新设备 push token |
| `DELETE` | `/api/v1/frogsleep/devices/{deviceId}` | 删除当前用户设备 |

密码登录请求示例：

```json
{
  "identifier": "alice@example.com",
  "password": "Password1234"
}
```

兼容 alias：

1. 密码登录账号字段支持 `identifier`、`account`、`email`。
2. 邮箱验证码字段支持 `code`、`email_code`、`emailCode`。
3. 邮箱验证 / 密码重置确认支持 `verification_id`、`verificationId` 作为兼容字段别名。
4. 密码重置确认的新密码字段支持 `new_password`、`newPassword`、`password`。

`/api/v1/frogsleep/auth/email/register` 和 `/api/v1/frogsleep/auth/password/register` 如果未传验证码，会发送注册验证码并返回 `accepted`、`verification_id`、`expires_at` 等字段；如果同时传 `email`、`password` 和验证码字段，会完成注册并签发 FrogSleep session。`/api/v1/frogsleep/auth/password/reset/confirm` 成功后同样返回兼容 token 响应，客户端应保存新的 `access_token` / `refresh_token` 会话。`/api/v1/frogsleep/auth/password/change` 修改的是共享 Zook 账号密码，同一账号在 ai_novel 或其他 app 的密码登录也会使用新密码。

`/api/v1/frogsleep/auth/email/bind` 和 `/api/v1/frogsleep/auth/email/change` 会修改共享 Zook 用户的 email；请求前必须在已登录状态下先对目标新邮箱调用 `/api/v1/frogsleep/auth/email/change-code`，然后提交 `{ "email": "new@example.com", "code": "123456" }`，验证码字段同样支持 `code`、`email_code`、`emailCode`。登录验证码 `/api/v1/frogsleep/auth/email/send-code` / `/api/v1/frogsleep/auth/email/auth-code` 不能用于修改共享账号 email；未验证的新邮箱不会写入共享账号。`DELETE /api/v1/frogsleep/me/account` 不需要请求体，会删除当前 FrogSleep app 账号：将当前用户的 FrogSleep membership 标记为 deleted，撤销 FrogSleep app session，并清理 FrogSleep app-scoped 设备和业务数据；它不会删除共享 Zook 用户，也不会删除同一用户在 ai_novel 或其他 app 的 membership 与业务数据。

兼容 token 响应示例。客户端既可以读根部字段，也可以读 `data`：

```json
{
  "code": "SUCCESS",
  "message": "OK",
  "requestId": "req_xxx",
  "access_token": "...",
  "access_token_expires_at": "2026-06-24T10:00:00.000Z",
  "expires_in": 900,
  "refresh_token": "...",
  "refresh_token_expires_at": "2026-08-23T10:00:00.000Z",
  "user_id": "user_alice",
  "app_id": "frogsleep",
  "user": {
    "id": "user_alice",
    "name": "alice",
    "email": "alice@example.com",
    "phone": null,
    "avatarUrl": null,
    "hasPassword": true
  },
  "data": {
    "access_token": "...",
    "access_token_expires_at": "2026-06-24T10:00:00.000Z",
    "expires_in": 900,
    "refresh_token": "...",
    "refresh_token_expires_at": "2026-08-23T10:00:00.000Z",
    "user_id": "user_alice",
    "app_id": "frogsleep",
    "user": {
      "id": "user_alice",
      "name": "alice",
      "email": "alice@example.com",
      "phone": null,
      "avatarUrl": null,
      "hasPassword": true
    }
  }
}
```

`GET /api/v1/frogsleep/me` 会返回根部和 `data` 下的 `app_id`、`user_id`、`verified_email`、`display_name`、`email_verified`、`user`。`display_name` 是响应兼容字段；专注搭子匹配资料里的 `display_name` 存在 FrogSleep app-scoped profile 中，不会写入共享用户资料。`POST /api/v1/frogsleep/auth/logout` 返回 `{ "status": "ok", "revoked": n }` 兼容字段。`DELETE /api/v1/frogsleep/me/account` 返回 `{ "status": "ok", "deleted": true, "revoked": n, "revokedSessions": n }`，删除当前 FrogSleep app 账号并清理 FrogSleep app-scoped runtime data，但保留共享用户和其他 app 数据。设备注册返回根部和 `data.device`；设备删除返回根部 `status: "deleted"`、`deleted`、`device`。

设备注册请求示例：

```json
{
  "platform": "ios",
  "push_token": "apns-or-fcm-token",
  "app_version": "1.0.0",
  "timezone": "Asia/Shanghai"
}
```

### 9.2 FrogSleep 睡眠搭子

| 方法 | Path | 说明 |
| ---- | ---- | ---- |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites` | 创建睡眠搭子邀请 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/invites/preview` | 按 `token` 或 `code` 预览邀请，不接受邀请 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/invites/pending` | 待处理邀请 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites/accept-code` | 用 code 接受邀请 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites/accept-token` | 用 token 接受邀请 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites/{inviteId}/accept` | 用 invite id 接受邀请 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites/{inviteId}/decline` | 拒绝邀请 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/invites/{inviteId}/cancel` | 取消邀请 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/relationships/current` | 当前睡眠搭子关系 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/pause` | 暂停关系 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/resume` | 恢复关系 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/revoke` | 解除关系 |
| `PATCH` | `/api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/preferences` | 更新当前用户守护偏好 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/guardianship/status` | 共同守护状态快照 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/shared-sessions` | 创建共同守护 session |
| `GET` | `/api/v1/frogsleep/sleep-buddy/shared-sessions/active` | 当前活跃共同守护 session |
| `POST` | `/api/v1/frogsleep/sleep-buddy/shared-sessions/{sessionId}/accept` | 接受共同守护 session |
| `POST` | `/api/v1/frogsleep/sleep-buddy/shared-sessions/{sessionId}/events` | 上报共同守护事件 |
| `POST` | `/api/v1/frogsleep/sleep-buddy/shared-sessions/{sessionId}/pause-tonight` | 今晚暂停 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/shared-summaries/latest` | 最新个人总结 |
| `GET` | `/api/v1/frogsleep/sleep-buddy/shared-recaps/latest` | 最新共同 recap |

邀请请求示例：

```json
{
  "invitee": "bob@example.com",
  "role": "guardian",
  "custom_label": "今晚互相监督"
}
```

邀请响应包含 canonical 字段和 rollout alias。客户端应优先读取 `invite_id`、`invite_code`、`invite_token`、`invite_link`、`invitee_email_snapshot`、`status`、`expires_at`；迁移期仍保留 `id`、`code`、`token`、`share_link` 等旧字段。用 code、token 或 invite id 接受睡眠搭子邀请时，Zook 会校验当前 FrogSleep Bearer token 对应用户的已验证邮箱与 `invitee_email_snapshot` 一致；不一致返回 `403 AUTH_APP_SCOPE_MISMATCH` 且不会创建关系。取消邀请仅邀请发起人可调用；拒绝邀请仅指定 invitee 或邮箱快照匹配的登录用户可调用。无指定目标的公开/纸条邀请不能被任意登录用户 decline，应由发起人 cancel。

`GET /api/v1/frogsleep/sleep-buddy/invites/preview?token=...` 或 `?code=...` 需要 FrogSleep Bearer 鉴权，只用于登录后恢复邀请上下文，不会创建关系、不会消耗邀请。响应包含 `invite.domain = "sleep"`、`invite_id`、`raw_invite_id`、`status`、`inviter_user_id`、`invitee_user_id`、`viewer_can_accept`、`accept_method`、`expires_at`、`share_title`、`share_subtitle`。接受成功后，关系响应会带回 `source_invite_id`、`accept_source`、`accepted_at`；邀请内部会记录 `accepted_by_user_id`，便于统计邀请转化。

邀请决定更新使用严格递增的持久化逻辑时间，已读时间追平最新决定；同毫秒操作或设备时钟回退不会吞掉新的未读状态，相同状态和版本的幂等重放保持已读。

同一对用户已有 active/paused 的睡眠或专注关系时，重复组合邀请的对应领域只读显示已连接，复用原关系 ID；此规则同时覆盖旧聚合 `/accept` 与新逐域接受产生的关系。不会新建关系、占用新 slot 或扩大任一方授权；canonical 撤销记录仍覆盖旧关系事实。

睡眠搭子关系状态机为 `active -> paused -> active`，`active|paused -> revoked`；`revoked` 是终态，不能恢复、暂停或创建新的共同守护 session。`POST /api/v1/frogsleep/sleep-buddy/shared-sessions` 可传 `joint_activity_id`（兼容别名 `jointActivityId`），将已接受并开始的 `tonight_together` 活动固定到同一个共享会话；双方跨午夜、跨时区加入、并发重试以及活动完成后的恢复均返回原会话，不再按各自 `date_anchor` 新建。活动必须属于该关系及当前参与者；错误关系/活动返回 `403`，未接受、未开始或已过期且尚无绑定会话返回 `409`。共同活动仅使用绑定会话的真实完成事实。未传活动 ID 时保留 `relationship_id + date_anchor` 的 pending/active 会话复用规则；日期键接受有效日历日期及旧 ISO 时间戳并归一为其书写日期部分（不转换为 UTC 日期），非法日期返回 `400`。

`PATCH /api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/preferences` 成功响应包含 `preferences` 和当前 `relationship`，用于 iOS 在保存守护偏好后直接刷新关系状态。请求只接受 `guard_level`、`visibility_scope`、`mute_for_tonight`、`allow_morning_summary_push`、`allow_recovery_nudges`；未知字段或类型不匹配返回 `400 REQ_INVALID_BODY`。共同守护 session 响应包含 Zook canonical 字段 `session_id`、`relationship_id`、`status`、`participant_states`、`starts_at`、`ends_at`，并额外保留 iOS 兼容字段 `shared_session_id`、`initiator_user_id`、`invite_status`、`date_anchor`、`initiator_state`、`partner_state`、`started_at`、`ended_at`；其中 `initiator_state` / `partner_state` 会把后端内部 `pending` 映射为 iOS 已有枚举 `invited`。

共同守护事件请求示例：

```json
{
  "event_type": "morning_completed",
  "occurred_at": "2026-06-24T07:30:00.000Z",
  "metadata": {
    "score": 88
  }
}
```

共同守护事件 `event_type` 支持 `sleep_started`、`ritual_completed`、`interrupted`、`returned`、`paused_tonight`、`morning_completed`。未知事件、非法 `occurred_at` 或不可见 session 返回 `400/403`，不会写入事件。`morning_completed` 与 `paused_tonight` 会生成基于共同守护事件的 summary/recap。summary 保留 `completed`、`date_anchor`、`started_at`、`ended_at`、`interrupted_count`、`returned_count`、`paused_tonight`、`telemetry_level = "shared_session_events"`，并补充 iOS 可见字段 `artifact_version`、`visible_state`、`started_on_time`、`had_recovery`、`returned_after_recovery`、`completed_morning`、`headline`。recap 保留 `participant_states`、`event_types` 等字段，并补充 `artifact_version`、`combined_result_type`、`my_result_state`、`partner_result_state`、`headline`、`supporting_line`、`recommended_next_step`。这些字段来自共同守护 session 和事件，不是睡眠阶段或医疗级睡眠评分。

### 9.3 FrogSleep 专注搭子

| 方法 | Path | 说明 |
| ---- | ---- | ---- |
| `POST` | `/api/v1/frogsleep/focus-buddy/sessions` | 上报专注 session |
| `GET` | `/api/v1/frogsleep/focus-buddy/sessions` | 查询专注 session |
| `GET` | `/api/v1/frogsleep/focus-buddy/stats/week` | 最近 7 天专注统计 |
| `GET` | `/api/v1/frogsleep/focus-buddy/achievements` | 专注成就 |
| `POST` | `/api/v1/frogsleep/focus-buddy/achievements/notify` | 标记成就通知 |
| `POST` | `/api/v1/frogsleep/focus-buddy/match-profile` | 保存匹配资料 |
| `GET` | `/api/v1/frogsleep/focus-buddy/match-profile/me` | 当前匹配资料 |
| `DELETE` | `/api/v1/frogsleep/focus-buddy/match-profile` | 删除匹配资料 |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/search` | 搜索匹配候选人 |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/invite` | 邀请候选人 |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/dismiss` | 不再看见该匹配候选人 |
| `POST` | `/api/v1/frogsleep/focus-buddy/matches/{userId}/report` | 举报该匹配候选人 |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites` | 直接邀请专注搭子 |
| `GET` | `/api/v1/frogsleep/focus-buddy/invites/preview` | 按 `token` 或 `code` 预览邀请，不接受邀请 |
| `GET` | `/api/v1/frogsleep/focus-buddy/invites/pending` | 查询当前用户发出和收到的待处理专注搭子邀请 |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites/{inviteId}/decline` | 被邀请人拒绝专注搭子邀请 |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites/{inviteId}/cancel` | 邀请人取消专注搭子邀请 |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites/accept-code` | 用 code 接受专注搭子邀请 |
| `POST` | `/api/v1/frogsleep/focus-buddy/invites/accept-token` | 用 token 接受专注搭子邀请 |
| `GET` | `/api/v1/frogsleep/buddy/invitations?direction=incoming\|outgoing` | 统一查询睡眠与专注搭子收件箱/发件箱 |
| `POST` | `/api/v1/frogsleep/buddy/invitations` | 创建睡眠、专注或两者组合邀请；`domains` 为 `sleep`/`focus` 数组 |
| `POST` | `/api/v1/frogsleep/buddy/invitation-receipts` | 记录邮箱绑定的不透明邀请回执，不创建或投递正式邀请 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/{inviteId}` | 按 ID 预览统一搭子邀请，不消费邀请 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/preview` | 按 `invitation_id`、`token`、`code` 或 `notification_id` 预览邀请，不消费邀请 |
| `GET` | `/api/v1/frogsleep/buddy/safety-baseline` | 获取版本化安全基线；要求 FrogSleep Bearer 鉴权，独立于普通搭子增长能力开关 |
| `GET` | `/api/v1/frogsleep/buddy/capabilities` | 获取版本化普通搭子命令能力；要求 FrogSleep Bearer 鉴权，不包含邀请或关系数据 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/accept` | 按 `expected_version` 显式接受邀请，要求 `idempotency_key` |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{domain}/accept` | 被邀请人按 `sleep` 或 `focus` 单独接受组合邀请中的一个领域 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{domain}/decline` | 被邀请人独立拒绝一个领域；安全命令，不受普通能力开关影响 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{domain}/cancel` | 邀请人独立取消一个领域；安全命令，不受普通能力开关影响 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/decline` | 按版本拒绝邀请，重复 idempotency key 返回同一结果 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{inviteId}/cancel` | 邀请人按版本取消邀请 |
| `GET` | `/api/v1/frogsleep/buddy/relationships/{relationshipId}/grants` | 关系参与者查询双方按方向、领域和类别拆分的分享授权 |
| `PATCH` | `/api/v1/frogsleep/buddy/relationships/{relationshipId}/grants/{grantId}` | 授权人用 `expected_version` 暂停或恢复自己的单项授权 |
| `GET` | `/api/v1/frogsleep/buddy/groups` | 查询当前用户参与或拥有的群组搭子 |
| `POST` | `/api/v1/frogsleep/buddy/groups` | 创建睡眠或专注群组搭子，创建者为 owner |
| `GET` | `/api/v1/frogsleep/buddy/groups/{groupId}` | 查询群组详情、成员和邀请 |
| `PATCH` | `/api/v1/frogsleep/buddy/groups/{groupId}` | owner 更新群组名称、描述和分享基线 |
| `GET` | `/api/v1/frogsleep/buddy/groups/{groupId}/hub` | 查询群组主页、成员 presence、近期活动和当前用户可执行动作 |
| `GET` / `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/invitations` | 查询或创建群组邀请 |
| `POST` | `/api/v1/frogsleep/buddy/groups/invitations/{invitationId}/{action}` | 群组邀请 `accept`、`decline` 或 `cancel` |
| `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/members/{userId}` | owner/moderator 移除非 owner 成员 |
| `PATCH` | `/api/v1/frogsleep/buddy/groups/{groupId}/members/{userId}/role` | owner 调整非 owner 成员角色 |
| `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/{action}` | 群组 `leave`、`pause`、`resume` 或 `dissolve` |
| `GET` | `/api/v1/frogsleep/buddy/groups/{groupId}/grants` | 查询群组成员共享基线授权视图 |

受保护的搭子数据按方向授权分类校验：`presence` 用于在线/专注状态，`daily_summary` 用于睡眠总结与联合回顾，`weekly_trend` 用于专注对比，`shared_activity` 用于共享时刻、结构化消息和共同睡眠活动。关系暂停、撤销、拉黑或对应方向授权撤销后，新读取和新互动立即拒绝。在方向授权上线前已接受的旧关系会幂等回填双向默认授权，以保持原有共享行为；新关系只使用接受预览中明示的分类。

`GET /api/v1/frogsleep/buddy/safety-baseline` 返回标准 Zook envelope，并提供 `schema_version: "1"`、`minimum_client_version: "1.0.0"`、ISO-8601 `server_time` 以及始终为 `true` 的 `safety_commands.decline`、`cancel`、`pause`、`revoke`、`block`。响应头固定为 `Cache-Control: private, max-age=300`。该接口不返回邀请、关系、授权或能力开关，且不受普通搭子增长能力开关影响；未携带 FrogSleep Bearer token 时返回现有 `401 AUTH_BEARER_REQUIRED` 错误 envelope。

`GET /api/v1/frogsleep/buddy/capabilities` 返回标准 Zook envelope，并提供 `schema_version: "1"`、`buddy_api_version: "1"`、`minimum_client_version: "1.0.0"`、最多五分钟后过期的 ISO-8601 `expires_at`，以及 `commands.create`、`accept`、`activity`、`share`、`focus_matching`、`group_buddies` 等显式布尔值。`create` 与 `accept` 仅在普通邀请收件箱和显式邀请同意能力均启用时为 `true`；`activity` 与 `share` 仅在结构化互动能力启用时为 `true`；`group_buddies` 仅在 `FROGSLEEP_BUDDY_GROUP_ENABLED=true` 时为 `true`。响应头固定为 `Cache-Control: private, max-age=300`，未携带 FrogSleep Bearer token 时返回现有 `401 AUTH_BEARER_REQUIRED` 错误 envelope。此普通能力文档不返回安全命令、邀请、关系、授权、账户或功能开关元数据；它可以全部为 `false`，而独立的 safety baseline 仍保持可用。

群组搭子接口要求 FrogSleep Bearer 鉴权并受 `group_buddies` 能力开关控制，关闭时返回未命中路由。群组 `domain` 只允许 `sleep` 或 `focus`，`group_name` 为 1-40 字符，`group_description` 最长 160 字符，`sharing_baseline` 只允许 `presence`、`daily_summary`、`weekly_trend`、`shared_activity`。每组最多 5 名 active 成员；每个 owner 最多 5 个未解散群组。群组状态为 `forming`、`active`、`paused`、`dissolved`；首个成员创建后为 `forming`，第二名成员接受邀请后进入 `active`。owner 可更新、暂停、恢复、解散和改角色；owner/moderator 可邀请或移除普通成员；owner 不能直接离开最后一个 owner 身份。常见业务错误包括 `400 BUDDY_GROUP_LIMIT`、`400 BUDDY_GROUP_FULL`、`400 BUDDY_GROUP_INVITATION_NOT_FOUND`、`400 BUDDY_GROUP_INVITATION_EXPIRED`、`403 BUDDY_GROUP_FORBIDDEN`、`403 BUDDY_GROUP_NOT_MEMBER`、`403 BUDDY_GROUP_PAUSED` 和 `409 BUDDY_GROUP_CONFLICT`。

`POST /api/v1/frogsleep/buddy/invitation-receipts` 要求 FrogSleep Bearer 鉴权和普通 `create` 能力。请求体只接受邮箱语法合法的 `email` 与非空、不重复的 `domains`（`sleep`、`focus`）；邮箱会先 `trim().toLowerCase()`，服务端仅保存其 SHA-256 小写十六进制哈希。响应为标准 envelope，`data` 只含不透明 `receipt_id`、固定 `status: "recorded"` 和七天后过期的 ISO-8601 `expires_at`。同一邀请人、规范化邮箱和领域集合重复提交会返回原回执。已注册且合格的账户会在内部绑定不可变用户 ID；未注册、本人或不合格目标会记录同形 decoy 回执。该命令不泄露账户、投递或领域信息，当前只记录邀请回执，不代表已经投递、接受、创建邀请、关系、通知、定位器或分享链接。

统一邀请的列表与预览 `status` 按 `domain_results` 的有效状态聚合：只要仍有待处理领域即为 `pending`，全部接受后为 `accepted`，客户端不应继续对已处理领域展示接受按钮。同一对用户在某领域已有 active/paused 关系时，新邀请该领域返回只读 `accepted`、既有 `relationship_id` 和空 `viewer_actions`；不重复创建子邀请或关系，不重置既有授权，其它领域仍可独立操作。过期旧关系的原 decision 不会借用新关系恢复。

邀请列表 `unread` 由当前查看者的持久化阅读时间与邀请/逐域决定更新时间比较生成。按 ID、code 或 token 成功预览后会标记当前查看者已读；随后产生的新决定会重新变为未读。发起者创建邀请时视为已读，另一方初次查看前为未读。预览只更新阅读状态，不接受、拒绝或取消邀请。

`POST /api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{domain}/accept` 要求 FrogSleep Bearer 鉴权和普通 `accept` 能力，`domain` 仅支持 `sleep`、`focus`。请求体必须包含 JSON number 类型的正整数 `expected_version` 和非空 `idempotency_key`；字符串或布尔型版本不会被转换。调用者必须是邀请绑定的收件用户，或当前邮箱与未认领邀请目标匹配的用户，且该领域必须属于邀请；错误账户或不存在的邀请统一返回 `404 REQ_ROUTE_NOT_FOUND`。成功只接受指定领域，在一个事务中创建该领域关系、占用双方领域 slot、递增该领域 decision 版本，并向邀请人写入一条去重 outbox 事件；同步该领域兼容子邀请的终态，保留另一领域及既有关系，不隐式开启任何分享授权。单域关系建立时在同一事务内初始化双方各四类、共八条 `revoked` grant；不会沿用旧关系的自动补授逻辑。随后可通过该 `relationship_id` 查询 grants，各用户仅可 PATCH 自己作为 grantor 的记录；授权失败只重试 grant 更新，不重新接受另一个域。Bundle 预览的 `domain_results` 按实际领域 decision 返回 `status`、`decision_version` 和匹配该次接受的 `relationship_id`，不能使用 Bundle 总版本代替领域 decision 版本。旧领域关系已不可用时返回空关系 ID 和 `BUDDY_RELATIONSHIP_UNAVAILABLE`，不会从新 slot 恢复旧关系。

`POST /api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{domain}/decline` 与 `/cancel` 是始终可用的安全命令：均要求 FrogSleep Bearer 鉴权，但不受普通搭子能力、邀请收件箱、显式同意或双向 block 影响。`domain` 仅支持 `sleep`、`focus`，请求体使用与单领域 accept 相同的正整数 JSON `expected_version` 和非空 `idempotency_key`。`decline` 仅允许绑定收件用户或当前邮箱匹配的未认领邀请收件用户，`cancel` 仅允许邀请人；错误账户或不存在的邀请统一返回 `404 REQ_ROUTE_NOT_FOUND`。成功时只更新指定领域 decision（分别为 `declined` 或 `cancelled`）并向对方写入一条去重 outbox 事件，同步对应兼容子邀请的终态，保留其它领域、slot、关系和授权。相同行为和 idempotency key 可在组合邀请过期或终态后无写入重放；不同 key 或冲突版本返回现有 `409` 冲突响应。安全命令的成功响应 `data` **只**包含 `invitation_id`、`domain`、`decision_status`、`decision_version`。

`accept` 成功响应的 `data` 仅包含 `invitation_id`、`domain`、`decision_status`、`decision_version`、`relationship_id`、`relationship_status`。相同 idempotency key 重放返回已有权威结果，即使旧 bundle 随后过期或进入旧终态也不增加版本或 outbox；重放仍校验不可变被邀请人和领域归属。不同 key 的终态重放或 `expected_version` 过期返回 `409 REQ_INVALID_BODY`。任一参与者的领域 slot 已占用时返回 `409 BUDDY_DOMAIN_SLOT_OCCUPIED`，且 decision、slot、关系和 outbox 均不产生部分写入。
已生成的共享总结或联合回顾在授权移除后只返回 `redacted=true` 的稳定占位对象。运营元数据与 Push 路由仅允许不透明资源 ID 和路由枚举；邀请 token/code、私密总结、备注、自定义文本和原始记录会被丢弃，不进入日志、分析、Push 或错误轨迹。
邀请创建、code/token 预览、终态响应和重复未授权访问均按用户与操作域限流。超限返回 `429 AUTH_RATE_LIMITED`，`details.retry_after_seconds` 指示可重试时间；不同用户和操作域互不影响。
通知 worker 在投递前重新校验目标。邀请已过期、目标已删除/撤销或双方已拉黑时，outbox 直接转为 `dead_letter`，`last_error_code` 分别为 `TARGET_EXPIRED`、`TARGET_REVOKED` 或 `TARGET_BLOCKED`，不生成站内通知也不发 Push。短暂投递失败最多重试 5 次，之后以 `DELIVERY_FAILED` 进入 dead-letter 供运维查询。

统一邀请创建和终态响应会各写入一条去重 notification outbox 事件。旧组合邀请终态响应仍产生 bundle 级事件；新的单领域接受命令按领域各产生一条事件。安全路由只包含邀请 ID、领域和目标类型，不包含 token、code 或数据摘要。

| `GET` | `/api/v1/frogsleep/buddy/notifications` | 游标分页查询当前用户的搭子站内通知 |
| `GET` / `PATCH` | `/api/v1/frogsleep/buddy/notifications/preferences` | 查询/更新分类开关、安静时段、时区偏移、同类冷却和每日 Push 预算 |
| `GET` | `/api/v1/frogsleep/buddy/hub` | 查询按当前查看者授权过滤的搭子成长快照 |
| `GET` | `/api/v1/frogsleep/buddy/activity` | 游标分页查询结构化分享、受限互动和共同活动 |
| `POST` | `/api/v1/frogsleep/buddy/shares` | 创建带过期时间的最小结构化进度快照 |
| `POST` | `/api/v1/frogsleep/buddy/interactions` | 发送鼓励、赞美、支持、下次一起或今晚一起等受限回应 |
| `POST` | `/api/v1/frogsleep/buddy/joint-activities` | 发起联合专注或今晚一起睡的共同活动 |
| `POST` | `/api/v1/frogsleep/buddy/joint-activities/{activityId}/{action}` | 接受、拒绝、取消或完成共同活动 |
| `GET` | `/api/v1/frogsleep/buddy/goals` | 查询当前用户可见的共同目标、双方同意与已验证进度；可按 `relationship_id` 过滤 |
| `POST` | `/api/v1/frogsleep/buddy/goals` | 提议共同目标，要求 `relationship_id`、支持的 `type`、`target`、IANA `timezone` 和 `idempotency_key` |
| `POST` | `/api/v1/frogsleep/buddy/goals/{goalId}/{action}` | 使用 `expected_version` 和 `idempotency_key` 接受、调整、暂停或完成目标 |
| `GET` | `/api/v1/frogsleep/buddy/milestones` | 查询当前关系可见的去重里程碑；可按 `relationship_id` 过滤 |
| `GET` | `/api/v1/frogsleep/buddy/weekly-reports` | 查询按当前查看者和方向授权生成的共同周报版本 |
| `GET` | `/api/v1/frogsleep/buddy/weekly-reports/{reportId}` | 读取单份周报，读时再次校验关系与当前 `weekly_trend` 授权 |
| `GET` | `/api/v1/frogsleep/buddy/groups` | 查询当前用户参与或拥有的群组搭子 |
| `POST` | `/api/v1/frogsleep/buddy/groups` | 创建睡眠或专注群组搭子，创建者为 owner |
| `GET` / `PATCH` | `/api/v1/frogsleep/buddy/groups/{groupId}` | 查询或更新群组详情 |
| `GET` | `/api/v1/frogsleep/buddy/groups/{groupId}/hub` | 查询群组主页 |
| `GET` / `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/invitations` | 查询或创建群组邀请 |
| `POST` | `/api/v1/frogsleep/buddy/groups/invitations/{invitationId}/{action}` | 群组邀请 `accept`、`decline` 或 `cancel` |
| `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/members/{userId}` | 移除群组成员 |
| `PATCH` | `/api/v1/frogsleep/buddy/groups/{groupId}/members/{userId}/role` | 调整成员角色 |
| `POST` | `/api/v1/frogsleep/buddy/groups/{groupId}/{action}` | 群组 `leave`、`pause`、`resume` 或 `dissolve` |
| `GET` | `/api/v1/frogsleep/buddy/groups/{groupId}/grants` | 查询群组共享基线授权 |
| `GET` | `/api/v1/frogsleep/buddy/notifications/unread-count` | 查询搭子通知未读数 |
| `POST` | `/api/v1/frogsleep/buddy/notifications/{notificationId}/read` | 标记当前用户的一条通知已读 |
| `POST` | `/api/v1/frogsleep/buddy/notifications/mark-all-read` | 标记当前用户全部搭子通知已读 |
| `GET` | `/api/v1/frogsleep/buddy/notifications/{notificationId}/route` | 鉴权后解析仍有效的安全目标路由 |

notification worker 每分钟幂等物化 outbox：站内通知按 `outbox_id` 去重，并分别记录 `in_app` 与 `apns` delivery attempt。APNs payload 只携带 opaque `notification_id` 和安全路由元数据，受保护内容必须登录后从通知 feed 获取。

共同目标首批模板为 `focus_days`、`focus_minutes`、`sleep_schedule_days`、`daily_encouragement`。服务端根据提议者 IANA timezone 计算周一至下周一 UTC 窗口；提议者默认同意，对方必须显式接受才进入 `active`。任意一方调整目标后重新进入双边确认；暂停和完成使用中性状态。进度只由服务端可验证的专注 session、睡眠摘要、结构化互动或共同活动来源事件累计，同一 source event 幂等去重。
周报 worker 按每个查看者最新设备时区生成上一个已结束周窗口，只保存验证进度数、互动数、共同活动数和中性下一步。对方数据需要对方→查看者的 `weekly_trend` 授权；授权撤销后旧报告读取立即返回 `redacted` 并移除 partner 字段。晚到事件只在过滤后内容变化时生成新 version。里程碑覆盖首次有意义互动、首次共同行动和已结束周内两次有意义成长行为，按规则与窗口去重。
| `GET` | `/api/v1/frogsleep/focus-buddy/relationships/current` | 当前专注搭子关系 |
| `POST` | `/api/v1/frogsleep/focus-buddy/relationships/{relationshipId}/{action}` | 关系动作，仅支持 `accept`、`decline`、`revoke` |
| `POST` | `/api/v1/frogsleep/focus-buddy/messages` | 发送搭子消息 |
| `GET` | `/api/v1/frogsleep/focus-buddy/messages` | 查询搭子消息 |
| `GET` | `/api/v1/frogsleep/focus-buddy/presence` | 查询搭子 presence |
| `GET` | `/api/v1/frogsleep/focus-buddy/comparison` | 查询搭子对比 |
| `GET` | `/api/v1/frogsleep/focus-buddy/shared` | 查询共同专注时刻 |

匹配资料请求示例：

```json
{
  "display_name": "Alice",
  "study_types": ["deep_work"],
  "scene_tags": ["morning", "reading"],
  "active_period": "morning"
}
```

专注 session 请求示例：

```json
{
  "started_at": "2026-06-24T10:00:00.000Z",
  "ended_at": "2026-06-24T10:30:00.000Z",
  "room": "reading",
  "goal": "30m"
}
```

私人专注上报支持可选 `session_id`（兼容 `sessionId`）：1–128字符、至少包含一个非空白字符、大小写敏感，不自动trim或按UUID改写；两者都传时必须相同。幂等键为认证推导的 `(app_id, owner_user_id, client_session_id)`，请求体伪造owner/app不改变归属。相同内容重试返回相同的 `session_id`（服务端实体ID）、`id`（客户端ID）及创建时间，并保留首次省略时间字段时的服务端默认值；并发重复上报只产生一条有效记录。同键内容修正更新原记录，保留服务端ID/创建时间，周/日统计按最新内容计一次；按数据库最后接受的写入为准，尚无客户端revision排序。首次里程碑/共享检测仅在插入时触发，不因重试或私人修正重复创建。省略两个ID继续旧客户端每次新增行为；显式null、非字符串、全空白、超长或两个别名冲突返回 `400 REQ_INVALID_BODY`。

迁移 `021_frogsleep_focus_session_idempotency.sql` 对既有同app/user/client ID重复行保留最早实体ID和created_at、采用最新updated_at内容，其余软删除，并重接历史共享时刻的session引用；无有效客户端ID的旧记录保持原状。唯一索引与整理同事务安装，需要先在dev验证迁移与候选版本；没有自动发布授权。请求分析事件仍记录上报请求次数，唯一session数量以历史/统计接口为准。

专注 session 上报会校验 `started_at`、`ended_at` 为 ISO 时间，且 `ended_at >= started_at`；`planned_minutes`、`actual_minutes`、`interrupt_count` 必须是有限非负数，超出范围返回 `400 REQ_INVALID_BODY`。`status` 支持完成态 `completed`、`abandoned`、`interrupted`、`cancelled`，以及 presence 推导使用的进行态 `active`、`in_progress`、`focusing`。`GET /api/v1/frogsleep/focus-buddy/sessions`、`GET /api/v1/frogsleep/focus-buddy/achievements`、`GET /api/v1/frogsleep/focus-buddy/messages`、`GET /api/v1/frogsleep/focus-buddy/shared` 支持 `limit`、`cursor`，响应保留原列表容器字段并额外返回 `pagination = { limit, next_cursor, has_more }`。`limit` 默认 50，最大 100。

专注匹配搜索只返回已开启 `matching_consent`、仍有公开资料、与当前用户匹配条件兼容、且未与当前用户存在 pending / accepted 专注关系的候选人。候选响应除 `score`、`matched_scenes`、`matched_study_types`、`explanation` 外，还会带 `recommendation_type = "controlled_focus_partner"`、`privacy_note_key = "buddy_match.privacy.summary_only"`、`why_recommended`、`invite_prompt_key = "buddy_match.invite.controlled_prompt"`，用于客户端展示受控推荐理由和隐私边界。如果当前用户已有未过期的 outgoing pending 专注邀请，`/api/v1/frogsleep/focus-buddy/matches/search` 会直接返回空候选，并在 `empty_state` 中给出 `reason = "pending_invites"`、`title_key`、`subtitle_key`、`pending_relationship_id`、`pending_user_id`，客户端应引导用户回到待处理邀请状态；如果关联邀请已过期，搜索会先刷新过期状态，不继续卡住匹配。`dismiss` 与 `report` 都是当前用户维度的匹配反馈：请求体可传 `reason`、`note`，成功后该候选人会从当前用户后续匹配搜索中排除；不能对自己执行 dismiss / report。搜索内部会批量读取当前用户的 dismiss/report 反馈，避免按候选逐个查询。

专注搭子邀请响应同时包含 `share_link` / `expires_at` 与 iOS 读取的 `invite_link` / `invite_expires_at`。`GET /api/v1/frogsleep/focus-buddy/invites/preview?token=...` 或 `?code=...` 需要 FrogSleep Bearer 鉴权，只用于登录后恢复邀请上下文，不会创建关系、不会消耗邀请。响应包含 `invite.domain = "focus"`、`invite_id`、`raw_invite_id`、`status`、`inviter_user_id`、`invitee_user_id`、`viewer_can_accept`、`accept_method`、`expires_at`、`share_title`、`share_subtitle`。接受成功后，关系响应会带回 `source_invite_id`、`accept_source`、`accepted_at`；邀请内部会记录 `accepted_by_user_id`，便于统计邀请转化。

专注关系 `revoked` 是终态，不能再次 accept/decline/revoke，也不能用于消息、presence、共同专注时刻等搭子互动。搭子消息请求必须包含 `receiver_user_id` 以及 `template_key` 或 `custom_text`，`custom_text` 最大 280 字符；响应保留 snake_case 字段 `sender_user_id`、`receiver_user_id`、`template_key`、`custom_text`、`sent_at`，并提供 `senderUserId`、`receiverUserId`、`templateKey`、`customText`、`context`、`sentAt`、`readAt` camelCase alias。查询消息支持 `receiver_user_id` / `receiverUserId` 和 `since`，后端会先按指定搭子与时间过滤，再分页；非法 `since` 返回 `400 REQ_INVALID_BODY`。presence 需要 `buddy_user_id` / `buddyUserId`，仅接受已建立的专注搭子关系，状态由最近 session、消息和共同专注时刻推导，可能返回 `focusing`、`recently_active`、`idle`、`stale`，并保留 `buddy_user_id`、`status`、`updated_at`，可选返回 `active_session_id`、`goal_tag`、`started_at`、`ends_at`。comparison 支持 `week_start=YYYY-MM-DD` 或 ISO 时间，缺省使用服务端当前 UTC 周；shared moments 支持 `room_id` / `roomId`、`from`、`to`，非法时间或 `from > to` 返回 `400 REQ_INVALID_BODY`。`GET /api/v1/frogsleep/focus-buddy/achievements` 返回的每个成就包含 `id`、`milestone_id`、`type`、`title`、`description`、`earned_at`、`notified`、`unlocked`、`metadata`。

### 9.4 FrogSleep 云端产品数据

这些接口只保存需要跨设备同步、重装恢复或服务端校验的派生数据；实时音频/噪声采集、Screen Time shield、Widget、Watch、Live Activity 运行态仍由本地系统能力负责。

| 方法 | Path | 说明 |
| ---- | ---- | ---- |
| `POST` | `/api/v1/frogsleep/product-data/sleep-reports` | 保存睡眠报告快照 |
| `GET` | `/api/v1/frogsleep/product-data/sleep-reports?since={iso}&limit={n}&cursor={cursor}` | 查询当前用户睡眠报告快照（支持增量同步） |
| `PUT/PATCH` | `/api/v1/frogsleep/product-data/progress/{namespace}` | upsert 当前用户进度快照 |
| `GET` | `/api/v1/frogsleep/product-data/progress/{namespace}` | 查询当前用户进度快照 |
| `GET` | `/api/v1/frogsleep/product-data/entitlements/current` | 查询当前 FrogSleep 权益状态 |
| `POST` | `/api/v1/frogsleep/account/guest-sessions` | 创建/恢复受限云游客；独立设备密钥与幂等 key |
| `POST` | `/api/v1/frogsleep/account/upgrade` | 正式账号凭据升级游客；旧设备ID正文仍409 |
| `POST/GET` | `/api/v1/frogsleep/product-data/sleep-sessions` | 原始终态睡眠创建/固定边界恢复，含墓碑 |
| `GET/PUT/PATCH/DELETE` | `/api/v1/frogsleep/product-data/sleep-sessions/{sessionId}` | 本人原始历史读取、修正和墓碑删除 |

睡眠报告请求必须包含 `snapshot_id`（或 `report_id` / `id`）、`schema_version`（或 `version`）、`recorded_at` ISO 时间和对象型 `data`。响应会把报告内容放在 `snapshot_data`，避免覆盖 Zook envelope 的 `data`。列表响应返回 `sleep_reports`、兼容 alias `reports` 与 `pagination`。`GET` 支持 `limit`（1–100，默认50）和不透明 `cursor`；按规范报告时间、稳定资源ID倒序在数据库分页，持续使用 `pagination.next_cursor` 直到 `has_more=false`，可恢复超过500条的完整历史。游标绑定认证身份和固定恢复边界，非法游标返回409 `FROGSLEEP_SYNC_CURSOR_INVALID`。

列表查询支持增量同步参数：
- `since`: ISO 8601 时间戳，返回 `recorded_at > since` 的报告；修订和删除使用changes
- `limit`: 最大返回记录数（默认 50，最大 100）
- `cursor`: 分页游标

进度快照 `namespace` 当前支持 `habit_progress`、`companion_state`、`cat_state`、`onboarding`、`report_preferences`。请求必须包含 `schema_version`（或 `version`）和对象型 `state`（或 `data`）；未知 namespace 返回 `400 REQ_INVALID_BODY`。权益查询返回当前 app-scoped entitlement；无记录时返回 `{ state: "unknown", plan: "free", source: "none" }`。FrogSleep logout 只注销 App 登录态，不删除报告、进度、权益记录，也不删除 Zook 全局账号。

`POST /api/v1/frogsleep/account/guest-sessions` 接收安全随机 `device_secret`、`device_id`、`platform`，必填 `Idempotency-Key`；返回受限 Bearer/refresh 和独立升级凭据，身份有效期30天。正式账号以自己的 Bearer、当前 `X-Sync-Epoch`、`Idempotency-Key`、来源 `guest_user_id/guest_upgrade_token/device_id` 及 `confirmed:true` 原子升级私人原始睡眠、报告和偏好。目标相同数据去重，不同正文或墓碑冲突整次回滚；成功撤销来源访问，原请求可重放确认。游客只能访问私人同步和本人会话，不能使用公共平台、搭子、专注或设备管理。旧 `guest_device_id` 单字段请求仍409 `FROGSLEEP_GUEST_UPGRADE_UNSUPPORTED`，设备ID不证明归属。完整请求、错误、限额与重试见 [游客升级专题](docs/public-frogsleep-guest-upgrade.md)。

### 9.5 FrogSleep 邀请链接与推送

后台 Web server 对 `/frogsleep/buddy-invitation`、`/frogsleep/sleep-buddy-invite`、`/frogsleep/focus-invite` 三个精确 GET 路径转发到同槽位 `ADMIN_API_PROXY_TARGET`，保留 query 与深链跳转，强制 no-store/no-referrer，避免 Admin SPA fallback 吞掉邀请页；其他方法返回405。可用 `python3 build_scripts/frogsleep_domain_acceptance.py --base-url https://app-dev.youwoai.net --expected-version <发布版本>` 验证实际页面内容。外层代理日志仍需运维核定，直接代理示例见 `deploy_configs/nginx/frogsleep-links.conf.example`。这不自动启用 Universal Links/App Links，也不能复用 HabitTap 的 AASA 身份；真实设备唤起与无安装场景仍须单独验收。

FrogSleep 邀请响应会包含 canonical 分享字段和兼容字段 alias。睡眠搭子邀请优先使用 `invite_code`、`invite_token`、`invite_link`、`invitee_email_snapshot`，同时保留 `code`、`token`、`share_link`、`share_title`、`share_subtitle`。链接 base URL 来自 `frogsleep` app 的 `admin.delivery_config.inviteLinks`：

```json
{
  "inviteLinks": {
    "sleepBuddyBaseUrl": "frogsleep://sleep-buddy-invite",
    "focusBuddyBaseUrl": "frogsleep://focus-invite"
  }
}
```

浏览器中转接口：

| 方法 | Path | 说明 |
| ---- | ---- | ---- |
| `GET` | `/frogsleep/sleep-buddy-invite?token=...&code=...` | 302 到带 `mode=preview` 的 App 预览路由；该链接只定位邀请，不表达接受同意 |
| `GET` | `/frogsleep/focus-invite?token=...&code=...` | 302 到带 `mode=preview` 的 App 预览路由；该链接只定位邀请，不表达接受同意 |

中转接口不要求登录、不消费邀请；服务端会尽力记录打开行为到邀请 payload，包括 `first_opened_at`、`last_opened_at`、`open_count`、`last_open_source = "redirect"`、`last_open_user_agent`。即使打开记录写入失败，中转仍返回 302，避免分享链路被统计失败阻断。

完整邀请 handoff 行为见 [docs/public-frogsleep-invites.md](docs/public-frogsleep-invites.md)。

FrogSleep push 使用 Zook 通知队列，设备来源是 `/api/v1/frogsleep/devices` 注册的 app-scoped 设备。当前支持的 payload 类型包括：

- `sleep_buddy_invite`
- `shared_session_invite`
- `shared_session_interrupted`
- `shared_session_returned`
- `morning_summary`
- `focus_buddy_invite`
- `focus_achievement`

睡眠 session 邀请、恢复动态与晨报推送在入队及投递前读取接收方的最新关系和偏好：`mute_for_tonight=true` 抑制这些推送，`allow_recovery_nudges=false` 抑制 interrupted/returned，`allow_morning_summary_push=false` 抑制晨报。已入队后关闭偏好也会抑制投递；这些设置不阻止个人流程或共享事件/晨报保存。

通知任务只有提供方成功接受后才记录 `SENT`，不代表设备已经展示。无有效设备或投递被禁止时记录 `SUPPRESSED`；缺少 APNs/FCM 配置或目标平台 dispatcher 时记录 `FAILED` 并保留 failed-event 补偿，日志回退不能算作发送成功。恢复配置后，worker 可重投失败事件。

APNs / FCM 返回不可恢复的无效 token 错误时，服务端会仅将当前 app、当前用户、当前 push token 对应的 FrogSleep device 软删除或禁用，后续不会继续向该无效 token 发送；provider 429/5xx 等可重试错误仍保留原有 failed event / retry 行为，不会清理设备。

## 9. 统一响应格式

成功响应：

```json
{
  "code": "OK",
  "message": "success",
  "data": {},
  "requestId": "req_xxx"
}
```

失败响应：

```json
{
  "code": "AUTH_INVALID_TOKEN",
  "message": "Bearer token is expired or malformed.",
  "data": null,
  "requestId": "req_xxx"
}
```

客户端应优先根据 `HTTP Status + code` 做分支处理。

## 10. 常用错误码

| HTTP Status | code                                | 说明                                 |
| ----------- | ----------------------------------- | ------------------------------------ |
| `400`       | `REQ_INVALID_BODY`                  | 请求体不合法或缺字段                 |
| `400`       | `REQ_INVALID_QUERY`                 | 查询参数不合法                       |
| `404`       | `REQ_ROUTE_NOT_FOUND`               | 请求路径不存在或当前环境未开放       |
| `401`       | `AUTH_BEARER_REQUIRED`              | 缺失 Bearer Token                    |
| `401`       | `AUTH_INVALID_TOKEN`                | Token 非法、签名错误或过期           |
| `401`       | `AUTH_REFRESH_TOKEN_REQUIRED`       | 需要 Refresh Token 但未提供          |
| `401`       | `AUTH_REFRESH_TOKEN_REVOKED`        | Refresh Token 已失效或已撤销         |
| `401`       | `AUTH_VERIFICATION_CODE_REQUIRED`   | 验证码缺失                           |
| `401`       | `AUTH_VERIFICATION_CODE_INVALID`    | 验证码错误、过期或已失效             |
| `401`       | `AUTH_ACCOUNT_NOT_FOUND`            | 账号不存在                           |
| `401`       | `AUTH_PASSWORD_NOT_SET`             | 账号未设置密码                       |
| `401`       | `AUTH_QR_LOGIN_TOKEN_REQUIRED`      | 扫码登录所需的一次性 token 缺失      |
| `401`       | `AUTH_QR_LOGIN_INVALID`             | 扫码登录会话或 token 非法            |
| `401`       | `AUTH_QR_LOGIN_EXPIRED`             | 扫码登录二维码已过期                 |
| `401`       | `AUTH_ONE_CLICK_TOKEN_INVALID`      | 一键登录 token 非法或已失效          |
| `403`       | `AUTH_APP_SCOPE_MISMATCH`           | Header、Path、Token 的产品标识不一致 |
| `403`       | `IAM_PERMISSION_DENIED`             | 当前用户没有对应权限                 |
| `409`       | `AUTH_ACCOUNT_ALREADY_EXISTS`       | 邮箱已注册                           |
| `409`       | `AUTH_QR_LOGIN_ALREADY_USED`        | 扫码登录会话已确认或已消费           |
| `429`       | `AUTH_RATE_LIMITED`                 | 提交频率过高                         |
| `503`       | `ONE_CLICK_SERVICE_NOT_CONFIGURED`  | 一键登录服务未配置                   |
| `502`       | `ONE_CLICK_PROVIDER_REQUEST_FAILED` | 个验服务端校验失败或不可用           |
| `500`       | `SYS_INTERNAL_ERROR`                | 服务端内部异常                       |

## 11. FrogSleep 统一搭子邀请（canonical）

统一入口覆盖睡眠、专注及组合邀请。所有请求均使用 FrogSleep Bearer Token：

| 方法 | Path | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/frogsleep/buddy/invitations` | 通过邮箱或 FrogSleep user ID 创建邀请 |
| `GET` | `/api/v1/frogsleep/buddy/invitations?direction=incoming\|outgoing` | 当前账号收件箱/发件箱 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/preview?code=...` | 按手工码预览 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/preview?token=...` | 按链接 token 预览 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/{invitationId}` | 按 ID 预览 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{invitationId}/accept` | 显式同意并建立所选领域关系 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{invitationId}/decline` | 拒绝 |
| `POST` | `/api/v1/frogsleep/buddy/invitations/{invitationId}/cancel` | 发起人取消 |
| `GET` | `/api/v1/frogsleep/buddy/invitations/{invitationId}/delivery` | 发起人查看邮件投递状态 |

创建请求：

```json
{
  "target": { "email": "buddy@example.com" },
  "domains": ["sleep", "focus"]
}
```

`target` 也可为 `{"user_id":"..."}` 或兼容字符串。邮箱统一去空格并转小写；响应不会披露该邮箱是否已注册。成功响应的 `data` 包含 `invitation_id`、`domains`、`version`、`share_code`、HTTPS `share_link`、`expires_at`、`domain_results` 和可选 `delivery`。邮件状态为 `queued`、`processing`、`provider_accepted`、`delivered`、`bounced`、`suppressed`、`retryable_failed` 或 `dead_letter`；邮件失败不使 code/link 失效。

接受请求必须携带创建/预览响应中的版本和调用方生成的稳定幂等键：

```json
{
  "expected_version": 1,
  "idempotency_key": "client-generated-stable-key",
  "sharing_categories": ["presence", "daily_summary"]
}
```

响应 `results` 按 `sleep`/`focus` 返回 `relationship_id`、`status` 和可选 `error_code`。只有已绑定用户或已验证邮箱与邀请邮箱一致的账号可以预览/接受；未授权和不存在统一使用隐私安全的 `404 REQ_ROUTE_NOT_FOUND`。版本或终态冲突返回 `409 REQ_INVALID_BODY`，限流返回 `429 AUTH_RATE_LIMITED`。

公开 handoff `GET /frogsleep/buddy-invitation?token=...` 返回 `no-store` 的安全页面，尝试打开 `frogsleep://buddy-invitation` 并提供手工码路径，不展示邮箱或用户资料。

以下路径仅为兼容旧客户端的非 canonical 路径，新接入不得使用：`/api/v1/frogsleep/sleep-buddy/invites*`、`/api/v1/frogsleep/focus-buddy/invites*`、`/frogsleep/sleep-buddy-invite`、`/frogsleep/focus-invite`。

### LightTick 账号时区与个人偏好

`PATCH /api/v1/lighttick/profile` 首次保存时使用 `base_version: 0`、有效的 IANA `timezone` 及 `Idempotency-Key`。仅创建本人设置，返回版本 1，默认语言为 `zh-CN`、节奏为 `balanced`，入门状态为 `not_started`。已有设置用最新正版本修改，仍支持无幂等键的既有客户端。带相同键的原请求重放原回执。不同键再次尝试版本 0 时返回 409，客户端可刷新本人设置后核对。首次保存时区不创建目标或行动。

### LightTick 周承诺状态

`GET /api/v1/lighttick/onboarding/commitment` 返回当前鉴权账户的 `{ commitment_mode, valid_action_count, required_action_count: 2, eligible }`。未选择或无 profile 时 mode 为 null。模式为 recovery/light/standard/sprint；读取无副作用，访客可用，账户隔离。计数与 POST 使用相同有效行动规则，deep_planning 不改写 eligible。

LightTick 周承诺保存仍要求两次有效行动（或用户明确 deep_planning）；无 profile 时返回 404，不再返回未实际保存的成功。客户端仅在写入成功后更新选择，失败保留原值；重启从 GET 恢复，不用当日完成项推算累计资格。新客户端应在此接口部署后启用；旧服务不支持 GET 时显示“暂时无法核对本周投入”并保留其他 Journey 能力。

### 对话规划会话（P2，默认关闭）

新写入由 `LIGHTTICK_CONVERSATIONAL_PLANNING_ENABLED` 和版本权限控制。以下接口要求 LightTick 注册用户 token 和有效 app membership。模型未启用时仍可读取已保存的会话和按原请求核对回执。确认新周期会保留已有活跃计划与其任务。

| 方法与路径（前缀 /api/v1/lighttick） | 请求与结果 |
| --- | --- |
| POST /planning-sessions | `{goal_id}` 或 `{goal_title}`（互斥）；新名称原子建立草稿目标与会话，不产生执行任务，返回 201 `{session,run:null}`；thread_id 由服务器生成。已有目标可同时传 `previous_plan_id` 接续已确认周期，也可传 `stage_id` 计划该目标的开放阶段，或传 `subject_id` 指定目标学科（续期沿用原学科）；阶段预填的近期安排最多七天，并遵循已有周期、阶段日期与科目周投入边界 |
| GET /planning-sessions | 可选 `goal_id` 和 `limit`（默认 25，范围 1–100）。可配合 `goal_id` 传 `stage_id`、`subject_id` 查找该阶段或该科目的会话。返回本账号的会话摘要 `{items:[{id,goal_id,goal_title,status,updated_at,draft_plan_id,draft_expires_at,previous_plan_id?,stage_id?,subject_id?,period_start?,period_end?}]}`，近期优先。两项日期都有已选值时才显示。读取正文、对话和草案仍用各自接口 |
| GET /planning-sessions/{id} | 返回当前 session，供重启、跨设备恢复 |
| POST /planning-sessions/{id}/messages | `{base_version,message}`，返回 202 `{session,run}` |
| PATCH /planning-sessions/{id}/context | `{base_version,fields?:{字段:{value,source}},horizon?}`，提交字段或规划范围，返回更新后的 session |
| POST /planning-sessions/{id}/drafts | `{base_version,context_revision,instruction?,deep_planning?,include_framework?,include_action_brief?}`，返回 202；instruction 用于调整当前草案。`include_framework:true` 同时返回阶段框架 |
| PATCH /planning-sessions/{id}/draft | `{base_version,context_revision,draft_plan_id,plan_version,tasks}`，在同一草案ID逐项修改标题、投入、日期、标准、步骤/指导和优先级；校验摘要总投入与当前每日容量，不创建执行任务 |
| POST /planning-sessions/{id}/confirm | `{base_version,context_revision,draft_plan_id,plan_version}`，原子生成执行任务并返回 confirmed session。选择阶段的会话在确认时复核仍可继续安排，已确认计划保有该阶段关联 |

传 `include_action_brief:true` 后，草案记录 `proposal.action_brief_required:true`。每项近期行动需有账号日期、分钟、至少一步、可观察产出、完成标准和准备说明。使用已提供材料时，`guidance.materials` 从本次会话已确认的材料中逐条选择完整文本行，`guidance.preparation.kind` 为 `provided`；无需材料的行动使用 `self_contained`、空材料数组和可直接执行的说明。资料以原文供审阅，链接只能来自该行动已选材料。重新编辑及确认时都会复验材料与步骤来源，缺说明或引用未选材料返回 `LIGHTTICK_PLAN_CONSTRAINT_FAILED`。任务详情返回 `estimated_duration_minutes`、`completion_criteria`、`guidance` 与 `version`，拆分产生的未完任务继承准备说明和未完成步骤。

传 `include_framework:true` 时同一响应额外给出 `framework`（`rationale`、可选 `budget_note`、`missing_materials`、1–6 个 `stages`，每段含 `title`、`outcome_criteria` 与可为空的起止日期），并带本次可用时间；阶段只描述可观察结果，不生成未来任务，未知日期保持空值。

目标级会话可通过 context PATCH 提交 `horizon:{starts_on,ends_on,weekly_available_minutes}`，范围含首尾，以账号业务日为准，最长 12 个日历月。`horizon:null` 清除该模式。执行日期派生为起日起最多七天，时间预算派生为已确认的周分钟。范围超过七天时，草案自动包含有日期的阶段和 `monthly_focus`。确认按版本原子保存阶段、关联首段并实例化近期任务；重叠的既有阶段、超出固定截止日或已过的开始日须重新审阅。

在 context PATCH 同时提供 `routine:{weekdays,session_minutes}` 可启用周期打卡，星期一为 1。周分钟须覆盖所有所选日，首周须至少有一次安排。草案包含 `proposal.routine_templates`，每项有星期、标题、步骤和完成标准。草案 PATCH 使用 `routine_templates` 提交全部模板。确认后只排首周，账号当地周五起预排下周，遇到冲突时在会话的 `routine_schedule.blocked_weeks` 返回原因。通过 `PATCH /planning-sessions/{id}/routine` 和 `base_version` 暂停、恢复或修订尚未排的周，或提交 `review_week` 与可选的 `replacement_dates` 处理该周尚可安排的打卡。

所有写请求必须带 `Idempotency-Key`（非空，最多 128 字符）。同 key 同请求重放同一结果；不同请求返回 409 `LIGHTTICK_IDEMPOTENCY_MISMATCH`。读取最新版本后执行新操作应使用新 key。异步请求中的 run 包含 id/status/scene/prompt_version，可继续使用已有 GET /api/v1/lighttick/runs/{id} 查询；完成后重新读取 session，草案通过已有计划读取接口获取。消息保存到 session.thread_id 对应的已有聊天记录。

摘要 context 允许 objective、outcome、experience、available_minutes、period_start、period_end、constraints。每项包含 value、source，可含服务器记录的 source_message_id。来源为 user / confirmed / imported / assumption；用户 PATCH 只允许 user 或 confirmed。模型仅填充缺失项或 assumption，不覆盖已确认和导入的信息。available_minutes 为周期总分钟数（1–10080）；objective/outcome 最多 200 字符，其他文本最多 1000；日期必须是合法 YYYY-MM-DD，周期有序且跨度不超过 90 天。

接续周期要求目标处于进行中，原计划已确认且属于同一个目标。起日预填账号业务日与原计划结束次日中的较晚日期，默认七天。编辑摘要仍须晚于原计划结束日；保存、生成和确认阶段重新核对原计划及较新的已确认周期。会话和新计划草案保留 `previous_plan_id`。所有权、冲突、原周期任务与已完成记录按既有规则处理。

状态为 collecting / ready / generating / draft_ready / confirmed。明确的 objective、available_minutes、起止日期全部具备才可生成；必要字段的 assumption 必须先显式确认。questions 最多三条，两轮澄清后留给客户端展示摘要编辑入口。can_generate 为服务器计算值。生成还需已有周承诺资格、已启用 commitment_mode，或本次明确选择 deep_planning:true；该选项不替用户保存周承诺。

会话 version 用于 CAS，context_revision 用于草案有效性。生成中修改摘要可成功，但本次生成随后被判为失效；active_run_id 清除后才能再次生成。调整生成得到新的 draft_plan_id；旧草案不能通过通用计划确认接口绕过检查。草案有效期为生成后 7 天。确认时检查 owner、目标、摘要版本、草案、目标和活跃计划/任务版本；任何冲突都不产生执行任务。

409 错误：LIGHTTICK_VERSION_CONFLICT（重读并重新预览）、LIGHTTICK_PLANNING_BUSY（等待当前 run）、LIGHTTICK_PLANNING_NOT_READY（补充并确认摘要）、LIGHTTICK_PLANNING_STALE（旧/过期草案，重新生成）、LIGHTTICK_STATE_TRANSITION_INVALID（解锁或目标状态不允许）。异步失败通过 session.last_error 和 run.error_code 返回 LIGHTTICK_AI_UNAVAILABLE 或 LIGHTTICK_PLANNING_CONTEXT_TOO_LARGE；保留输入，不用通用模板伪造对话规划成功。客户端缩短摘要后以新 key 重试。

Canonical OpenAPI 与生成模型已同步；跨端错误/并发样例见 `api-contracts/fixtures/lighttick/planning-errors.json`。本阶段尚未接入 iOS/Android 会话 UI。

Android HttpURLConnection 可对会话 context 和同一未确认草案 draft 使用 POST + X-HTTP-Method-Override: PATCH；其他会话操作不接受方法覆盖。兼容传输与 canonical PATCH 共用相同幂等回执，不重复编辑或排程。


### LightTick App 规划、执行与复盘闭环

- 注册用户可先 `POST /api/v1/lighttick/goals`，提交 `title` 与 `constraints: {}` 保存草稿目标，再创建 PlanningSession；无需先生成或完成启动任务。预算、日期仍须在规划会话内明确，未知不填默认事实。游客升级与对话规划开关约束保持不变。
- `GET /plans`、`GET /plans/{id}` 的 `proposal.tasks[]` 保留内部字段 `title/estimatedMinutes/priority/scheduledFor`，新增可选 `completionCriteria`、`steps: string[]` 与 `guidance`。`guidance` 包含可选 `purpose`、`materials: string[]`、`expected_output`。草案同时保留 `summary` 与 `assumptions`。
- 确认仍需版本与幂等保护。确认事务把完成标准、指导材料和有序步骤保存到任务；`GET /today` 与任务读取返回 `completion_criteria`、`guidance`、已有的 `steps` 对象数组。指导文本和步骤单项最长 1000 字符，步骤最多 12 项，材料最多 10 项。旧草案可缺省这些字段。
- Today 汇总各活跃计划中属于用户业务日的任务；确认未来周期不会隐藏今天任务。`YYYY-MM-DD` 排期按业务日期比较，带时区时间戳按 profile 时区转换。无排期任务只在所属计划周期内展示；已完成/归档目标不再出现可执行任务。
- `POST /api/v1/lighttick/review-runs` 的 `period` 支持 `daily/weekly/monthly`。日期必须真实有效，daily 要求 `period_start == period_end`。日期窗口按 profile 的 IANA 时区解释。复盘只使用当前目标的执行事件，创建目标/编辑目标不计作执行样本；日复盘至少一个完成/跳过/延期/取消事实，周/月至少三个，此充分性仅指执行回顾，不代表能力或成果达标。
- Review `facts` 包含 `timezone/goal_id/event_counts/tasks/source_event_ids/outcome_status`。未知实际时长为 null，`outcome_status` 为 unverified；私人任务备注不会隐式送入 AI。用户可通过既有 `self_reflection`（最多 4000 字符）主动补充愿意用于 AI 复盘的信息。生成 run 显式关联 review_id。窗口中事实新增后会生成新复盘快照，旧结果保留；同一 Idempotency-Key 重放仍返回原操作。
- `POST /change-proposal-runs` 可传 `review_id` 让调整引用该复盘，引用必须属于计划的目标；可选 `goal_id` 也须匹配。跨目标引用返回 422 `LIGHTTICK_PLAN_CONSTRAINT_FAILED`，找不到复盘返回 404。
- 接受 `/reviews/{id}/actions` 的建议只创建 `proposed_plan`，响应和 `action_state.proposed_plan_id` 可用于重新打开草案。新周期从用户本地今日与复盘结束次日的较晚者起算，不把任务排回已结束窗口；仍须用户显式确认后才进入 Today。原任务完成事实保持不变。
- 本轮未改变鉴权、app scope 和公共路径；指导字段存储依赖增量迁移 `064_lighttick_task_guidance.sql`。部署迁移及后端后再启用新客户端能力。完整顺序和验证边界见 `docs/lighttick/app-loop-integration.md`。


### AINovel usage 校验与缓存输入（2026-10-04）

- Chat usage 可兼容增加 `cachedInputTokens`，表示厂商返回、已包含在 `promptTokens` 中的缓存读取输入子集；不得再次加进 `totalTokens`。字段缺失表示未知，不是零；缓存写入量不能代替缓存读取量。
- 有效厂商 usage 优先，包括真实的 0。计数必须为安全非负整数、总量等于输入加输出、缓存和 reasoning 不超过各自父项。缺失或异常 usage 不丢弃正文，走现有服务端估算兜底并标记 `estimated: true`；stream 在 done 前输出兜底 usage。异常厂商元数据产生 `invalid_usage_counters` 警告，不打印请求正文。
- 此改动不启用会员扣点，不改变上下文预算、模型路由、正文/工具进度事件或失败/取消策略。三类倍率、缓存费率快照和余额结算仍为后续实现范围。

### LightTick 通用规划与个人复盘（2026-09-19）

- `GET /api/v1/lighttick/reflections?goal_id=...`：返回该目标已保存个人复盘，`data.items` 按更新时间倒序。需要注册 LightTick membership，与其他产品/用户隔离。
- `PUT /api/v1/lighttick/reflections/{reflectionId}`：客户端生成8–128字符字母/数字/下划线/连字符ID；body 为 `goal_id, period_start, period_end, content, base_version`，可选 `plan_id, next_action`。正文1–4000字符（不可纯空白），下一步最多1000字符；日期为有效 YYYY-MM-DD 且起止有序。`base_version=0`新建，后续使用服务端版本；相同请求响应丢失重放返回已保存版本，其他旧版本写入409。返回 `data` 包含id、原文、下一步、范围、version、created_at、updated_at。goal不可跨记录改绑，plan必须属于同目标。保存不调用AI、不创建待办。删除LightTick账户同时删除这些记录。
- `POST /api/v1/lighttick/review-runs`：原有daily/weekly/monthly兼容；新增可选 `plan_id`，要求属于goal且起止日期与计划一致，只聚合此计划。省略时按目标与日期聚合；过去七天由客户端明确提交滚动日期，不等于自然周。新增可选`next_action`（最多1000字符），与显式`self_reflection`一起分析，但不会直接执行。每个新Idempotency-Key生成独立review；重放同key返回同run。已保存笔记和私人任务备注不会被自动读取给模型。
- review facts新增`scope`、可选`plan_id/plan_version`、`planned_tasks`与`snapshot_at`。`current_status`是生成时状态，不是历史窗口内完成数；窗口事件仍为`source_event_ids/event_counts`。AI输出与个人原文分开保存，所有调整仍须显式确认。
- 计划确认事务检查同目标、同本地日期的规范化重复任务标题，含草案内部重复；409 `LIGHTTICK_PLAN_CONSTRAINT_FAILED` 时修改草案或使用已有任务的调整提案。不同日期的重复练习仍允许；不是语义查重或跨目标预算承诺。
- 历史分析按生成时间倒序展示。服务端笔记保存与原生本地草稿是两种状态，离线不能显示已云端保存。
## AINovel 创作点整数单位

- `GET /api/v1/ai_novel/credits`：返回会员 `tier`、`refreshAt`，以及 `periodicMicros`、`periodicLimitMicros`、`giftMicros`、`remainingMicros`。
- Zook 在每次 provider 调用正常完成后，使用服务端 usage（缺失时复用估算）和费率直接原子扣费；无客户端 finish 接口。多轮逐轮扣费，客户端取消、保存或显示失败不会退回已经成功调用的费用。
- 余额接口需要产品鉴权。全部金额为非负 JSON 整数微点，**1 点 = 1,000,000 微点**，最大安全整数为 `9007199254740991`；不返回浮点点数或金额字符串。客户端公共逻辑保存原始整数，仅在显示时换算并向下取整，不以展示值判断是否有额度。
- 精确合同见 `api-contracts/openapi/ainovel/credits.yaml`。额度校验及扣费始终执行，Auto 对话是否免扣由 `autoFree` 控制。
- 周额度为账户独立的 168 小时窗口，会员从可信连续激活起点计时；续费/升级保留窗口，断档重购开启新窗口。Free 暂从首次建立创作点账户计时。部署须执行 `074_ai_novel_credit_window_anchor.sql`。

## OrangeWrite 全局模型选择

模型目录还返回 `localIcon`（本地图标选择器）和 `onlineIcon`（公共 HTTPS 图片 URL，可为空）；可选 `description` 和 `badge` 为产品配置的介绍与标签。客户端先显示本地资源，在线图片解码出第一帧后替换，加载中或失败继续使用本地资源；更换 URL 后不得暂留上一模型的图标。图片须为客户端可解码的光栅格式，不携带鉴权凭证。列表顺序及隐藏配置由服务端应用后返回，费率仍只从点数计价配置计算。

- `GET /api/v1/ai_novel/models` 支持未登录访问。提供 Bearer 时使用原有 AINovel 鉴权；如果提供 `X-App-Id`，其值须为 `ai_novel`。标准 envelope 的 `data.models` 返回 `key`、`label`、`inputMultiplier`、`cachedInputMultiplier`、`outputMultiplier`、`estimatedMultiplier`、`contextWindowTokens`。`estimatedMultiplier` 由 Zook 按历史 94.51% 未缓存输入 / 5.49% 输出、基础上下文档估算并归整，仅供列表展示，不参与结算；客户端不计算此值。只有 AINovel 已配置完整计价、且存在启用 provider route 的逻辑 chat 模型会列出；不返回 provider 身份、凭证或上游模型名称。
- 加密 chat inner body 可选 `modelSelection: {"mode":"auto"}` 或 `{"mode":"manual","modelKey":"qwen3.6-plus"}`；缺省保持 Auto。`sceneKey` 只决定工作流。直接 `model` / `modelKey` / `providerModel` 等旧字段仍拒绝。不可用手动模型返回 `AI_MODEL_NOT_AVAILABLE`，不静默降级为其他模型。
- Auto 保留现有健康度/权重和跨逻辑模型重试；手动仅允许同一逻辑模型内部的 provider 路由重试。客户端任务启动时固定选择快照，后端每次 HTTP 请求固定收到的选择。embedding 不接受模型选择，仍用专用 embedding 模型。
- 模型目录 `data.autoFree` 下发 `{ enabled, active, startsAt?, endsAt?, serverTime }`。响应为 `Cache-Control: no-store`。缺省或缺少字段按未启用优惠处理；时间按服务端计算，开始包含、结束不包含。开启且在生效期内，Auto 聊天（包括缺省选择的旧客户端）不受 credits 余额准入限制、不扣 credits；手动聊天及 embedding 仍走原计费路径。每个请求在开始时固定本次计费规则，执行中关停不追溯扣费。无内置固定期限。
- 客户端从同一目录读取模型和优惠配置，启动/登录、配置更新、回前台及在线每分钟刷新；按 `serverTime` 校正显示时钟，起止边界自动更新标签。配置失败时不宣称免费，旧快照超过两分钟不继续展示优惠。后台手动切换的展示同步存在最长约一分钟轮询延迟，服务端新请求立即按最新配置判断；客户端标签不是免扣授权凭证。
- 三个倍率复用后台 AINovel 实际点数配置，费率除以 100 得到倍率（1 点=10000 加权 tokens）；缓存费率未配时等于普通输入费率。目录展示基础倍率，已配置的长上下文计价阶梯结算时仍生效。`contextWindowTokens` 为现有 Zook 256000 操作预算，不是假定的上游物理容量；目前无独立模型上下文/输出容量配置。
- 精确合同见 `api-contracts/openapi/ainovel/models.yaml`。

### FrogSleep 2A：统一邀请分域决策（2026-10-11）

`GET /api/v1/frogsleep/buddy/invitations/{inviteId}` 与 `.../preview` 的 `domain_results` 现在包含每个域自己的 `status`、`relationship_id`、`decision_version` 和 `viewer_actions`。预览只读，不绑定收件人或建立关系；不能用组合邀请的 `version/status` 代替某一域的决策。终态域没有接受/拒绝/取消动作，另一个 pending 域可以继续处理。旧兼容决策可能不含 `decision_version`。

| 操作 | canonical 路径 | 操作者 |
|---|---|---|
| 接受单域 | `POST /api/v1/frogsleep/buddy/invitations/{inviteId}/domains/{sleep|focus}/accept` | 收件账号 |
| 拒绝单域 | 同上末段 `/decline` | 收件账号 |
| 取消单域 | 同上末段 `/cancel` | 邀请人，包括对方尚未注册的情况 |

请求为 `{"expected_version":1,"idempotency_key":"persisted-command-key"}`。客户端在发送前保存请求身份；相同动作重试复用原 key 和原版本。成功回执含 `invitation_id/domain/decision_status/decision_version`，accept 另含原始 `relationship_id` 和其当前 `relationship_status`。相同 key 的回放不重复写关系、slot、授权或通知事件；错版本、不同 key 的终态写入及竞争失败为 409。接受回放读取决策保存的原关系，不读取当前 slot，关系被解除后也不会重新激活。

未绑定的邮箱邀请只允许当前收件邮箱对应账号显式接受/拒绝时绑定。错误账号、错误角色和不存在的邀请统一返回中性的 `404 REQ_ROUTE_NOT_FOUND`，回放也重新检查角色和 active app membership；客户端保留 locator，登录正确账号后重新预览，不自动接受。code 支持首尾空白及大小写规范化。accept 仍受普通邀请 capability 控制，decline/cancel 保持能力关闭时可用。

单域 accept 建立 canonical 域关系与两端 slot，**不隐含共享授权**；共享仍需后续独立授权。旧整单接口保留已发布客户端的授权语义，已由新协议决策的邀请禁止再用整单操作改变 sibling；新旧接受共用用户/域 slot 锁并检查既有旧关系，避免不同邀请重复建立同域关系。兼容回放必须由原操作角色执行。

迁移 `022_frogsleep_invitation_relationship_receipt.sql` 持久化原始关系回执；历史回填仅匹配同 app、域、账号对和决定时间的唯一关系，无法确认时返回冲突，绝不猜测当前搭子。详情和本机证据见 [邀请专题](docs/public-frogsleep-invites.md) 与 [2A 验证记录](docs/frogsleep-phase2a-invitation-closeout-verification-2026-10-11.md)。


### FrogSleep 2A 方向授权与关系生命周期（2026-10-11）

新邀请建立的 canonical 关系和旧兼容关系共用以下入口，鉴权为 FrogSleep active membership，安全/撤权操作不依赖 discovery flags。pending Focus 邀请关系不能通过这些入口转换为 accepted，仍须走邀请决策。

| Method | Canonical path | 行为 |
| --- | --- | --- |
| GET | `/api/v1/frogsleep/buddy/relationships` | 当前 active/paused 的 Sleep、Focus 关系元数据 |
| GET | `/api/v1/frogsleep/buddy/relationships/{id}` | 本人关系快照及 terminal receipt |
| POST | `/api/v1/frogsleep/buddy/relationships/{id}/{pause,resume,revoke,mute,unmute}` | body `{"expected_version":1}`；成功返回关系快照 |
| GET | `/api/v1/frogsleep/buddy/relationships/{id}/grants` | `viewer_user_id` 与双方独立授权；允许 paused 状态读取授权元数据 |
| PUT | `/api/v1/frogsleep/buddy/relationships/{id}/grants` | 原子替换当前 token 授权人向另一方的选择 |

关系快照包含 `id/viewer_user_id/partner_user_id/domain/status/version/paused_by_user_ids/is_muted`。暂停按参与人分别记录；恢复只移除本人暂停，另一个参与人仍暂停时返回 paused。旧 Sleep resume 也遵循这一安全规则，不能替对方恢复。历史 paused 缺少操作人时按双方暂停保守处理。新统一端点重复已经生效的 pause/resume/revoke 不增加版本；旧 Focus revoke 保留既有重复请求 400 行为。终止关系不能恢复，需新邀请。解除只释放仍指向旧关系的 slot，旧回放不得触碰新搭子的 slot。

PUT 授权示例：

```json
{"domain":"sleep","categories":["presence","daily_summary"],"expected_versions":{"presence":0,"daily_summary":0,"weekly_trend":0,"shared_activity":0}}
```

必须传全部四个类别的原版本。不存在的授权以 revoked/version 0 的只读默认项呈现，不在 GET 时写库；首次授予后为 version 1。当前服务端从 token 推导授权人，不接受外部指定 grantor，不能改变另一方向。批次在双方 domain slot 锁中重验关系及全部版本，再写授权/审计；冲突或审计失败整批回滚。授权变更不修改关系 version；paused 可撤销已有授权，新增授予需要 active。撤销 shared_activity 会关闭既有共享协调会话；daily_summary/weekly_trend 读时即时过滤。A→B 授权只允许 B 读取 A，不隐含 B→A；A 发布自己的摘要以 A→B 的授权为准。只有既有旧关系保留历史无 grant 记录的兼容回填，新关系永不隐式授予。

静默是本人按关系的通知偏好，不撤销共享授权；不修改旧睡眠守护配置。Buddy worker 每次尝试（含 retry）重验真实目标类型/ID、收件人、过期、关系 active、当前方向类别和本人静默，再物化通知/入 Push 队列。旧共享睡眠通知入队前也重验相同权限和静默。通知 route 在每次打开时重新验权，GET 不以历史通知或仅 target 存在作为授权，撤权/暂停/解除/拉黑后的旧通知不会绕过保护。新报告/里程碑/目标路由键分别为 `report_id/milestone_id/goal_id`，旧 `interaction_id` 仅在指向同一个真实目标且类型一致时兼容。

解除和双边拉黑会撤销该关系双方授权、结束共享 Sleep/joint activity 协调会话；拉黑覆盖同一参与人对的 Sleep/Focus 及兼容关系，解除拉黑不复活关系、授权或会话。私人 Sleep/Focus 历史不受影响。403/404 表示不可访问，409 为版本冲突或关系终态，客户端先清共享缓存再重新取数；网络失败不得显示操作成功。

本机实现/测试证据见 [生命周期验证记录](docs/frogsleep-phase2a-lifecycle-closeout-verification-2026-10-11.md)。实际 provider 重试、已进入通用 Push 队列的投递门槛、dev/真机和发布仍属于未完成的 2.3/§3 验收。


### 2A 双账号专注与共同守护旅程（2026-10-11）

统一邀请产生的 canonical Focus 关系直接投影到旧 current-relationship、比较和 shared-moments 读端，兼容输出 accepted，但不写入另一份旧关系。所有共享读端继续按当前方向授权重新验权。私人专注原子上报先提交本人记录；共享派生失败不把个人成功变成错误。完成/回放时在关系双方 slot 锁中重验 active 与双向 shared_activity，按关系和两个服务端 session ID 生成唯一时刻，旧时刻也按原 pair 去重；回放可补派生，不能重复累计个人统计。

shared-moments 每项增加稳定UUID `moment_id`、`server_moment_id`、查看者自己的 `my_session_id` 与对方的 `viewer_buddy_session_id`，以及交叠 `start_time`/`overlap_minutes`。保留 `session_id`/`buddy_session_id` 原服务端引用。没有client ID时使用server ID；这些是兼容读取字段，不改变私人上报身份或承诺多设备版本冲突解决。

共享 Sleep 事件增加 `sleep_started`、`ritual_completed`，兼容客户端个人开始/仪式完成的共享镜像。共享状态只描述双方协调：一个参与人morning_completed或paused_tonight后session仍允许另一人独立完成；双方都进入morning_completed/paused_tonight终态后session才completed。单方暂停不覆盖另一人的晨间结果。terminal不接受新流程事件；重复accept及同参与人重复终态acknowledgement返回原状态、不重置完成标记，相同 actor/type/规范化 occurred_at 的非终态重试不增加事件。每个 session 每个查看者维护一个summary和一个recap，第二个人未确认不能显示晨间已完成。旧单主recap根据存储的participant_states重投影；缺少查看者上下文返回redacted。

读取 status snapshot/latest summary/recap 每次验证当前 daily_summary，redacted 占位不应解码为普通晨报或完成。断网与401仅影响共享和该身份的网络同步；个人本地计时、历史与固定owner队列保留。客户端本次共享请求重试保留进程内原session/事件时间，重启后的共享持久化恢复属于2B，未在此承诺。

本机双账号真实HTTP、PG及iOS证据与复现步骤见 [旅程验证记录](docs/frogsleep-phase2a-two-account-journey-verification-2026-10-11.md)。当前dev/真机/provider发布验收仍未完成。


### 2A 通知投递、重试与站内回退（2026-10-11）

通知feed的`id`是站内列表、Push payload的`notification_id`及route/read使用的同一稳定身份。`GET /api/v1/frogsleep/buddy/notifications`提供当前登录人的分页元数据，不依赖设备或系统通知授权；不能把历史safe route当作当前授权，打开必须调用`.../{id}/route`。客户端已读后再次resolve，再检查账号/缓存代际，撤权或身份切换期间不得导航。重复read保留首次已读时间，重复打开不重复站内记录。

Buddy outbox与通用Push job按稳定身份和跨进程session锁串行。outbox重放始终沿用同一逻辑job，只有一条in_app与逻辑Push记录；worker在重试时重新计算当前禁用类别、静默、静音时段、冷却/预算（排除自身通知），不以原attempt跳过。进入通用队列及failed_event之后，每次实际发送、每个设备发送前仍重验app membership、当前目标、关系/方向授权、静默、Push开关和设备归属。数据库故障不被当作授权拒绝而静默丢弃。

设备确认成功、永久拒绝、processing及outcome_unknown回执写入原job的内部`_frogsleep_delivery` JSON，key只保存app/owner/platform/token哈希，不增加token明文副本。确认成功设备不会重发，失败设备继续按原job重试，provider attempt最多5次，每job至多一个待重放failed_event，已关闭或预算耗尽不会再重放。发送前先持久化processing，崩溃恢复或传输响应丢失变为`PROVIDER_OUTCOME_UNKNOWN`，停止自动重发并保留站内回退；不能把未知结果说成成功，也不保证外部provider物理恰好一次。

outbox `delivered`只表示站内/队列协调已收口；内部通用job `SENT`表示该任务停止自动处理，须结合内部outcome看provider接受、抑制、无设备或结果未知。逻辑Push delivery成功使用`provider_accepted`，不当作设备已展示；in_app `delivered`表示站内物化。无有效设备为`NO_ACTIVE_DEVICES`，不制造provider失败事件；无配置provider、可重试provider拒绝、永久设备错误与结果未知分别记录，不使用logging-only当成功。永久无效token只清当前app/owner/device，不清另一账号或app。

`POST /api/v1/frogsleep/devices`按认证账号绑定(app_id,platform,push_token)唯一活跃身份；新账号注册同token会转移归属，旧账号不能删除新主记录。068迁移扩展逻辑delivery的provider_accepted状态，069迁移保留每app/platform/token最近注册，软删除旧活跃重复，建立partial unique index；不改其他app的设备归属，不猜测guest绑定。

邮件worker每次claim/重试检查开关、有效邀请/邀请人及已绑定收件人的禁用类别/拉黑。已provider_accepted不再次投递，SES callback才更新delivered。过期processing及已发请求后响应未知进入`dead_letter/PROVIDER_OUTCOME_UNKNOWN`，等待核查，不盲目自动重发；已知可重试失败最多5次，配置/永久拒绝停止。静音时段是Push中断偏好，不自动静默异步邮件；总禁用/邀请类别禁用适用于已绑定收件人的邮件。

本机测试/迁移/复现见[通知收口验证记录](docs/frogsleep-phase2a-notification-closeout-verification-2026-10-11.md)。邮件真实送达、APNs/FCM当前配置、真机deep link及dev/发布仍须单独验证。

设备历史若最新注册时间并列，069停止这些冲突token的活跃绑定，等待当前账号显式重新注册；不通过随机ID猜当前使用人。PG已验证并列停用、重新注册与旧主不能删除新主。

### Sleep 私人报告同步（2026-10-11）

个人报告 API 以稳定 snapshot_id 幂等保存；新增本人 detail/PUT/DELETE、personal-sync/state、固定边界 restore、提交有序 changes，并将 report_preferences 接入相同修订协议。历史 GET 使用完整数据库分页，无前500条截断。写入支持 X-Sync-Epoch、Idempotency-Key、If-Match，409冲突/410墓碑不可盲目覆盖或复活。旧无epoch兼容仅限未重建的账号。范围已扩展到原始终态睡眠、报告和报告偏好，并支持独立凭据的游客云升级；客户端2B恢复仍需双端验收。接入细则、保留策略、开关和回滚见 [私人同步专题](docs/public-frogsleep-personal-sync.md)。

### FrogSleep 共享读取的身份与撤权边界

`/api/v1/frogsleep/buddy/relationships/:id/grants` 与受保护摘要读取使用关系参与者、域和定向 grant 校验。共享读取在初次授权查询后重新检查关系仍 active/accepted、双方未屏蔽、授权仍 granted 且版本未变化；读取途中暂停、解除、撤权或撤权再授权，旧读取不得凭最初状态放行。使用现有 403/404 安全错误或摘要 redacted 占位，不新增对第三方可见的关系详情。

本次校验不承诺撤回已发送的 HTTP 字节；客户端必须在 UI 和持久缓存提交前复核账号、关系/授权代次、请求序号及期限。A→B→A 或撤权→恢复均不能复用旧请求。新读取可使用新授权重新获取。客户端本地搭子开关关闭应取消同步并清共享缓存；服务端能力开关停用普通增长/通知路径时，暂停、撤销等安全命令仍应可用。单域接受与 grant 是独立协议动作，Bundle 不能隐式授予另一个域。

### FrogSleep 二期：游客绑定上传及账号删除（A03/A10）

沿用 `POST /api/v1/frogsleep/focus/sessions` 与 `POST /api/v1/frogsleep/product-data/sleep-reports`，不增加并行上传通道。上传 owner 始终来自 FrogSleep 会话；可选 `owner_user_id` / `ownerUserId` / `user_id` / `userId` 若与登录主体不一致返回 `403 AUTH_APP_SCOPE_MISMATCH`，不能把旧账号作业改归当前账号。

- 专注历史记录提供稳定 `session_id`（兼容 `sessionId`），按账号+类型+记录 ID 去重；相同内容重试返回原结果。带 `binding` 的 completed/abandoned/interrupted/cancelled 确认导入记录内容不可变，更换终态内容返回 `409 REQ_INVALID_BODY`；未带 `binding` 的既有专注上报仍支持同 ID 修正并保留服务端 ID 和创建时间。睡眠报告使用稳定 `snapshot_id`（兼容 report_id/id），统一保存在私人同步仓库；相同内容幂等重试，修正已有报告必须通过私人同步协议携带当前 revision，否则返回 `409 FROGSLEEP_SYNC_REVISION_CONFLICT`。不同账号的相同本机 ID 互不覆盖。查重不受列表分页限制。
- 可选 `binding: {owner_user_id, job_id, confirmed_at}` 表示用户确认的导入作业。owner 必须等于当前主体；job_id 非空，confirmed_at 为 ISO 时间。更换作业 ID不会重复导入同一条记录。绑定专注记录必须是终态、有稳定 ID和原始开始/结束时间，否则返回400。客户端只发送用户确认的类别、日期与记录；设备状态、未完成锁定和运行中会话不迁移。服务端不能以这份 metadata 代替客户端的真实确认界面。
- 旧专注调用未提供记录 ID 时保留 append 行为；运行中状态仍走原有通道，不以终态去重规则改变生命周期。绑定上传不得使用这个兼容分支。存量已重复的数据不在本次自动删除。
- `DELETE /api/v1/frogsleep/me/account` 保持既有响应，清理 FrogSleep 数据并撤销其凭据，保留 Zook 全局身份和其他产品。新增清理规范化分域关系、双方授权、邀请决定/邮件任务、相关通知；释放搭子的领域占位并推进版本。清理与 membership 更新在事务内完成，数据库失败回滚。删除与领域命令使用同一 slot 锁边界；旧接受重放不能恢复已删除关系。
- 删除成功后旧 token 再次请求返回401，不提供使用失效 token 的成功重放；数据清理可重复执行且无跨产品副作用。外部提供方已接收的邮件/推送不能撤回，待发送任务清理及发送前权限校验仍是边界。以上本地测试不等同于生产部署或双端整体联调。


### 2026-10-18 整合后的 Sleep 边界补充

- `GET /api/v1/frogsleep/focus-buddy/stats/week`（以及兼容 `/focus/stats/week`）支持 `week_start` / `weekStart`，按该周返回统计；非法日期返回400。
- `GET /api/v1/frogsleep/product-data/sleep-reports` 的 `since` 严格筛选 `recorded_at > since`，游标绑定该筛选和固定读取边界；后续分页须重复同一时间（等价ISO表达可规范化）。筛选改变返回409，非法时间返回400。`since` 仅为报告时间筛选；修改/删除增量必须使用 `personal-sync/changes`。
- canonical关系接受后会持久化双方共八条 `revoked/version=1` 授权。PUT前必须先GET本人当前grant版本，不能固定传0；仅尚不存在的只读默认项为version0。默认revoked不代表已共享。
- 未授予共享时守护状态可显示关系，活动共享session为空；完成晨间确认的参与者不能重新accept覆盖终态。通知在入队和实际投递前重验接收方睡眠偏好。
- 共同目标调整不能跨Sleep/Focus域；共同活动必须双方完成真实记录才计完成。周报进度来自终态专注和本人晨间确认，不采信客户端声明的累计贡献。撤权后目标列表省略不可访问项，活动命令仍拒绝。

能力范围、分支整合及当前验证限制见 [Sleep审计](docs/sleep-api-capability-audit-2026-10-18.md)。

### FrogSleep 首次共同完成（P0，本地未发布）

- 搭子中心、目标、专注与睡眠读取同一逐域关系事实；新关系默认关闭各类分享，显式授权后才可操作。活动/目标必须匹配关系域，`adjust` 也校验。
- `POST /api/v1/frogsleep/buddy/joint-activities/{activityId}/start`：接受后参与者各自开始，开始时间持久化、重试不重置。接受后有效期36小时；先完成或由发起人取消当前活动，再开始新的同域活动。
- `payload.participant_progress` 按用户 ID 返回 `status: pending|started|completed`、`completed_at`、`minutes`。只有双方实际完成才更新活动 `completed` 并产生去重通知。接受、点击完成或暂停今晚均不等于共同完成。
- 专注按开始后真实 `completed` 会话且分钟达到 `planned_minutes`；`session_id` 是当前账号内稳定身份，重传返回已有记录，不重复计数。分钟上限取上报分钟与实际起止时长较小值，未来/未完成源不计。睡眠按本人 `morning_completed` 原始事件，不用对方摘要推定。
- 目标只累计双方接受之后、目标时间窗内的对应域真实记录。分钟求和；天数以目标时区自然日去重；鼓励按发送自然日去重。`sleep_schedule_days` 当前表示完成共同睡眠的天数，不代表按时入睡，三端显示为共同睡眠天数。暂停后冻结截止时间，双方达标自动完成。
- 共同活动读取与目标读取可修复离线重试后遗漏的衍生状态；真实会话写入同样触发刷新。撤权/解除后不返回受保护内容，个人专注保存不依赖共享权限。


追加整合：共同目标从双方接受时开始计数，暂停后冻结进度；共同活动以真实完成时间归属周窗口，超过期限且未完成才失效。共同睡眠按每位参与者持久化的事件时间归属完成事实，之后另一人的事件不能改写先完成者的日期。canonical关系（包括已撤销关系）遮蔽同一参与者/域的旧兼容关系，避免旧记录重新显示或绕过撤权；解除/拉黑仍清理被遮蔽的旧事实。私人专注列表及周统计读取完整数据库记录，不因旧500/200条上限截断。

### FrogSleep 原始睡眠同步与可信游客升级

原始睡眠 `sleep-sessions` 支持 completed/cancelled/interrupted 终态、结构化事件和128 KiB以内私有历史；所有写入/删除必填 X-Sync-Epoch、Idempotency-Key，修正/删除要求 If-Match。单条响应为 data.sleep_session；分页和统一 restore/changes 包含 sleep_session 种类及墓碑，不能恢复为活动设备锁。详见 [私人同步协议](docs/public-frogsleep-personal-sync.md)。游客凭据只以哈希持久化，来源与目标锁定后一次迁移，最多10,000个最新资源/32 MiB，不截断。独立凭据、明确确认、回执重试及会话撤销见 [游客升级协议](docs/public-frogsleep-guest-upgrade.md)。

### FrogSleep 浏览器同步预检

允许的 Web Origin 发起 `OPTIONS` 预检后，服务端允许 `GET/POST/PUT/PATCH/DELETE/OPTIONS`。个人同步的 `Authorization`、`Content-Type`、`X-Sync-Epoch`、`Idempotency-Key`、`If-Match` 可用于跨域请求；响应会反映浏览器声明的请求头，默认请求头列表也包含这三个同步头。`PUT` 修正睡眠原始记录、报告和偏好不应被浏览器预检拦截。Origin allowlist、鉴权和账号归属规则仍独立生效。原始记录和升级协议见 [私人同步](docs/public-frogsleep-personal-sync.md) 与 [游客升级](docs/public-frogsleep-guest-upgrade.md)。

私人同步与游客创建/升级由资源服务拥有数据库事务，HTTP 错误转换在其提交/回滚之后执行；升级冲突不能留下已迁入的部分记录。SQL 提交后才撤销游客会话；会话清理失败时可保留原请求重试，不能把5xx视为未提交。dev 专项入口与可删账号边界见 [验收记录](docs/frogsleep-dev-personal-sync-acceptance-2026-10-18.md)。


## LightTick 共享行动计划

新增 `/api/v1/lighttick/action-plans`、`/action-plans/{id}/operations`、执行记录、复盘及AI历史、日历、`/action-link-tickets` 和受信 `/grow-bridge`。正式账号公共登录鉴权；功能开关 `LIGHTTICK_ACTIONS_ENABLED=1`，未开启返回503。完整方法、字段、幂等、签名、接管恢复与错误语义见 [共享行动计划接入](docs/public-lighttick-actions.md) 和 canonical OpenAPI。


### FrogSleep 异步搭子留言与小花（V1，受控发布）

所有接口使用 FrogSleep bearer/app membership，canonical 前缀 `/api/v1/frogsleep/buddy-support`，响应为统一 `code/data/requestId` 信封并携带 `data.server_time`；成功响应 `Cache-Control: no-store`。
### LightTick 独立记录（Grow I1）

注册 LightTick 成员以 Token 中的 app/user 归属访问，无需 goal/plan；游客仅在客户端暂存。记录不会自动进入 AI 上下文。

| 方法 | Canonical 路径 | 结果 |
|---|---|---|
| GET | `/api/v1/lighttick/records` | `items,has_more,next_cursor`；q/date/archived=false,true,all/limit(1–200)/cursor；日期降序后按 ID 降序，游标固定 owner 与筛选 |
| GET | `/api/v1/lighttick/records/{recordId}` | 当前记录，他人或未知 ID 为 404 |
| PUT | `/api/v1/lighttick/records/{recordId}` | 客户端稳定 ID，base_version=0 创建；之后使用当前版本 |
| GET | `/api/v1/lighttick/records/{recordId}/versions` | 含归档/恢复操作的不可变历史，版本倒序 |
| POST | `/api/v1/lighttick/records/{recordId}/archive`、`/restore` | body: `{base_version}`，产生新版本 |
| GET | `/api/v1/lighttick/records/export` | format_version=1、exported_at、records[{record,versions}]，含归档及全部历史 |

PUT 原文字段 raw_text（非空，最多 10000 UTF-16 code units），record_date 为真实 YYYY-MM-DD；prompt_kind 为 free/learning/difficulty/decision，guided_answers 可选（最多12项，每值2000字符），tags 可选（最多20项，每项50字符）。采用整理 adopted_summary 需提供 summary_basis_version（1至base_version）；本轮不生成 AI 整理。

所有写请求必须携带 8–128 字符 Idempotency-Key；同键同请求返回原结果，不再增加版本或变化；同键更换正文、对象或操作返回 LIGHTTICK_IDEMPOTENCY_MISMATCH(409)。陈旧版本为 LIGHTTICK_VERSION_CONFLICT(409)，输入不得自动覆盖。写入、历史、请求结果与 sync change log 同事务；sync/pull 返回 entity_type=record 的完整快照，sync/push 仍仅承载已有任务事件。LightTick 应用删除覆盖新表、历史、操作及变化日志，其他产品保持原归属。无旧 Grow 数据迁移或账户自动合并。


### Grow 独立记录交接（默认关闭）

- `POST /api/v1/lighttick/record-link/tickets`：正式账户生成五分钟记录连接码；`GET /record-link/status` 返回该账户当前阶段。与 action-link 的计划授权分开。
- `POST /api/v1/lighttick/record-bridge`：仅信任配置的 Grow 实例和服务端登录 subject。HMAC 签名覆盖实例、subject、秒级时间、nonce 和递归排序的紧凑 JSON；窗口 ±120 秒，nonce 入库防重放。原生端不能自行声明 Grow 身份。
- 流程：preview → claim → stage（原生查询、同步和导出均不可见）→ 来源持久化写屏障和精确备份 → 签名 frozen 回执 → activate。binding、operation、快照 SHA256、目标 owner 必须一致；激活、历史和变更日志在同一个 owner 事务内提交。响应丢失使用相同操作和快照重试，不覆盖之后的新编辑。
- `cancel` 仅允许 prepared/staged，取消确认后来源可恢复写入；active/readonly 禁止取消。已激活回退使用 `POST /record-link/readonly` 返回 `{phase, export}`：目标停止写入并导出最新完整状态，来源继续冻结，不能用交接前快照直接回写。
- 交接包最大 4 MiB / 10000 条，包含所有归档记录、实际存在的版本、当前观察快照、AI 私人历史与安全的操作元数据。旧版未存下的版本须在 `source.missing_versions` 明列。原始结构保存在 owner-only `source_history`，完整导出一并返回；不会伪造缺失历史。凭据字段不得进入包。
- 转入记录的 `source` 只由服务端写入；客户端编辑不得提交该字段。原文、日期、提问类型、回答、标签和已采用整理保持独立于目标。AI 历史在本阶段只读，桥接不能触发新 AI 生成。
- 记录、版本、来源历史、stage 备份、连接码及绑定随 LightTick app-scoped 账户删除清理；原 Grow 只读备份的独立删除仍由 Grow 账户负责，删除目标不会重新开放旧来源。
- 部署配置：Zook `LIGHTTICK_RECORD_HANDOFF_ENABLED=1`、`GROW_RECORDS_SOURCE_ID`、`GROW_RECORDS_BRIDGE_SECRET`（至少 32 字符）；Grow 使用相同来源 ID 和密钥，加 `LIGHTTICK_BRIDGE_URL`。只允许 HTTPS，localhost 合成验收可用 HTTP。密钥只留在服务端。未配置或网络错误时保持当前写入归属并保留输入。
- 记录写入在 owner 锁内复核 ACTIVE user/membership，避免删除与在途写入交错后重建数据。桥接每次也在锁内复核正式账户访问资格。

旧 Grow 历史版本未记录 `summary_basis_version` 时，不从最新记录推断旧依据；规范投影可省略该历史版本的整理字段，原始 `adopted_summary` 完整保存在 `source_history.private_history.versions`，被省略的版本号在 `private_history.normalization.summary_basis_missing_versions` 明列。当前观察快照使用其实际保存的依据。

`/api/v1/lighttick/action-plans` 及 `/schedules`、operations、执行记录、复盘/AI历史和日历已对齐P0 v2字段与内部完成语义。正式账号公共登录鉴权；`LIGHTTICK_ACTIONS_ENABLED=1`启用读取，另需显式 `LIGHTTICK_ACTIONS_V2_ENABLED=1` 才开放写入、新连接码和 Grow v2 接管。行动POST须声明 `X-Grow-Action-Schema: 2`；默认关闭时仍返回409/CONTRACT_UPGRADE_REQUIRED及CONNECTION_WRITES_DISABLED，旧版本始终拒写。原生消费者在本地候选适配，真机和生产发布另验。完整字段、错误码和边界见 [共享行动计划接入](docs/public-lighttick-actions.md) 和 canonical OpenAPI。

### LightTick：Grow 私有来源证明与可靠回执（C2）

`POST /api/v1/lighttick/grow-bridge` 增加签名 source-context/source-confirmation/source-receipt/source-reconcile。仅已有 active 绑定和活跃注册会员可用；服务器生成的 article_read/lesson_completed 证明通过私有 outbox 投递，按不可变事件 ID/hash 去重，丢响应后查询/重放，running 结束后核对原事件完成。origin 证明保留原计划日期/时区；不复制正文/笔记。新增稳定错误 SOURCE_EVENT_CONFLICT、SOURCE_PROOF_INVALID、SOURCE_DELIVERY_UNAVAILABLE；详细字段、状态与恢复见 [共享行动协议](docs/public-lighttick-actions.md#c2-私有来源通道2026-10-21) 和唯一 OpenAPI 的 LightTickActionSource* schemas。

默认不放行普通 action 写入、新配对或 v2 接管；2026-10-25 独立 v2 开关与消费者适配见行动协议当前接入节，生产尚未部署。验收见 [C2 验证报告](docs/verification/lighttick-source-delivery/README.md)。

### LightTick 行动接管快照 v2（默认关闭，显式启用）

唯一 OpenAPI 新增 `LightTickActionHandoffSnapshot/Event`，覆盖行动、执行事实、复盘、总结、旧操作回执、提醒 claim、来源清单和确认事件。内部预检/原子导入验证身份、摘要、目标版本及整个关系图，同快照重试返回原回执；不新增公开预检端点。公开 grow-bridge import/claim、普通连接写入和新配对默认关闭；显式 v2 开关启用后由三模式消费者接入，旧消费者仍拒写。私有切换协调、来源确认屏障、不可变备份与故障恢复已隔离验收；新增 LightTickActionHandoffReceipt 严格区分预检和导入回执，并将迁移事件接入既有 C2 完成核对。目标版本冲突用 REVISION_CONFLICT / HANDOFF_TARGET_VERSION_CHANGED 拒绝，pending 仅可对同一备份重预检；未恢复来源发布日志会阻断冻结。2026-10-25 已将同一内部服务接到显式启用的受信 bridge 预检/导入动作；默认门禁和旧客户端拒写仍保留。原生/真实双端与生产放行仍待完成，不能据内部通过迁移真实账号；最新证据见 docs/verification/lighttick-handoff-cutover/README.md。字段与验证边界见 [行动协议](docs/public-lighttick-actions.md#c3-内部快照-v22026-10-21公开接管仍关闭)。


### Grow 手机学习计划进度（本地候选）

`GET /api/v1/lighttick/action-plans/learning-progress` 读取正式账号本人已绑定 Grow 来源的最近快照，无快照返回 `data.progress:null`。有快照包含来源修订/观察和接收时间、配置网页地址、正式计划及阶段的总课数/发布数/本人学完数/百分比；不含课程正文、笔记、反馈或模型输出。匿名与游客不能读取私人进度。源每30秒通过受信 `grow-bridge action=learning-progress` 检查并持久重试投递，绑定、修订、摘要及阶段数量必须匹配；不接受客户端自报完成数。协议、配置、H5分工与开关见 [行动协议当前接入](docs/public-lighttick-actions.md#2026-10-25-原生执行及学习计划进度)。

### 2026-10-25 Grow 原生课程只读接入

`GET /api/v1/lighttick/learning-library` 返回本人当前绑定且已另行授权的课程目录；`GET /api/v1/lighttick/learning-library/{lessonId}` 返回正文、来源参考、内容版本和来源学完状态。需要 lighttick 正式账户 Bearer 与有效成员身份，禁用服务返回503；未授权目录为空，正文404。仅投影已发布内容，不含笔记/作答，不产生完成。正文版本绑定 content+references 的 canonical SHA256，课程ID不随标题改名变化。

可信 Grow 源通过既有签名桥接 `action=learning-library` 推送，需 schema 2、相同已认领的 binding（可处于只读 staged 阶段）、单调 source_revision、observed_at、consent_enabled 和有界 lessons。授权单独在 Grow 确认，旧行动/记录授权不扩大。重放同版本同摘要幂等；篡改、过期绑定和乱序拒绝。最多200节、每正文/参考100000字符、整包4MiB。独立可重建投影表不膨胀行动工作区，产品账户删除覆盖镜像。原生每账户有界缓存、同版本阅读位置；撤回后在线清理，离线旧缓存须设备清理。默认 v2 写开关不变，不推送私人正文到未授权账户。

只读课程连接允许使用已认领但未接管行动的 staged binding：只有显式阅读 scope 可读写课程镜像，其他行动/来源操作仍要求 active，不能因此绕过 R20 或行动冻结/接管门禁。
### FrogSleep 异步搭子留言与小花（V1，本地实现，未部署）

所有接口使用 FrogSleep bearer/app membership，canonical 前缀 `/api/v1/frogsleep/buddy-support`，响应为统一 `code/data/request_id` 信封并携带 `data.server_time`；成功响应 `Cache-Control: no-store`。

| 方法 / 子路径 | 输入与结果 |
| --- | --- |
| GET `/center` | `include_content` 默认true、`limit` 1–20、`cursor`；合并相同搭子，返回每域capabilities及最近收到的便签。保护个人活动时传false，只读元数据。 |
| GET `/capabilities` | 必填`relationship_id`；返回`capability`，含本人接收开关、revision、can_send、can_read_history、本人静默及next_send_at。 |
| PUT `/permissions/{relationshipId}` | `enabled`、`expected_revision`、`operation_id`；仅修改本人定向接收，返回permission。默认关闭，与数据共享独立。 |
| POST `/notes` | `relationship_id`、`operation_id`、`template_key`（可null）、`flower`、可选`context`；至少模板或一朵花，返回note及operation_id。 |
| GET `/notes` | 可选`partner_id`、`domain: sleep/focus`、`limit`1–50、`cursor`；返回notes/next_cursor。游标绑定账号与筛选。 |
| GET `/notes/{noteId}` | 返回当前仍授权且未到期的note。 |
| GET `/operations/{operationId}` | 仅本人操作回执，state为accepted/not_sent/not_found；not_found不能推断原发送失败。 |
| PUT `/operations/{operationId}/resolution` | `relationship_id`和原始`submission`快照；与发送共享事务锁，返回`operation`终态。确认先获锁则持久化not_sent，迟到发送拒绝；发送已提交则accepted。 |
| POST `/notes/{noteId}/acknowledgement` | `operation_id`；接收者单次显式收下，返回note_id/acknowledged，不创建反向留言。 |

模板固定 `focus_start_small/focus_keep_pace/focus_effort_seen/focus_restart/sleep_goodnight/sleep_no_rush/sleep_morning/sleep_support`，同域匹配；发送不接受domain/template_version/custom_text等额外字段。context仅支持同关系`{type: buddy_share|buddy_joint_activity,id}`且双方仍有对应数据授权；查询时撤回上下文不影响普通模板与花。无context不要求摘要/活动共享。

滚动24小时同一发送人→接收人跨两域最多3条成功留言；重试不重复扣额。配额429 `BUDDY_SUPPORT_LIMIT_REACHED`返回本人`next_send_at/retry_after_seconds`；revision和异载荷操作冲突409；已封口操作409 `BUDDY_SUPPORT_OPERATION_CLOSED`；暂停、拉黑、解除、跨对象或无接收许可统一404 `BUDDY_SUPPORT_UNAVAILABLE`。模板/自由文字错误400。本人已持久化的操作终态可在关系解除后通过resolution确认，仅返回state/resource_id，不恢复正文；尚未建立终态时仍需当前可用关系。旧focus messages及growth encouragement/praise/support在试点关系上409 `BUDDY_SUPPORT_UPDATE_REQUIRED`，不能绕过许可。

启用需先应用迁移075并配置 `FROGSLEEP_BUDDY_SUPPORT_ENABLED=true`、生产 `FROGSLEEP_SUPPORT_CURSOR_SECRET`（独立随机密钥，所有实例一致）。开关关闭时center返回enabled=false，其余support资源404；持久policy仍阻断试点旧写。受控内部`BuddySupportCommand.enroll`选择已验证双端版本的关系，不提供公开自动enroll接口，GET不写policy；enroll不替用户开启许可。首次试点需运营明确选定关系并验证双方兼容，当前未执行生产enroll。

内容30天到期即时不可读，worker每轮批量物理清理1000条及31天前操作；删除FrogSleep账号同时清理双方相关便签/许可/操作。V1发送和收下均不创建Push、邮件或interaction_received通知，客户端不得自动重发未知操作。原focus消息7天生命周期保持不变。


2026-10-24 support补充：仅服务端记载去重的`frogsleep_support_sent/acknowledged/receive_changed`事实，客户端公共analytics入口不接受这三种事件。元数据仅domain、花/模板类别或本人enabled布尔值，不采集正文、template_key、搭子ID、当地观看事实或上下文。统计失败不回滚已提交业务；不会建立通知。邀请页勾选后仍须先建立关系，再单独提交接收许可；不符合已验证试点资格时保持关闭，显示关系已连接/留言授权待重试。

留言契约的 Swift/Kotlin/Zook 同源测试 fixture 位于客户端仓库 `contracts/fixtures/buddy-support-v1.json`；通过 `scripts/sync-buddy-support-fixture.py --check --zook-root /Users/hao/Documents/project/Zook` 校验快照，Zook 回归 `test/unit/frogsleep-support-contract.test.ts` 验证模板、域和毫秒日期。

试点观察准备：`node --experimental-transform-types scripts/frogsleep-support-observation.ts docs/frogsleep-support-observation-input.example.json` 仅处理离线聚合；五项护栏必须是显式有效值，每组需真实完整 14 日数据及匹配的合格展示来源。缺失/无效返回 `not_ready`（退出码 2、guardrail=null），不按 0 处理；样本不足为 `insufficient_sample`（2），完整输入护栏越界为 `stop`（3），`review`（0）也不是发布通过。当前可信展示来源目录为空，输入不能自行注册，空示例及历史无来源整数输入都未就绪。始终 releaseReady=false、improvementClaim=false，不上传浏览、不开放 cohort。输入字段、来源注册边界与人工复核要求见[观察工具说明](docs/frogsleep-support-observation.md)。

### BodyLog account, invitation and retention integrity (2026-10-28)

Canonical prefix: `/api/v1/bodylog`. All operations below require a valid Bearer token with active BodyLog app membership; `X-User-ID` and device identifiers never authenticate a caller. Responses use `{code:"OK",data,...}`. Disabled route families return `404 BODYLOG_FEATURE_DISABLED`. OpenAPI: `api-contracts/openapi/bodylog/api.yaml`.

- `GET /invitations/preview?code=XXXXXX` or `?token=...`: exactly one locator; returns only `intent`, `code`, `expiresAt`. It does not bind an account or disclose the inviter's identity/device. Invalid/expired/revoked invitations return 410.
- `POST /invitations/attribute`: `{installId,token}` or `{installId,code}`. The same account, invitation and installation confirm the original attribution, including after revocation/expiry. Changing any binding returns 409. Self/same-device/block checks continue to apply. All growth intents produce `/i/{token}`; `/b` and `/g` remain relationship namespaces.
- `DELETE /invitations/{token}`: owner-only, idempotent `{revoked:true}`. Revocation blocks new attribution and preview without erasing confirmed prior attribution.
- `POST /invitations/progress` remains compatible with `{date,timezone}` but dates alone never qualify a user. The server reconciles completed local-goal missions saved by the seven-day aggregate service; aggregate corrections update unqualified invitation progress. Three distinct eligible days qualify once. Qualification and both promotional grants share one database transaction. The current reward remains **one day per eligible recipient**, with at most three inviter awards per UTC calendar month. Previously emitted awards are immutable; this is privacy-minimized client aggregate evidence, not independent verification of sensor data.
- `POST /buddies/encouragements` is the durable protocol route and requires a stable `Idempotency-Key`; older deployments return 404 without writing. This prevents rollback from silently downgrading a pending delivery. `POST /buddies/encourage` remains compatible and supports optional `Idempotency-Key` (`[A-Za-z0-9_-]{1,128}`). Same sender, pair, key and payload return the persisted original receipt, across concurrent application instances and restarts. Changed content returns `409 BODYLOG_EVENT_CONFLICT`. Blocked/dissolved relationships cannot receive new messages. Block also stops check-in broadcast, listing and feed access. Legacy callers without a key retain non-idempotent semantics.
- `GET /missions` and `GET /rewards`: account-scoped arrays merging the actual seven-day plan and invitation sources. Claimed historical badges remain in the ledger. Seven-day claims continue through the existing plan reward claim route; invitation rewards issue automatically; campaign rewards require reviewed participation.
- `GET /entitlements`: `{effective:{isPremium,sources,premiumUntil},promotional:[...]}`. Paid subscriptions and promotional grants are separate records, including invitation, campaign and stable buddy/group milestone sources. Only a continuous currently active interval extends `premiumUntil`; queued future grants cannot bridge an entitlement gap. The same effective entitlement controls server-side Buddy/Group Premium quotas. App-data deletion removes only that account's BodyLog ledger.
- `GET /campaigns/active`: `{campaigns:[]}` if unconfigured. Campaign definitions come from the admin-managed `bodylog.campaigns` JSON array, not client payloads. Supported operations: `POST /campaigns/{id}/join`, `GET /campaigns/{id}/participation`, `POST /campaigns/{id}/submit` with `{platform,url}`, `POST /campaigns/{id}/claim`. Submission stores a public HTTPS URL for manual review; it never fetches a submitted URL or trusts client approval. OAuth verification is not offered. Duplicate/invalid configuration fails closed. A confirmed claim remains replayable after the campaign closes, with the original active/queued/expired receipt.
- `POST /retention/events`: `{eventId,name,properties,timestamp,consent:true}`. Closed event and value allowlists are in OpenAPI. No habit names, health values, free text, invite tokens or client-chosen identity/variant are accepted as event properties. Event IDs deduplicate per authenticated account. `GET /retention/assignment` returns the server-assigned experiment ID/variant; default is disabled/control. `bodylog.retention-experiment` uses `{id,enabled,treatmentPercent,design}` with treatment limited to 0–50%; enabling requires a validated pre-registered design, mature sample target, observation windows, owner and guardrails. Incomplete or invalid config disables enrollment; see the internal experiment plan for operational ownership. Client consent is optional, account-scoped, off by default and checked again at transport dispatch. The local queue is capped at 100 events/seven days and cleared on opt-out/logout. Completed-plan exposure anchors UTC D1/D7 observed goal-action retention; immature cohorts have null rates. Collection and assignment do not establish a retention benefit without a deployed, mature experiment.

`GET /public/config` adds capability booleans `buddyDeliveryV2`, `invitationManagement`, `retentionLedger`. They advertise the implemented contracts and do not replace permission gates. Clients must keep conservative behavior when a capability is absent. This source change does not certify that any public deployment exposes these capabilities.

### BodyLog browser invitation handoff (2026-10-28)

The public HTML routes `/i/{token}`, legacy `/invite/{token}`, `/b/{pairId}` and `/g/{groupId}?token={token}` provide an explicit `bodylog://` open button and an installation/return-to-original-link fallback. Opening HTML never attributes, accepts a relationship or claims a reward. `/invite-code?code={six-character-code}` opens `bodylog://invite-code/{code}`; the app stores it as a code and validates through the authenticated preview/attribution contracts. No store listing ID is guessed. Pages are no-store/no-referrer/noindex, run no script, and expose no inviter profile. Invalid path/token/code input is rejected.

The AASA document includes `/i/*`, `/invite/*`, `/b/*`, `/g/*` and `/invite-code`, fixed to `LTN9Y4UXN3.com.youwoai.habittap`. Actual TLS, proxy hosting, signed app association and installed/uninstalled behavior remain deployment gates. Use `deploy_configs/nginx/bodylog-links.conf.example` inside the actual HTTPS host, selecting the correct slot; never proxy these routes to the Admin SPA fallback. Disable URL access logs for token-bearing paths. Client-side link support or an API unit test alone is not proof of public-domain association.


Buddy pair responses now include optional-compatible `canAcceptInvitation:boolean`, computed for the authenticated viewer: false for the inviter, active/dissolved/expired pairs and legacy pairs without an addressed inviter; true only for the pending recipient. It is a UI affordance, not permission to bypass the accept endpoint. Existing acceptance authorization remains authoritative.

## LightTick 阅读发现（AI 找文章）

`POST /api/v1/lighttick/reading/discovery` 在全网为读者找文章，与文章库本地搜索（`GET /api/v1/lighttick/reading/articles?q=`）是两条独立链路。请求体 `{query, topic?}`：`query` 1–128 个 Unicode 字符（如「最近科技热门」或自由主题），`topic` 可选、≤40 字符，会并入搜索词并作为默认分类。

链路：配置的网络搜索上游取候选 → AI 场景 `lighttick.reading_discovery.v1` 只做筛选、中文摘要与归类。两条诚实边界：URL 与标题永远来自搜索结果，模型只能按 1 起序号引用，不允许自造链接；模型失败或超预算时降级为 `basis=search_only`，原样返回搜索摘要（`reason` 为空），不假装筛选过。响应 `{query_used, basis, searched_at, candidates[]}`，`basis ∈ ai_curated | search_only`；候选含 `title/url/source(主机名)/summary/topic/reason/excerpt/published_at(可空)`。`excerpt` 是搜索上游在 `need_content=true` 时带回的正文节选（≤2000 字，可能被截断，上游没给时为空串）；收录时按 `body_kind=excerpt` 存入文章正文，不得标成全文，导读依据仍按服务端判定为 `summary`。AI 判定没有值得读的文章时返回 `ai_curated` 空清单。

同步接口，搜索上游默认 10s、模型默认 25s，客户端应按最长约 35s 等待。错误：422 `REQ_FIELD_INVALID`（query/topic 非法）；502 `READING_DISCOVERY_UPSTREAM_FAILED`（搜索上游失败，不产出假候选）；503 `READING_DISCOVERY_UNAVAILABLE`（未配置或未启用）；401/403 沿用 LightTick 鉴权与访客限制。

搜索上游启停、baseUrl、限额走版本化运营配置 `lighttick.reading_discovery`（`enabled/baseUrl/secretRef/maxResults/upstreamTimeoutMs`），凭证经既有密钥管理按 `secretRef` 解析，不进 env。本接口不写入文章库；收录候选仍走 `POST /api/v1/lighttick/reading/articles`，URL 判重规则不变。判重时若旧文章只有链接、本次候选带回了节选或正文，会顺带把正文补上（`body_kind` 按实际内容升级），已收录的旧链接因此也能站内读。

## LightTick 文章库整理：归档、在读筛选与「换一篇」（2026-11-30）

文章库新增归档：`PATCH /api/v1/lighttick/reading/articles/{id}` 的请求体多一个可选 `archived:boolean`，与 `base_version` 一起走版本校验。`archived:true` 首次归档时写入 `archived_at`（`timestamptz`，已归档重复归档保持原值），`false` 清空。归档是整理动作，不改标题/正文/版本语义之外的任何内容，也不删除文章；`DELETE` 仍是真删除。

归档文章默认不出现在库里：`GET /api/v1/lighttick/reading/articles` 的 `filter ∈ all|with_feedback|unread|reading|read|archived`，`all`（默认）与 `unread` 会排除归档，只有显式 `filter=archived` 才返回归档集合；`reading` 表示「有进度但没读完」（`position_ratio>0` 且 `completed_at` 为空）。列表项与详情都新增 `archived_at`（未归档为 `null`）。归档文章不参与「今日三篇」候选，也不计入未读数。

新增 `POST /api/v1/lighttick/reading/daily/replace {ordinal, date?}`：把当天第 `ordinal`（1–3）条换成下一篇可推文章。排除项与首次选文一致——今天另外两条、近 7 天推过或已读完的文章、已归档文章；排序用 `{businessDate}:replace:{ordinal}` 作盐，避免换出来还是同一篇。成功返回与 `GET /reading/daily` 相同的 `{business_date, timezone, items, shortfall}`，调用方可原地重渲染。池子为空时返回 `409 READING_DAILY_NO_CANDIDATE` 且不做任何修改；当天该序号不存在返回 404 `LIGHTTICK_RESOURCE_NOT_FOUND`；`ordinal` 非 1–3 整数或 `date` 非法返回 422/400 `REQ_FIELD_INVALID`。

## LightTick 站内阅读：抓取正文（2026-11-30）

`POST /api/v1/lighttick/reading/articles/{id}/content` 把已收录文章的公开网页抓回来，抽出正文并以 `body_kind=full` 存入库，客户端不用再跳出站外。请求体可选 `{force:boolean}`：已有全文时默认不重抓（人工粘贴的正文更可信），要刷新才传 `true`。成功返回 `{article, fetched:{chars, at}}`，其中 `article.body_fetched_at` 记录抓取时间（人工粘贴保持 `null`）。

HTML 正文抓取成功时，文章详情和抓取回执可同时包含可选的 `article.body_markdown`，用于站内展示标题、段落、列表、引用、强调和代码。既有 `article.body` 保持纯文本，供导读和旧客户端消费。旧文章、手工正文、纯文本来源或超过格式上限的网页仍可直接读纯文本。修改正文、正文类型或来源 URL 后，先前的格式快照随之失效。

`article.body_language` 返回从正文识别的语言，信息不足时沿用文章语言。既有 `POST /reading/articles/{id}/guide` 对中英文文章生成简体中文总结和分析，标明全文或摘要依据。新增 `POST /api/v1/lighttick/reading/articles/{id}/translation`，传入当前文章 `{revision,start,end}`。零基 UTF-16 范围按 `body_markdown` 或 `body` 计，最多 4000 个字符单元。服务端仅发送当前账号的所选英文片段，模型使用阅读导读的路由配置并沿用个人模型设置。返回 `{translation,notes}`，文章变更返回 409，翻译结果不写入文章。

`POST /api/v1/lighttick/reading/discovery` 可传 `source_domain` 指定一个来源域名，结果仅包含该域名及其子域名。返回的 `search_status=no_matches` 表示搜索范围内没有候选，`ai_failed` 表示 AI 筛选失败并返回了原始候选。搜索服务失败仍走明确的 502。

`GET /api/v1/lighttick/reading/discovery/sources` 返回默认国内外来源的 `domain/name/language`。`POST /api/v1/lighttick/reading/discovery/stream` 复用搜索请求，并补充实时发布源和主题精选。`{mode:"recommendations"}` 在不输入关键词时读取近期文章及精选，排序依据是来源与发布时间。响应为 NDJSON，每行一个事件。检索阶段发送 `{type:"progress",stage:"searching"}`，实际获得候选后发送 `{type:"progress",stage:"screening",candidate_count}`，以 `{type:"result",result}` 或 `{type:"error",code}` 结束。`coverage` 区分全网服务是否成功，`search_status=source_matches` 表示 AI 未选出条目时展示仍匹配关键词的默认来源文章。

抓取边界写在接口里而不是文档里：只允许公网 http/https，`localhost`/内网段/`.local`/带账号密码的 URL 一律 422 `READING_FETCH_BLOCKED`；原站非 2xx 或 12 秒超时返回 502 `READING_FETCH_FAILED`；只抓到导航/脚本、抽不出 200 字以上正文时返回 422 `READING_FETCH_EMPTY`，原有摘要或节选保持不变，不写半截内容。响应体最大读取 2 MB，正文最多存 20 万字符；不执行 JS，需要登录或强前端渲染的页面通常抓不到，属于已知限制。

## 药盒子（Yaohezi）账号接入

公共账号校验仅接受服务端签发的完整 opaque credential；追加分段、非 URL-safe 签名、缺失或类型错误的内部声明均返回 `401 AUTH_INVALID_TOKEN`，不应触发客户端无限刷新。客户端不读取这些内部声明，沿用响应中的有效期和 user 信息。

药盒子使用独立 `appId/productKey=yaohezi` 和 `/api/v1/yaohezi/*`。服务端仅在显式设置 `YAOHEZI_ENABLED=true` 时注册默认产品角色/配置并启用账号路由；未设置时保持关闭，不随部署 slot 自动开启。已有部署须确认产品元数据已通过标准 seed 注册。

App 通过公共 `/api/v1/auth/login/sms-code`、`/api/v1/auth/login/sms`、`/api/v1/auth/refresh` 与 `/api/v1/auth/logout` 建立账号会话，预登录请求提供 `appId=yaohezi`；不得使用开发验证码绕过。

`GET /api/v1/yaohezi/me` 要求匹配的有效 token、启用的 app 和 ACTIVE membership，返回 `{code,message,data,requestId}`，其中 data 为 `{appId,userId,healthAccessEstablished:false,capabilities:{cloudSync:false,familySharing:false,reportAI:false,subscriptionSales:false}}`。登录不关联、上传或认领本地档案；成员角色不授予健康资料权限，其他产品 token 返回 403。该端点只确认账号接入，当前返回的云端/共享/AI/销售能力均关闭。

唯一合同为 `api-contracts/openapi/yaohezi/api.yaml`；运行时使用生成后的 `YaoheziMeData`。服务地区、供应商、付费 SKU 与实际部署另行验证后配置，不在本账号入口隐式开启。

本地接入验证：在 Zook 工作区运行 `npm run verify:yaohezi-local`。需要 Node、正在运行的本机 PostgreSQL（当前 OS 用户具备建库权限）及 PATH 中的 `redis-server`；可用 `YAOHEZI_LOCAL_PG_PORT` 指定本机数据库端口。脚本只连 `127.0.0.1`，为每次运行创建独立 `yaohezi_local_*` 数据库，并启动独占端口、随机密码的临时 Redis，不读取生产 `DATABASE_URL/REDIS_URL`，不清空现有数据库或 Redis。结束后关闭该 Redis，保留测试数据库和 `.artifacts/yaohezi/<数据库名>/` 证据供检查。

该验证经过真实 PostgreSQL 迁移、真实 Redis、loopback HTTP、服务端验证码校验、账号/产品成员关系、跨产品拒绝、并发 refresh 单一成功、登出后 refresh 失效及新应用实例的会话/成员关系读取。短信发送器与任务队列是明确的本地 fixture，无外发短信或推送；不代表家庭授权、可信设备、密文同步、支付或视觉模型已验收。禁止把 fixture 配置用于部署。

同一命令还验证内部主体关联端口的真实 PG 并发/回执与账号隔离。该端口尚未开放为公共 API，`me.healthAccessEstablished` 仍为 `false`；本人声明关联不等于已验证本人、受信设备、共享授权或密钥领取。当前没有健康内容上传接口。

iOS 持续本地联调使用独立的 `npm run dev:yaohezi-local`，默认只监听 `127.0.0.1:18763`，创建独立 PG/Redis，短信为正常验证码校验加本地 capture transport。该 fixture 的控制路径不属于公共 API、不会注册到部署入口。iOS 使用固定版本的轻量合同快照，账号登录/刷新/退出/切换不触发档案关联或上传。启动与 XCTest 步骤见 [本地开发说明](docs/yaohezi-local-development.md)。

### I4 private learning (2026-10-25, local implementation)
`GET /api/v1/lighttick/learning-library/{lessonId}/private` reads separately consented Grow notes, exercise answers, completion and saved position. `POST` accepts `LightTickLearningPrivateCommand` with immutable id, current content version/revision, action `save|complete|position`, notes/answers and position; requires formal LightTick bearer membership and schema header2. Legacy authority queues commands; activated native authority returns durable terminal results directly. GET operations expose pending/applied/conflict/unavailable receipts. Source CAS conflicts preserve phone input for comparison. Notes and completion are independent commands. Unknown legacy completion timestamps remain null.

Signed bridge `learning-private` exchanges monotonic source snapshots and bounded command receipts against the current claimed binding; reading-only consent never authorizes private data. Grow remains sole writer and H5 uses the same source stores. Reading revocation and account deletion clear the private mirror/queues. Offline local drafts require device cleanup. Default action/v2 gates stay unchanged; no production scope is enabled by this code.

### LightTick learning-to-practice loop (2026-10-29)

`GET /api/v1/lighttick/action-plans/practices` returns `{practices:[...]}` with optional `source_kind=lesson|record` and `source_id` filters. `POST` to the same path accepts `{key,title,source_kind,source_id,source_version,date,timezone?,parent_id?}`. `date` is explicitly null or a calendar date. It creates one day/check action; lesson completion, time and source records stay unchanged. Requires formal LightTick membership or the existing trusted active Grow action bridge, `X-Grow-Action-Schema: 2` and the existing opt-in action/v2 write gates. A reading-only binding does not transfer action authority. `capabilities.learning_practice` advertises availability; consumers treat absence as unavailable.

Source identity and version are checked against a currently consented lesson or the owner's non-archived record. Record validation takes record-owner then action-owner locks, matching deletion ordering. Stable `key` replay returns the original committed result even after source withdrawal; a changed payload under that key conflicts. Fresh commands require current source/version and preserve no copied source title, URL, lesson body or record text in `practice_source`. It retains only `{kind,id,version,binding_id}`. The user's explicitly authored action title and feedback remain part of the action history until normal account-data deletion.

`POST /api/v1/lighttick/action-plans/{planId}/operations` adds `action: "practice-feedback"` with current `revision`, stable `key` and `feedback:{outcome:"applied"|"not_applied"|"unknown",result?,evidence?,next_step?}`. At least one text field is nonblank; result/evidence are capped at 2000 characters, next_step at 1000, and each practice at 100 feedback entries. Entries append IDs/timestamps to `practice_feedback`; completed practices may receive feedback, archived practices remain read-only. Feedback never creates completion facts, minutes, another task or a model request. Practice mode stays check/day with no content target through edits.

`GET /api/v1/lighttick/action-plans/practices/{planId}/source` revalidates current access and returns `{available:true,title,text,current_version}` or `{available:false}`. A changed lesson binding cannot reopen a different source. Reading does not mutate facts. These responses and receipts are no-store and owner scoped. Error classes remain the existing 403/404/409/422/503 semantics; no production switch or account migration is enabled by this change.

### 2026-10-30 Grow网页统一会话的记录历史读取

`GET /api/v1/lighttick/records/{recordId}/history`使用正式LightTick Bearer及活跃membership，返回本人`{record,versions,source_history?}`；与现有记录详情／版本同一权威存储，异账号返回404，不生成AI、不改写来源。可选source_history仅包含已接管的本人原始历史，遵循现有导出／删除范围，禁止凭据。Grow同源BFF使用该公共合同读取单条历史，无须以来源签名代替本人Token或为一次详情导出全部记录。

### 2026-10-30 实践反馈到后续安排

`GET /api/v1/lighttick/action-plans/practices/{planId}/follow-up?feedback_id=...`只读返回选中反馈、原行动revision、当前来源版本／可用性及本人当前有效的上级计划。`POST`同一路径提交`key,revision,feedback_id,source_version,title,date`，可选`timezone,parent_id,parent_revision`；所选上级必须携带当前revision。沿用schema头2、注册会员、独立写入开关与原请求幂等。原行动／来源／上级变化返回冲突供本人重新核对；来源撤回拒绝新建，但已提交同key先重放。

新实践附带只读`practice_origin:{plan_id,feedback_id}`，来源仍为当前授权材料；原反馈、完成事实、上级日期与目标分钟不变。不自动复制整期预算，不自动生成计划或调用模型。旧端忽略可选字段，按`capabilities.practice_follow_up`识别能力；课程与整体Goal Coach约束仍遵循各自原任务。

### 药盒子 M2：可信健康设备（2026-10-31，本地验证）

账号入口和健康设备入口分别受 `YAOHEZI_ENABLED=true`、`YAOHEZI_HEALTH_DEVICES_ENABLED=true` 控制，二者默认关闭。只开启账号不会开放设备接口。M2 路径均为 `POST /api/v1/yaohezi/health/{action}`，要求有效药盒子 Bearer、活动账号/app/membership 和真实 PostgreSQL；无持久化存储返回 `503 YAOHEZI_HEALTH_STORAGE_REQUIRED`，无内存授权降级。普通 `X-Device-Id` 不提供设备证明。

| action | 额外证明 | 行为 |
| --- | --- | --- |
| `challenges` | `subjectId + purpose + device` | 生成绑定账号/主体/不可变签名和封装公钥的五分钟单次挑战；每账号五分钟最多 20 次 |
| `bootstrap` | 首次设备签名、明确本人确认、独立恢复 verifier/密文包 | 仅无历史健康 authority 时建立首个本人设备；self_asserted 不是患者身份验证 |
| `sessions` | 当前可信设备的新挑战签名 | 返回 15 分钟 opaque 健康会话及 `creationOperationId`；数据库只存 token hash；创建操作号不可重建会话 |
| `close-sessions` | 本设备 `close-sessions` 签名及普通账号 Bearer；无需健康 bearer | 将本设备指定创建操作号永久关闭并撤销已创建的会话；可先于或后于创建提交，不受设备撤销影响；仅限本账号/主体/设备 |
| `recovery` | 同一 owner 账号 | 返回 verifier/加密恢复包；账号本身不能解密或恢复设备信任 |
| `recover` | 新设备挑战签名 + 当前恢复 verifier 的恢复签名 | 新恢复材料、epoch/version 必须接续；原子撤销所有旧设备授权/会话，移除所有中继能力包，仅信任新设备 |
| `enroll` | owner 健康会话及签名、新设备自身挑战签名 | 同账号设备批准，必须核对完整指纹；可给 owner 或限定资源的 reader；不是家人邀请 |
| `inspect` | 当前健康会话及设备签名 | 返回绑定请求 nonce、账号/主体/epoch 的 30 秒信任快照和本设备能力包；reader 只获取自身、合法 writer 及必需证书链 |
| `key-capsules` | owner 健康会话及签名 | 只存按资源 UUID、资源版本 UUID、epoch、接收设备/授权版本绑定的签名 HPKE 密文；不得上传库钥/整档案钥 |
| `revoke-device` | owner 健康会话及签名、新恢复材料 | 撤销目标设备，推进 epoch/恢复版本，清除旧能力包并使旧 epoch 会话失效 |
| `rotate-keys` | owner 健康会话及签名、新恢复材料 | 推进 epoch/恢复版本；未来内容须用新的资源版本和随机 DEK，旧明文/钥不能远程收回 |
| `logout` | 当前健康会话及设备签名 | 立即撤销当前健康会话；不删除本人本地健康库或把其私钥交给服务器 |
| `verify-operation` | 当前健康会话、外层命令签名、内层 revision 签名 | 校验当前主体/资源/动作/设备授权、版本/epoch/摘要/到期；返回 `healthContentAccepted:false`，不写临床事实、不代替 M3 修订接收 |

后七类受保护调用（`enroll/inspect/key-capsules/revoke-device/rotate-keys/logout/verify-operation`）同时要求 `X-Yaohezi-Health-Session`，完整请求形状以 canonical OpenAPI 为准。管理命令包含 `version:1/subjectId/operationId/actorAccountId/actorDeviceId/grantVersion/keyEpoch/expiresAt`；签名输入为 UTF-8 canonical JSON `['yaohezi-health-v1', action, command]`，对象键排序，只接受整数及规范字段，base64url 不带 padding。设备签名为 Ed25519，公钥 32 字节、签名 64 字节。新设备 `enroll-proof` 和恢复 `recover-authority` 使用独立 domain。不能把验签成功当成改药授权。

健康会话、设备和授权状态每次在相同账号→主体 advisory lock、authority 行锁、membership/share lock 的事务中重新核验，副作用与审计/回执在该事务提交。M2 路由不持有旧应用全局锁；同主体撤销先提交后，后续健康操作必须拒绝，即使普通账号 access token 仍有效。旧回执也先验当前授权，不复活已撤设备。`400` 非法结构；`403` 会话/信任/动作/签名拒绝；`409` 旧 epoch/version、已用挑战或操作冲突；`429` 挑战额度；`404` 开关关闭。权限拒绝不应触发账号无限刷新。

设备信任、健康会话与普通账号会话不同。公共 `/auth/logout` 保持原 refresh-token 契约，不等于设备撤销；未来启用健康会话的原生退出流程须先调用健康 `logout`，再执行公共退出。再次建立健康会话需要可信私钥与新挑战；已撤销设备连新挑战入会也会被拒绝，必须通过有效批准/恢复路径。

密码组合为 RFC 9180 X25519/HKDF-SHA256/AES-256-GCM 资源密钥封装，以及独立 256 位离线恢复材料派生的签名 verifier 和 AES-GCM 恢复 vault。服务器不执行解密、不持恢复 secret、设备私钥、SQLCipher key 或明文 DEK。不能检查恶意发送方放入密文的字节；客户端资源类型与核验边界仍是必要条件。实现与互操作参考在 `clients/yaohezi-security`，该目录和 HPKE 开发依赖不会被服务端运行时导入。详细威胁边界、AAD/framing 和评审见 `docs/security/yaohezi-m2-protocol.md`、`docs/security/yaohezi-m2-review.md`。

本轮没有部署上述接口，没有完成原生可信设备 UI/Keychain、真机互操作、远程家庭授权、密文修订持久化、私有附件或 AI。不能用本地两个 Node 参考设备代替正式两台 iOS 设备验收。健康开关上线前还须处理已记录的依赖安全告警及产品删除编排；原件/共享/订阅功能开关仍为 false。

### LightTick 原生手动计划与本机转属（N2）

`/api/v1/lighttick/manual-plans` 使用现有 goal / plan / task 主数据，正式 Zook 账户即可使用；不要求 Grow 身份、绑定、网页会话或 AI。`GET` 列表；`POST` 新草稿；`GET/PATCH /{planId}` 读取或逐项编辑；`POST /{planId}/confirm` 核对 `base_version` 和 `goal_base_version` 后原子生效。Android 的 PATCH 可用同一路径 POST 加 `X-HTTP-Method-Override: PATCH`。所有写入必须带不可变 `Idempotency-Key`，相同 key/body 返回持久回执；相同 key 不同 body 返回 409。失败不留下部分任务；版本冲突需重新读取和审阅，不能换 key 盲重试。

`manual-plans` 草稿可携带已有目标的 `subject_id` 和 `stage_id`。修改草稿时省略科目字段会保留已选科目，传 `null` 可以清除未承接历史工作的科目。确认时复验科目、目标版本、科目额度与账号共享预算。承接往期工作时沿用原科目，一份计划内需先审阅同一个科目的承接任务。目标原有的完成标准随目标保留。本期计划的完成标准保存在计划草案。目标尚无完成标准时，首次适用的普通手动计划确认可以用非空标准初始化。

`GET /api/v1/lighttick/today` 可返回 `cycle_handoffs`，按目标及可选科目读取手动计划或已确认对话规划的最近已开始周期。科目周期带 `subject_id`、`subject_title`。结束前两个账户业务日内显示 `ending_soon`，结束后显示 `ended`。同一范围内存在日期不重叠且尚适用的下期草稿时返回 `next_draft_pending` 和 `next_draft_id`。`planning_kind: conversational` 指向对话规划，已有草稿同时返回其 `next_planning_session_id`。服务端核对会话当前草稿版本和有效期。其余使用手动计划读写接口。已有适用的同范围普通周计划或月计划时结束交接。读取无需提交复盘，既有任务与历史保留。

草稿必须有目标标题和 1–50 个行动，日期窗口最多 31 天；标题、说明、完成标准、日期、未知或正整数分钟遵循唯一 OpenAPI。日期须是真实日历日期且在窗口内。每日已知投入（包含已有安排）不超过 1440 分钟；未知投入保持 `null`，不能推断成零或默认十五分钟。未定日期的手动/转属行动不进入 Today。已有安排保留，不因新窗口而隐藏今日历史。手动草稿不会调用模型或生成执行任务。

新原生包必须在 task / plan / Today / sync 请求发送 `X-LightTick-Task-Schema: 2`。已有计划读取遇到手动/转属对象时，旧包收到 `426 CONTRACT_UPGRADE_REQUIRED`，须升级后继续；服务端不会向旧包伪造已知投入或返回不完整的 Today。正式开放前须将 delivery config 的 minimum client version 更新到双端验收包。

`POST /api/v1/lighttick/local-adoptions` 是独立审阅授权的单向转属。请求明确列出选中的目标及其行动、复盘、历史，必须包含关系闭包；不包含草稿和未选择对象。登录、游客升级及记录授权不触发本机计划上传。使用本机持久随机 workspace/source proof 生成稳定源映射，proof 不存入回执、操作日志或数据库。回执含 owner、各本机 ID 对应的云端 ID；同源重复请求只返回已有映射，换账户或改变已转属源内容返回 409。真实完成与复盘时间、未知日期/投入以及原历史保留，导入不虚构一次当下执行。客户端必须在发请求前冻结所选本机源；结果待核对时只恢复原账户、原 payload/key；成功后本机保留只读来源和回执，正式修改改走云端对象。

账户删除清除产品内容、映射内容与回执，仅保留不可逆源散列墓碑，阻止复制旧本机文件复活已删数据。`LIGHTTICK_MANUAL_PLANNING_ENABLED=0` 可关闭新写入，既有手动计划读取与已有原请求回执恢复仍可用；不清空本机输入。共用 fixture：`api-contracts/fixtures/lighttick/native-manual-loop.json`。本轮仅研发候选，实际部署及商店开放另行验收。

### 目标停止与旧入口（2026-10-31）

目标生命周期与任务 start/complete/variant/step 等写入在同一 owner 事务锁下核验。暂停、达成或结束的目标不能被缓存任务命令、旧通知／深链隐式恢复；状态不允许时返回409，历史仍可读取。旧接口明确选择 keep_light_tasks 的轻量／最小任务保持兼容。手动目标仍有未完成事项时，直接 lifecycle resume 返回409，须先审阅剩余事项并确认恢复安排；不会自动把旧积压补排到今日。通知执行时按其目标／计划／任务来源重新核验，已停止目标的延迟投递被抑制。暂停、达成或结束后，今日保留符合当前账号日期的已完成普通行动及实际记录。停止目标的未完成行动和下期交接从今日移除。

### 无网页原生接续与已确认条件（N3）

- `GET /api/v1/lighttick/goals/{goalId}/continuation?period_start=YYYY-MM-DD&period_end=YYYY-MM-DD` 读取本人目标在显式近期窗口（最多31天）的任务、已保存复盘、来源安排、条件历史和每天容量。`goal` 是同一ID/版本的最小投影；`daily_limits` 同时返回已知分钟、未知项数和超限标记。读取超限安排不会删除或改变工作。
- `POST /api/v1/lighttick/goals/{goalId}/conditions` 用 Idempotency-Key 确认条件。提交 `id, base_version`（目标版本）、`condition_version`（新条件0）、`scope`（ongoing/temporary）、`starts_on, ends_on, daily_minutes, active, reason`；持续条件 ends_on 明确为null，临时条件必须有界日期。启用分钟为1–1440；失效提交 active=false、daily_minutes=null，保留原适用窗口。目标与条件并发更正返回409并保留原事实。历史保存在目标自有的 `confirmed_planning_conditions` 审计范围；通用目标PATCH不得伪造或删除它。
- 最新本人确认的持续值进入后续窗口，临时值到期退出；失效不会恢复被取代旧预算。降低容量不隐式删除已有任务，超限在审阅中显式处理。未知投入保持未知，不冒充零投入；实际完成仍允许如实记录。条件原因和原始审计历史不自动进入模型，规划上下文只消费所选窗口内的有效数值及来源版本。
- 手动草稿新增可选 `source_reflection_id/source_reflection_version`，必须成对且属于同一目标。保存复盘及下一步文字仍然零排程；明确保存并确认关联草稿后，生成一个可追溯后续安排。来源变化返回409；同一复盘版本已确认过的后续安排不可再次消费。确认时的原文依据保存在 owner 范围的只读来源快照，不隐式加入AI上下文。
- 手动草稿可提交 `replace_tasks: [{id,version}]`，逐项审阅待替换的 pending/in_progress 任务；行动可带 `source_task_id` 保留 lineage。确认事务内核对来源、任务、目标版本和当前容量，取消明确替换的旧事项并写入新事项，完成历史不变。`resume_goal=true` 允许为暂停／恢复中的目标制定新安排，须覆盖所有未完成事项；未选为继续的工作会明确显示在替换清单，不自动补债。
- `PUT reflections/{id}` 按稳定资源ID和提交的 base_version 持久保存原响应。同一完整请求在后续修正发生后仍可核对原已接受版本；同一ID/base_version的不同正文409。保持旧客户端已有PUT及header行为，持久请求身份不与其他域共用的header key冲突。
- `LIGHTTICK_NATIVE_CONTINUATION_ENABLED=0` 关闭新的条件、关联后续、替换与审阅恢复写入；读取及匹配的已接受原请求仍可核对。已有有效条件继续约束普通安排，关闭不删除历史；正式账户及membership验证不变，不要求Grow绑定或网页会话。

### LightTick 可选规划增强（N4）

草案逐项编辑复用既有 PlanningSession 和 proposed AI plan，不另建手动副本。编辑前校验会话、摘要与计划版本、来源、目标状态、到期时间及当天容量；确认时再次校验持久草案未超出已审阅总投入，最终任务只在显式确认事务中创建。共用请求 fixture：`api-contracts/fixtures/lighttick/native-planning-edit.json`。AI 上下文仅追加当前窗口有效的每日分钟及条件ID/修订，不包含私人原因或审计历史。

`public/config.features.conversational_planning` 只有运行时 `LIGHTTICK_CONVERSATIONAL_PLANNING_ENABLED=1` 与 delivery `featureFlags.conversationalPlanning=true` 同时开启才为 true；旧响应缺失视为 false，原生据此隐藏增强入口。规划开关关闭时拒绝新的写入；既有会话可读取，已接受的相同 key/body 回执可恢复，恢复不重新启动生成任务。未接受的请求仍拒绝。App 本机/手动基础链不依赖规划开关或 Grow 会话。

Grow React 网页由既有 Web 进程在 `/grow/` 承载，使用同 LightTick 普通用户会话（内存 access token、HttpOnly refresh cookie），直接调用现有规划、行动、目标和续排合同。历史 C05 Python 代理及 `GROW_NATIVE_BASIC_PLANS_ENABLED` 不属于当前 React 运行链路。AI 澄清/生成经既有队列执行，草案编辑不创建 task；确认核对 session/context/plan 版本。目标续排仍校验复盘版本、全部待替换任务和当前投入约束，只有显式确认才原子替换和恢复。Web 持久化原请求后显式重试，不自动覆盖本机长文本。原生基础能力独立；真实 provider 质量、真机及用户观察证据与工程替身测试分开记录。

LightTick 通用领域 REST 回执必须匹配 owner、资源类型/ID、动作和请求体。即使请求体相同，把同一 `Idempotency-Key` 用于另一个目标或任务仍返回 `409 LIGHTTICK_IDEMPOTENCY_MISMATCH`，不会返回原资源回执作为新资源的成功结果。

### Billing environment isolation

`X-Billing-Environment: production|sandbox` selects independent membership and
credits records; omitted means production. Only a trusted deployment identity of `local`, `dev`,
`development` or `test` permits sandbox (`DEPLOY_SLOT` takes precedence over `APP_ENV`).
Online/unknown environments reject explicit sandbox overrides with `403 BILLING_ENVIRONMENT_FORBIDDEN`.
On known online/production deployments, authenticated Apple clients (`X-Platform: ios|macos`)
whose server-bound phones match enabled `ai_novel` accounts in Server → SMS → Test Account
are automatically scoped to sandbox for AINovel business requests and `users/me`, unless
they already have active production membership. Empty/missing test-account registries admit nobody.
Apple App Store catalogs use the RevenueCat product definitions in either membership environment;
loading them does not require an Alipay sandbox service or credentials.
The platform header selects the channel, not permission; the server authenticates and
checks the existing app-scoped SMS test-account registry. Web/Android/Windows continue to use production. No client
sandbox switch or provider-specific sandbox environment variable is introduced.
`common.test_accounts` is the only admission source; no second user-ID list is
maintained in app delivery config or RevenueCat. RevenueCat Sandbox Testing Access
may remain Anybody for purchase verification; Zook authorizes use of sandbox
membership/credits through the SMS registry. A verified active Apple entitlement
is still required: test-account status alone never creates membership. Disabling,
deleting or changing the matching test phone/app stops admission on the next request.
Signed Apple callbacks check the same registry and use the existing isolated projection path. Google/Alipay
sandbox access is not enabled online. Unknown deployment identities have no exception.
Alipay order ownership/access/renewals and RevenueCat snapshots/callbacks retain
their verified environment. Migration 076 separates existing sandbox projections,
credits and financial receipt identities; legacy active membership without matching
verified environment evidence requires resynchronization. Billing, users/me, credits
and AI callers must use the same header and environment-scoped cache.
For streaming AI requests, the selected environment is retained throughout lazy
stream iteration, usage settlement and cancellation/error cleanup. Consuming an
HTTP stream after dispatch or concurrently with another environment must never
change the membership or credits pool used by that request.

### Billing market attribution

Alipay order creation accepts optional `market` build attribution independently
from distribution and payment source. Android China-store builds may report
`xiaomi|vivo|oppo|huawei|honor|direct`; Web/Windows/direct Android accept `direct`.
Missing market is allowed for legacy and generic builds. The server freezes it with
the idempotent order; replay with a different market returns409. Attribution never
changes server price, payment verification, membership or credit authorization.
The Flutter client obtains it from resolved build distribution rather than region.


### Membership synchronization transport

Billing sync is cancellable. Callers must allow multiple 20-second provider queries
to accumulate rather than applying a fixed receive deadline; keep connection/send
timeouts and use explicit cancellation. Do not automatically retry the entire
request on transport failures. Alipay QR polling invokes the same POST sync and
never overlaps. Closing a wait does not cancel payment or erase committed facts.
RevenueCat SDK purchase transaction identifiers are matched to verified REST V2
subscription transaction `id`, as specified in the [official transaction reference](https://www.revenuecat.com/docs/api-v2/subscription-transactions). Old active access alone cannot confirm a new purchase.


### BodyLog addressed group invitation codes (2026-11-01)

`GET /api/v1/bodylog/public/config` advertises `groupInvitationCodes=true` when these contracts are implemented. Absent capability means the client must hide manual code joining. The `accountSocial` permission gate remains authoritative; capability does not enable production features.

- `POST /api/v1/bodylog/groups/{groupId}/invite` accepts `{userId}` for a leader/admin and returns `{invited:true,code,expiresAt,invitationUrl,invitationToken}`. The six-character uppercase code is bound to the invited account and reuses the persisted addressed invitation grant, with a seven-day expiry. Renewing a pending invitation rotates its grant and invalidates the old code. The URL/token are not log or analytics data.
- `GET /api/v1/bodylog/groups/preview?code=ABC234` requires the invited account and returns only `{id,name,currentMembers,maxMembers,expiresAt}`. It does not reveal habit/member data or join automatically. Wrong account, removed invitation or unknown code returns404; expired returns410; malformed returns400. Ambiguous codes fail closed. The bounded account lookup rejects excessive invitation records with429.
- `POST /api/v1/bodylog/groups/join-by-code` accepts `{code,expectedGroupId?}`. A preview identity mismatch returns409 without writing. Success returns the direct group document. Repeated redemption by the same account returns the existing group, with no repeated joined activity. A fresh admission enforces the group capacity and per-account quota atomically in PostgreSQL. Capacity/quota rejection is determined inside admission, so a delayed same-account duplicate also recovers the existing group after its peer consumes the last slot or quota. Removed/archived groups cannot be reopened by replay.

No database migration is required. Existing group-member invitation tokens are retained after acceptance to recover same-account code retries during their original validity period; they are not returned in member lists, and removed/left records are ineligible. Concurrent renewal cannot turn an active member back into pending. Free/Premium limits remain 2/5 groups and 3/5 members. This source change does not certify deployment, signed device acceptance or real push delivery.

### 药盒子原生退出的创建操作号屏障（2026-10-31）

客户端须在 `sessions` HTTP 前将命令 `operationId` 安全驻留。响应丢失时不可重发创建以索取 token。`close-sessions` 请求为 `{command,signature}`，Ed25519 domain 为 `close-sessions`；command 严格字段为 `version:1, subjectId, operationId, actorAccountId, actorDeviceId, expiresAt, creationOperationIds:[UUID]`（1–100 个不重复值，expiresAt 当前后 5 分钟内）。响应 `{closed:true,creationOperationIds}`。设备公钥必须与该主体下永久绑定记录完全一致；已撤设备仅能提交此负向关闭操作，不能恢复授权。

迁移 `083_yaohezi_session_creation_cleanup.sql` 为现有会话增加可空创建操作号（不猜测历史操作号）及永久关闭表。新创建在相同账号→主体事务锁内检查关闭表，命中返回 `YAOHEZI_SESSION_CREATION_CLOSED`；重复创建返回操作冲突或挑战已消费，绝不再次返回 token。客户端确认全部创建操作号关闭后才删除对应本机清理条目。旧 `logout` 单会话接口仍保留；普通账号退出应在其 refresh 被撤销前完成健康清理，失败保留原账号清理条目并停止本机连接。

### LightTick owner 提交顺序（2026-11-03）

PostgreSQL 仓储事务在领域锁及 change sequence 分配前取得统一 owner 事务锁，较晚的同 owner 写入不能越过未提交的较早变更。跨 owner 序号允许有空隙，cursor wire 格式不变。多 owner 的 guest upgrade 预先按固定顺序取全体 owner 锁；嵌套事务只能复用已声明 owner，不能在领域写入后临时扩大锁范围。外部请求和计算不应放入持锁事务。


### Native versioned learning (2026-11-03, local candidate)

Paths below are under `/api/v1/lighttick/learning`, require ACTIVE registered LightTick membership and return the standard no-store envelope. Commands require immutable `Idempotency-Key`; retries retain method/resource/body/key. These entities do not enter generic task-only sync/push or old-client pull.

| Method/path | Semantics |
| --- | --- |
| GET `/authority` | phase, monotonic epoch, authority revision, write_enabled, separate reading_enabled/private_enabled. Existing source bindings or mirrors remain legacy until reviewed activation. |
| GET `/collections`, GET `/lessons` | Owner/query-bound cursor pages, limit 1–100 (default 50); optional collection_id lesson filter. Catalog revision changes return 409: rebuild projection retaining drafts and pending requests. |
| PUT `/collections/{collectionId}` | base_revision (0 creates), title, archived. Original UTF-8 IDs are URL encoded, including embedded `/`. |
| PUT `/lessons/{lessonId}/publications` | base_revision, collection_id, number, title, content, references, optional HTTPS source_url. Stable lesson ID/collection/ordinal; immutable SHA-256 content+references versions. |
| GET `/lessons/{lessonId}` | Atomic current publication plus current lesson revision, for explicit conflict comparison. |
| GET `/lessons/{lessonId}/versions/{contentVersion}` | Authorized immutable content, references, source and legacy-compatible derived exercise IDs/questions. |
| GET `/lessons/{lessonId}/private?content_version=…` | Version-specific notes, answers, draft_version, position, explicit completion and component revisions. Virtual empty aggregate revision 1, component revisions 0. |
| POST `/lessons/{lessonId}/private` | action save uses notes_revision as base_revision, notes/answers, optional explicitly reviewed draft_version. Position uses position_revision + position; complete uses completion_revision. No completion inferred from scrolling. |
| GET `/lessons/{lessonId}/private-history?content_version=…` | Descending immutable private revisions, owner/lesson/version-bound cursor pages 1–20. |
| POST `/consent` | Authority base_revision, explicit reading_enabled/private_enabled. Private requires reading. Revocation blocks private receipt replay too. Re-enabling does not invent consent or missing history. |

Rollout uses deployment switch `LIGHTTICK_NATIVE_LEARNING_ENABLED=1` (default off). Turning it off prevents new commands while native content and accepted receipts remain readable under current consent/membership; it does not reactivate the old writer. Native authority projects the same data through legacy learning-library/private routes and returns terminal receipts directly. The compatibility list retains its 200-lesson cap; larger catalogs fail explicitly and require the paginated interface. Original draft anchors remain alongside changed questions. Conflicts retain both copies. Frozen/imported/verified authorities reject old source exchange writes inside the owner transaction gate; no dual write.

Native lesson practice uses the existing `/api/v1/lighttick/action-plans/practices` and action operations. An active native authority with reading consent does not require a historical Grow binding. Creation still requires explicit title/date (or null) and the reviewed current source kind/id/version. Existing practices retain their original lesson publication and binding mapping after migration. `GET .../practices/{planId}/source` returns that immutable text with optional `source_version`; `current_version` identifies the latest publication for reviewed follow-up. Frozen, archived or revoked sources return available=false without deleting practices or feedback; new commands never fall back to an old mirror. Execution, appended application feedback/evidence/next_step and course completion remain separate facts. Feedback and next-step text do not automatically create another action.

Formal course/stage progress now uses the native projection described below. It never falls back to a stale bridge snapshot. The learning-progress bridge writer observes the same frozen/imported/verified/zook barrier as library/private writes.

`GET /api/v1/lighttick/public/config` adds optional nullable `grow_web_url`. It is the reviewed static Web base from the existing versioned delivery configuration; it must end in `/grow/`, contain no credentials/query/fragment, and use HTTPS (loopback HTTP only outside online). Missing/invalid configuration or a disabled app omits this optional field (clients treat absent/null as unavailable), retaining the default legacy public response. Native clients use this only after verifying owner learning authority/monotonic epoch; frozen migrations do not expose a writable Web link. Native practice follow-up links use `/grow/practice?plan_id=…&feedback_id=…` with no credential material. Legacy-authority links retain their existing source contract. An unmapped formal course-plan ID is not treated as a native goal or plan ID.

For record practices, source text is also read from the immutable referenced record revision, with source_version and current_version separated. Missing original history yields available=false rather than substituting a later body. Creation/follow-up still rechecks the current record version and archive state; existing append-only practice feedback remains owner data.


### LightTick 正式课程路线（原生学习）

`/api/v1/lighttick/learning/routes` 是正式课程路线，区别于 goals/manual-plans。GET 分页（limit 1–100、owner/目录修订绑定 cursor）。`/{routeId}` GET/PUT 保存带 base_revision 的完整 brief/document 草稿；`/publish` POST 明确发布不可变路线版本；`/versions/{routeVersion}` GET 历史；`/status` POST 暂停/恢复/归档；`/progress` GET 按当前正文版本的显式完成事实聚合阶段和课次。

brief 保留 weekly（weeks×sessions）与 self_paced（lesson_count）节奏、每课 5–120 分钟。document 含 prerequisites、stages 和连续编号 lessons（topic/goal/exercise/assessment/minutes/stage/kind/requires），先修只指向之前课次，至少一次 review，自由节奏最后一课为 review。正式版本与后来草稿分别读取；历史版本 created_at 在来源未记录时间时为 null，不伪造发布时间。已发布课次蓝图不能被新路线版本改写。

`/{routeId}/lessons/{number}/publish` POST 原子发布顺序课次并关联稳定 lesson_id。请求包含 base_revision（路线）、base_lesson_revision（课节）、content/references/source_url；正文继续使用原生不可变版本及独立私人状态，不增加通用 sync 实体。正式路线的 collection/正文禁止绕过路线命令编辑。所有写入要求注册 owner、阅读授权、Idempotency-Key；原请求重试不重新构造，冲突为 409，撤权后缓存回执仍受授权约束。

旧 `action-plans/learning-progress` 在原生权威且配置合法 grow_web_url 时投影已发布正式路线，保留旧 percent 四舍六入五取偶、100 路线/100 阶段/500 字名称容量；超限 409 要求使用分页路线接口，未配置地址或撤销阅读授权返回 progress=null。学完使进度修订增长；位置和笔记不推断完成，新正文不继承旧正文的完成。没有正式路线时不回退旧镜像进度。


### LightTick 课程日期安排

注册 LightTick 成员通过 `GET /api/v1/lighttick/learning/authority` 的 `scheduling_enabled` 发现排期入口。接口使用 `/api/v1/lighttick/learning` 前缀，读操作需要现行阅读授权，联合完成还需要私人学习授权。POST 带原 `Idempotency-Key`，变更 body 必须换 key。

| 接口 | 行为 |
| --- | --- |
| `GET /schedules?goal_id=&route_id=` | 列出本人活动目标及路线中可调整的未来排期。返回当前课文版本的待开始任务及任务版本。 |
| `POST /schedules` | 用本人目标版本、已发布路线版本、业务日期窗口、日／周可用分钟和带稳定 ID 的逐课安排保存预览。各项包含 `lesson_number`、`purpose`、`scheduled_for`、`estimated_minutes`。保存时固定正文版本，返回计划 ID、版本、审阅条目和预算，无正式任务。 |
| `GET /schedules/{planId}` | 读本人的预览、已确认或已停止安排。 |
| `POST /schedules/{planId}/confirm` | 接收 `base_version`、`goal_base_version`，原子生成日期任务。最多 31 天，日和周按账号业务日期计算。计入同目标已安排与已完成的投入，采用可用时间 80% 并同时遵循已有确认限制。 |
| `POST /schedules/{planId}/stop` | 接收 `base_version`，停止安排并取消未完成任务，保留已完成历史和原来源。 |
| `GET /scheduled-tasks/{taskId}` | 校验本人课次来源、路线状态和适用先修后提供固定版本及任务版本。正文使用既有 `/lessons/{lessonId}/versions/{contentVersion}`。 |
| `POST /scheduled-tasks/{taskId}/complete` | 接收 `base_version`、`lesson_id`、`content_version`、`completion_base_revision`。`learn` 联合确认任务和指定版本的学完事实。`review` 与 `apply` 只完成这次安排，回传原学完事实和修订。 |

`learn`、`review` 和 `apply` 分别去重。缺正文、不可执行的先修与超额返回 422，过期版本、重复安排、暂停状态和键冲突返回 409，授权失效返回 403。首期仅允许一个目标绑定一条有效学习路线的在途安排；已结束的目标和已停止的安排保留历史。正常任务完成与课程页单独学完继续独立。Today 和计划任务的数据可附加 `lesson_source`，旧端可按普通任务处理。改期沿用任务 `/reschedule` 的业务日期与版本，旧端对课程任务提交 `/defer` 也保留同一任务 ID 和课程来源。

当 `/learning/authority` 返回 `learning_continuation_enabled=true` 时，`POST /schedules` 可接受 `learning_continuation: { enabled: true, reminder_time?: "HH:MM" }`，并在 `draft.learning_continuation` 中回显。省略该对象时沿用手动日期。确认后由 Zook Worker 按账户业务日处理，应用关闭时也可运行。同一未完成任务最多自动顺延一次，沿用原任务 ID、学习状态和锁定正文版本。次日已超出确认计划、现有负荷不足、先修未完成或授权失效时保留原记录，授权可读的遗留任务在 Today 的 `learning_needs_adjustment` 中带 `learning_adjustment_reason`。已自动顺延的任务可展示 `learning_continued_from` 原日期。

`reminder_time` 独立于执行日期。Worker 仅在顺延日达到该账户本地时间后安排提醒。继续校验产品通知开关、当前会员与授权、任务版本、计划和课程状态、设备及免打扰偏好。关闭提醒、设备未授权或任务状态变化会阻止过期消息；通知入队代表排队成功，消息送达由平台验证。

课程进度沿用正式路线的当前正文版本。完成较早的固定正文版本记入该版本的事实，当前版本课程投影仍依据当前正文。关闭原生学习写入或手动云计划写入后保留已接受回执、授权历史与停止操作。

对来自已授权学习观察的复习安排，`POST /schedules` 可附加 `observation_source: {lesson_id, content_version, revision}`，服务器核对正好一条与所选课文版本匹配的 `review` 项，并把来源回显在 `draft.observation_source`。预览和首次确认都会重新检查来源的有效期、授权、课程和目标范围。依据变化时返回 409，用户可重新审阅或手动安排。已经确认的任务保留原日期、课程与历史完成事实。

`learning_schedule_adjustment_supported` 表示服务支持同一预览内调整多个未来任务。提交 `replace_tasks: [{id,version}]`，为每条旧任务提交一条带 `source_task_id` 的新安排。旧、新日期都须晚于账户当前业务日并位于预览窗口，课节版本与用途保持一致。预览返回同目标、路线和窗口的 `replaced_tasks` 与 `preserved_tasks`。只有确认才取消被选旧任务并创建新安排。确认还会核对保留课节的先修顺序、已发布正文、当前任务版本和总投入。

### LightTick 学习任务与资料 worker

`POST /api/v1/lighttick/learning/work` 以原 Idempotency-Key 创建持久任务：route_draft（brief/路线草案）、lesson_draft（正式路线下一课）、collect_sources（审阅资料采集）、file_ingest（明确上传的 UTF-8 文本）。公共字段 kind、route_id、base_revision 固定课程上下文；route_draft 可为新 ID+0，其他涉及正式课程的操作校验当前路线。GET 同路径分页，GET /{workId} 读取状态；POST /{workId}/cancel 使用任务 base_revision，POST /{workId}/adopt 另含 base_route_revision、expected_digest。

普通 `lesson_draft` 在正式大纲发布且路线在学时可创建。按发布顺序提交下一未发布课次的 `number`，上一课的学习完成状态与生成无关。可省略补充资料，也可提交 `sources` 或 `source_job_id`。服务端以当前正式大纲为依据并从上一课正式正文提取限长要点。含明确案例事实的服务端草稿会核对事实冲突，可定向修复或返回既有 `LEARNING_OUTPUT_INVALID`。采用仍需要明确确认；提交和发布课节不会写入学完状态。

已有结构化思维家教第一课明确学完、当前课程在学且大纲包含尚未发布的第二课时，课程进度可返回 `next_tutor_lesson` 及已核对的材料标题。明确选择第二课家教练习时，提交 `kind: "lesson_draft"`、`number: 2` 和 `tutor_topic: "structured-thinking-followup-v1"`。服务使用第二课专属原始材料，并在生成及发布前核对第一课正文版本、完成状态和权限。课次任务回读包含 `lesson_number`，第二课家教任务还包含 `tutor_topic`，便于刷新后定位草案。用户核对并采用草案后才发布第二课。
route_draft 使用确认课数（weekly 为 weeks×sessions），将精确课数、阶段和课时上限传入生成约束及模型 schema。创建普通新课程时（base_revision 为 0），self_paced 的 brief 可以省略 lesson_count，由模型按学习目的、当前基础和每课时间建议 2–24 课。服务端校验完整大纲，把实际课数写回 output.brief.lesson_count，供学习者审阅采纳。显式填写的课数、每周安排、既有课程与家教起步课程仍使用精确课数；课程保存时仍须提交确定的课数。服务端和浏览器生成均使用相同校验，生成失败不会缩短课程或补写占位课次。

普通新课程在配置了 `lighttick.reading_discovery` 时使用精简后的课程标题查询公开课程或教学大纲。搜索上游只接收课程标题和检索词。学习目标、当前基础与时间安排只进入课程生成链路。模型从搜索候选中选择确实参考的条目，按学习者确认的目标、基础与节奏调整先修、练习和复习。大纲任务的可选 `output.course_references` 返回 `status` 与 `sources`。`used` 时列出使用过的搜索结果标题与链接，`not_used` 表示有搜索候选但未采用，`no_matches` 表示未检索到可用候选，`unavailable` 表示未执行公开搜索或上游不可用。搜索在生成事务外进行，超时或无结果时继续按已确认的学习需求起草。浏览器个人模型路径接收同一格式的候选快照，由服务器校验引用编号。搜索来源保存在大纲生成任务的结果中。

`/learning/authority` 返回 `route_refinement_ai_enabled=true` 时，可为已发布且在学的课程提交 `kind: "route_refine"`，附上本次 `feedback`（评分、关注重点、问题、保留内容或补充说明）或显式选择 `observation_source: {lesson_id, content_version, observation_revision, goal_id}`。可同时提供两种依据，`goal_id` 在课程未关联进行中目标时为 `null`。服务端继续核对课程、正文、观察修订及范围。模型接收课程蓝图、本次反馈和所选有效观察的最小摘要。生成结果保持原已发布蓝图及其阶段，修改范围为未来未发布课。当生成工作成功后，`adopt` 按精确回执保存可编辑草案，`POST /learning/routes/{routeId}/publish` 再显式发布。观察撤回后待采用建议显示失效，已采用的未发布草案也需要重新审阅。当前课文、学习记录、已确认日期和旧版本仍可回读。

课程权限返回 `schedule_ai_enabled` 时，可提交 `kind: "schedule_draft"` 和 `schedule` 条件。所选未来任务以原 ID 和版本列在 `replace_tasks`。模型接收适用的课次、占用与时间条件。完成后返回 `output.suggestion` 或 `output.no_change`。选择使用建议时仍经过 `/learning/schedules` 预览和确认，工作任务本身只保存建议。账户权限、课程或目标变化会使旧建议失效。

任务状态 queued/running/succeeded/failed/cancelled；共享队列只携带 owner/work ID。状态、输入、输出、预算及租约在 PostgreSQL，既有 worker 每轮扫描恢复待派发或过期租约任务。原请求重放保持原资源；进程恢复以 attempt/fence 阻止旧结果覆盖。取消、撤权、课程变更和账号删除阻止迟到发布；网络及模型调用在 owner 事务外。派发失败保留 queued/QUEUE_UNAVAILABLE，读状态可见并由恢复扫描重发。

AI 使用任务创建时冻结的模型选择。账号当前选用个人模型时，所有服务端生成任务（route_draft、route_refine、lesson_draft、brief_intake、schedule_draft、资料任务、家教轮次与汇报批改）均不受平台每日生成次数与预估预算限制，预留平台费用为 0，且不占用切回平台后的额度；旧个人模型任务按冻结的 model_selection 排除，不改写历史任务。平台模型继续按 LEARNING_WORK_LIMITS 执行每日任务数及预估预算限制。个人模型费用和额度由用户选定的服务商决定，失败不会静默切换到平台模型。所有模式保留 30 秒生成上限、输入字节/输出 token 限制、最多 2 个运行租约及既有尝试次数、权限与上下文校验。私人笔记不自动进入模型。route_draft 的 adopt 只存路线草稿，须再 publish；lesson_draft 的 adopt 是明确核对后原子发布对应课次，同一任务不能再次采用。

资料最多 10 项、合计 80000 UTF-8 字节、每项 15000 字符。text 是明确提交的材料；file 使用本 owner 的 CONFIRMED 平台 storage_key，当前支持 text/plain、text/markdown；file_ingest 接收 file_name/content 后在 worker 内用平台持久存储落盘，原任务幂等，不接受本机路径。PDF/二进制不伪作文本。url 只接受无凭据的 HTTPS 443，公共 DNS 地址固定到连接、保留 TLS 证书验证，拒绝内网/保留地址、跳转、非文本/HTML、超时和超限响应。来源记录摘要及原 file/url 归属，异常返回任务 error_code，无备用供应商隐式替换。


### LightTick 知识、认知与回看

`PUT /api/v1/lighttick/knowledge/{entryId}` 创建/保存本人知识或认知笔记（knowledge-/稳定 ID、base_revision、kind knowledge|cognition、title、body、tags、sources）。sources 只接受本人 record 或 lesson 的精确版本；不接受本机路径/任意外部账号。原 Idempotency-Key 和完整 body 保持不变重试；CAS 冲突 409 不覆盖正文。GET 同路径读取，GET /history 以 before/limit 分页不可变历史；POST /archive 和 /restore 仅 base_revision。归档内容保留历史，需恢复才能编辑。来源撤权/归档时内容、历史及旧回执均受当前授权约束。

`GET /api/v1/lighttick/review` 统一搜索、时间线、来源关系和成长计数。可选 q（200 字符）、kind、start/end（包含边界日期）、timezone（默认 Asia/Shanghai）、limit 1–100、cursor。只聚合已保存记录/知识/认知、已发布当前正文和已授权私人笔记/明确学完、当前已完成 task/action、已结束执行、自述实践反馈、已保存复盘与明确确认的 insight。草稿/未决请求/模型候选不进入投影。来源关系来自明确 source kind/id/version，不从相同标题或词语推断知识关系；自述 applied 反馈不是客观成功证据，数量不是能力掌握度。

同 owner 事务获取一致事实；游标绑定 owner、筛选及时区和事实摘要。数据或授权变化返回 409 LIGHTTICK_REVIEW_CURSOR_EXPIRED，客户端重新读取只读投影，保留本机草稿/未决请求。记录按 record_date、执行按 business_date，其他时间按指定时区；历史缺失日期明确 null，不伪造完成时间。各类计数分开，active_days 是这些日期的并集，未知日期另计。每域最多 5000 行、投影文本最多 8 MiB，超限 413，不能截断后宣称完整统计；大账号需后续索引投影协议。新增实体不进入通用 sync/push/pull。当前仅注册账号，沿用现有 app membership；新表随账号删除清理。


回看来源核对：`GET /api/v1/lighttick/review/source?kind=record|lesson&id=...&version=...` 返回明确引用的原版正文与 current_version；授权失效为 403，不替换成新版。`GET /api/v1/lighttick/review/export` 导出本人当前授权的记录及版本、知识/认知及可读历史、课程历版/私人状态和历史、任务/目标/复盘与执行反馈。学习撤权后不导出该部分；私人授权关闭时不导出私人状态/历史。来源撤权的知识及相应旧版本不导出。归档记录属于本人，保留在记录导出；归档课节正文按阅读授权边界排除。导出不含操作回执、队列/内部任务输入、平台配置/文件凭据。限每域 5000 行及总 8 MiB，超限明确 413；缺分块协议时不得称为完整备份。导出不负责跨账号恢复或生产迁移。

账号删除边界：LightTick 专属与平台通用删除均清理当前云端领域与版本/回执，拒绝旧会话继续读取。文件元数据与删除 outbox 一起提交，物理文件由既有 worker 带租约恢复、幂等清理；不保证立即物理擦除或远程擦除离线设备。Grow 回看在刷新/重新联网/返回页面时重查授权，收起失效云端正文和来源，只读投影可重建；本人显式输入的本机草稿与未决原请求继续按账号/环境隔离，不自动上传或交给其他账号。云端删除不等于取消平台备份保留策略。


### LightTick 投资标的与期初账户（工程切片）

新增 canonical `/api/v1/lighttick/investments/...`，沿用注册 LightTick owner，通用 task-only sync 不新增投资实体。`POST instruments` 提交 code/market/kind/name，规范化后同 owner、市场、代码返回既有稳定 ID（existing=true），品种冲突 409；不因新名称改写已有标的。`PUT instruments/{resourceId}` 仅 base_revision/name/archived，市场代码与品种不可偷偷改写。GET instruments 及 /{resourceId} 读取。

`PUT accounts/{resourceId}` 仅创建 base_revision=0 的账户期初，字段 name/currency（当前 CNY）/baseline_date/opening_cash/opening_positions。份额、金额、成本必须十进制字符串，最多 18 整数/10 小数，不收 JSON 浮点，超精度明确 422，不静默舍入；未知成本为 null。每项期初标的必须属于本人且可用，不能重复。数据库金额/份额/成本使用 NUMERIC(28,10)，期初与位置关系不可变；本阶段不允许直接改写期初。POST accounts/{resourceId}/status 仅 base_revision/archived，归档/恢复只改状态。GET accounts 及 /{resourceId} 读取。

所有写入绑定资源/版本与原 Idempotency-Key；终态重试保持原结果，冲突保留本机/基线/云端。列表 limit 1–100，游标绑定 owner/类别/事实摘要，变化后显式重建且保留草稿；每目录 1000 项及 8 MiB，上限外拒绝不截断。账户/标的初始保存不计算盈亏或交易建议。成交/现金流水见下节；行情、研究/回测接口仍未开放，不把期初字段当作完整持仓/净收益。后续基准修订必须经预览、理由、当前事实核对与显式确认，不开放通用覆盖。


### LightTick 成交、现金流水与账本 worker（工程切片）

- `POST /api/v1/lighttick/investments/accounts/{resourceId}/events`：base_revision、business_date、kind=fill/cash 和对应 fill/cash。日期为真实日历日，不早于期初、不晚于上海当天；本切片尚未把交易所交易日校验作为已完成能力。fill 明确 instrument_id/side/price/quantity/fee/tax/source/settlement_amount，未知费税显式 null，不能省略。股票/ETF source=manual/csv/broker、settlement_amount=null；基金 source=fund_confirmation，实际结算可显式 null 但结果保持暂估。现金种类 deposit/withdrawal/dividend/interest/fee/fund_receivable_hold/fund_receivable_release，amount>0。金额/份额一律精确十进制字符串，正式事件列 NUMERIC(28,10)。
- `GET .../investments/work/{resourceId}`：持久命令回执 queued/running/succeeded/failed/cancelled，revision、原账户 base_revision、input、output/error_code。Common operation 接受回执保持不可变；该领域工作行是终态真值。同一路径/资源/body/Idempotency-Key 重试返回同一 work 的当前回执，绝不新建请求。终态不自动重试/重基线。失败或取消不写正式事件、不递增账户版本。
- `POST .../investments/work/{resourceId}/cancel`：base_revision 是**工作回执修订**；独立原 Idempotency-Key。只允许 queued/running 的当前修订，已终态/版本变化 409；租约 fence 阻止旧计算迟到提交。
- `GET .../investments/accounts/{resourceId}/ledger?cursor=&limit=50`：仅成功事实，按业务日、提交序号排序。limit=1–100；游标绑定 owner/账户/账户修订/完整输入摘要，过期 409 需要重建只读页，不删除本机输入/未决命令。report 是最近成功命令的不可变计算快照（账户版本、期初版本、算法版本、输入摘要）；归档只改变当前账户状态，不伪造新财务估值。

沿用现有 `lighttick.investment.ledger` worker。owner 事务内取得待办快照/2 分钟租约，60 位 half-even 移动平均计算在事务外；提交再次确认 membership、账户 CAS、标的可用、租约 fence。超额卖出失败；未知费用/基金实际结算/持仓成本与缺失价格保留未知，不能默认为零。当前 `valuation=unpriced`，不取实时行情、不声称当前净值；算法为 `moving-average-decimal60-half-even-v1`。每账户最多 10000 正式事件、1000 历史命令，超过明确 413；崩溃有界恢复 3 次，取消/失权/版本变化直接终态。无新服务、无任意策略执行。

`GET /api/v1/lighttick/review/export` 的授权数据 JSON 新增 investments：本人标的、账户期初、正式流水和领域命令原 key/body/终态；不含 queue lease/fence、密钥或平台配置，投资部分最多 5000 行，全包仍有 8 MiB 门槛，超限明确拒绝而非截断。账号/应用删除共用清理清单同时覆盖事件、命令、期初和标的。

### LightTick 日线行情任务与不可变数据集

Canonical 前缀 `/api/v1/lighttick/investments/market/`，仅已注册 owner，`Cache-Control: no-store`。标的属于本人即可，不要求建立资产账户。新实体不进入旧客户端 generic pull/push，task-only push 不变。

- `GET capabilities`：CSV/Tushare/东方财富/腾讯各自 enabled、credential_configured 和非敏感 policy revision；不返回密钥、管理配置或原始供应商错误。默认 CSV 可用，远程供应商默认关闭，Tushare 需服务端凭据。
- `POST work`（原 Idempotency-Key 8–128）：instrument_id、base_revision（标的修订）、supplier、start、end。CSV 另需 csv、declared_source、volume_unit=shares/lots100、amount_unit=CNY/thousand_CNY/ten_thousand_CNY；网络源不得夹带 CSV 或凭据字段。最大 370 自然日、CSV 256000 UTF-8 字节/1000 行，拒绝未来或未完成当日日线。CSV 字节原样保留，解析与指标在 worker 中完成，HTTP 接受不代表已发布数据。
- `GET work/{resourceId}`：持久状态 queued/running/succeeded/failed/cancelled、revision、原 base_revision、输入摘要（不含 CSV 正文）、attempt、error_code 和 snapshot_id。Common operation 接受回执不可变，领域 work 是终态真值；同资源/原 body/key 重试返回同 work 当前回执，不重建请求。
- `POST work/{resourceId}/cancel`：base_revision 是**任务回执修订**，独立原 key。只取消当前 queued/running；终态或版本变化 409。旧 fence 不得迟到发布。
- `GET snapshots?instrument_id=&cursor=&limit=20`：本人不可变摘要，limit=1–100，游标绑定 owner/筛选/目录摘要，变化 409 要求重建只读页，保留本机输入和原请求。目录最多 1000，超限不截断。
- `GET snapshots/{resourceId}`：版本 1 的不可变日线、指标、supplier/adapter/policy、标的原修订、数据取得/可用时间、日历、缺失交易日、未复权口径与输入摘要。价格、份额、金额保持十进制字符串，PG 日线列 NUMERIC(28,10)，不先转 JS 浮点。缺失记录不填零、不推断停牌，指标样本不足返回 null。

既有 `lighttick.investment.market` worker 持久租约 2 分钟、最多 3 次崩溃恢复；每 owner 并行最多 2、UTC 每日最多 100 次/总 1000 次。恢复每 owner 最多选择 2 个，避免单 owner 占满恢复批次。取数、CSV 与指标在 owner 事务外，总执行有界 45 秒（供应商单次请求 15 秒/2 MiB），供应商错误直接终态，不自动重试网络或换源。即使供应商忽略取消也不能挂住领域任务；最终提交再次确认 membership、标的原修订、当前 lease/fence，快照/精确日线/终态原子提交。后台重启在不确定旧进程完成时可能重新读取同一选定源，但只发布同一请求的一个数据集。

当前支持沪深股票/场内 ETF 日线，腾讯日线仅明确股票范围；北交所、场外基金、市场全量快照和复权因子仍未接入。当前数据不能自动补成完整回测输入；缺少历史交易状态、公司行动、涨跌停和时间线事实时，后续回测必须保持 incomplete。取得时间不倒灌成历史事前证据。

授权 `review/export` 新增 `investments.market`：本人快照与原命令/CSV/原 key/body/终态；不包含服务器凭据、lease/fence、平台秘密或内部配置。依然有明确 8 MiB/行数上限，超限 413，不截断称完整备份。共用账号/全 App 清理覆盖 work、snapshots、typed bars。管理供应商配置与凭据只见管理接口文档。

### Investment research dossiers (native U5 slice)

`GET /api/v1/lighttick/investments/research?instrument_id=&include_archived=false&limit=20&cursor=` lists owner-only summaries; `limit` 1–100. The cursor binds owner, instrument/archive filter and complete catalog revision. Changes return 409: rebuild the read projection while retaining drafts and original requests.

`PUT /api/v1/lighttick/investments/research/{resourceId}` creates (`base_revision:0`) or replaces a dossier at its current revision using `Idempotency-Key` (8–128 characters). IDs use the existing `inv-...` namespace; the dossier's instrument identity is immutable. Required fields: `instrument_id`, nullable `account_id`, `title`, `horizon:short|swing`, `market_context`, `technical_case`, `catalyst`, `company_risk`, `valuation_assumptions`, `liquidity`, `nav_context`, `portfolio_impact`, `contrary_case`, `missing_inputs`, `evidence`, and `market_sources`. No asset account is required. A selected optional account and instrument must be owned and active when editing. Research never modifies a ledger, creates an action, or invokes a model.

Each of at most 30 evidence items freezes `title`, raw `content`, `locator`, nullable `source_url`, explicit timezone `available_at`, and `contrary_evidence`. URLs are http(s), without credentials; they are retained as user-declared references and never fetched by this endpoint. `available_at` cannot be in the future and is not independently certified. Raw long text keeps whitespace/newlines. Each of at most 30 market sources is `{id,version:1,input_digest}` matching an existing immutable snapshot for the same owner/instrument; the saved evidence is not silently updated to newer prices. The service checks metadata without loading historical bar bodies under the owner gate.

`GET .../research/{resourceId}` reads the current dossier; `GET .../{resourceId}/history?limit=10&cursor=` reads immutable versions (limit 1–20, latest revision bound cursor). `POST .../{resourceId}/archive` and `/restore` use `{base_revision}` plus a distinct original idempotency key and append history. Archive hides active listing entries, preserves evidence and historical snapshots, and blocks edits until explicit restore. History cursor invalidation is 409 and never discards client drafts. All reads/writes are membership checked with `Cache-Control:no-store`; other owners receive 404. A replay with the same original body/resource/key returns its original result, even after subsequent changes; changing any of those identities is 409. Long text conflicts require explicit comparison of baseline/local/cloud copies.

This bounded slice supports 500 dossiers per owner, 100 revisions per dossier (including archive/restore), 12000 characters per long field, 200000 UTF-8 bytes per write and 30 evidence/snapshot references. Exceeding capacity fails explicitly (413/422); no truncation. The authorized review export includes current entries, all versions and their original key/body receipts under `investments.research`; 5000 versions/8 MiB cap requires chunking beyond this slice. Shared product/platform owner deletion removes current/version tables. Research does not enter generic task-only sync or old client pull, and does not imply delivery of full screening/prediction/monitoring/backtest workflows or completed migration parity.

### Personal model settings and connection tests

`GET /api/v1/lighttick/ai/model-settings` returns the owner's mode (`platform` or `personal`), monotonic `revision`, `base_url`, `model_name`, `configured`, `updated_at`, and `storage:account_encrypted`; it never returns the API key or ciphertext. Missing settings are revision 0/platform. `PUT` requires `Idempotency-Key` (8–128 ASCII letters/digits/underscore/hyphen) and `{base_revision,mode,base_url,model_name,api_key}`. Personal mode requires all three strings; explicit platform mode requires all three null and removes the stored credential. CAS mismatch is 409. A matching original key/body replays its original summary; `GET .../receipts/{requestKey}` recovers that accepted result without resending or revealing the key. Receipt metadata omits credentials. Clients keep a pending key/metadata across reload, and may re-enter the exact secret to retry the same request if no receipt exists; they must not silently construct a replacement request.

Personal credentials are encrypted using the existing platform AES-GCM with a server-only private KV master-key resolver (never a client log-upload key) with owner/revision/config binding, stored in owner data and deleted by product/platform account cleanup. They are not copied into queues, run inputs, ordinary operation payloads, exports or logs. Saved configuration belongs to this LightTick account across devices; local edit drafts remain local. No existing browser credential is read or automatically migrated. Choosing platform is explicit; selecting personal never falls back to a platform model or template on failure.

Only OpenAI-compatible nonstreaming chat completions over public HTTPS port 443 are supported by this slice. Full `/chat/completions` or its base is accepted. No URL userinfo/query/fragment, localhost/private/reserved IPs, private DNS answers, redirects or compressed bodies. DNS addresses are checked and pinned with original TLS hostname validation. Requests are capped at 256000 bytes, responses at 2 MiB and calls at 45 seconds; actual domain output/token/budget limits still apply. Incomplete/length-truncated/tool-call responses fail explicitly; provider error bodies are never returned. Server localhost is not the user's computer: this does not add a local Ollama HTTP bridge.

AI run/course work creation freezes `{mode,revision}` in internal input. The ordinary AI runner, planning runner and course draft/lesson worker consume the same dispatcher. Older queued requests without a selection retain platform mode. Personal revision changes before/during execution cause failure and forbid adopting that result. Reading content requires no model configuration. Actual research AI callers, not yet implemented, remain a separate migration gap; saving a research dossier does not invoke a model.

`POST .../tests` accepts `{settings_revision}` for a saved configuration, or `{settings_revision,config:{base_url,model_name,api_key}}` to test current unsaved input without saving or activation. Unsaved tests allow revision 0 for a never-configured account, bind the current settings revision, encrypt temporary credentials and scrub them on completion/cancellation/recovery exhaustion. `GET .../test-receipts/{requestKey}` recovers the accepted test identity without requiring the secret again. An original key is required; `GET .../tests/{testId}` reads a durable owner receipt, and `POST .../tests/{testId}/cancel` accepts current `{base_revision}` with its own original key. These use the existing LightTick worker, at most one active test per owner and 24/day (UTC), 64 output tokens, a 60-second fenced lease and at most three crash recoveries. Network IO runs outside owner transactions; final publication rechecks membership, lease/fence and settings revision. Cancelled/changed/late results cannot report success. Success checks connectivity and a complete response, not model quality, and does not save or activate an unsaved draft. It applies only to the submitted input/settings revision, not later edits. No automatic model request occurs when opening, editing, saving or clearing settings. Metadata APIs are `no-store`; cross-owner receipts are 404. No new generic sync entity is exposed.

### LightTick 浏览器个人模型生成

受正式账号、现有完整版本权限与相应场景订阅门控。路径前缀为 `/api/v1/lighttick/ai`。支持 `month_plan`、`week_plan`、`day_plan`、`planning_clarify`、`learning_route`、`learning_lesson`、`learning_tutor`。规划澄清沿用场景的付费门控。账号模型配置由原接口管理，浏览器执行位置由当前 Web 浏览器按账号保存。

| 方法和路径 | 用途 |
| --- | --- |
| `GET /scenes/{name}/contract` | 读取静态提示、schema、技能标识、版本和限额。ETag 随规则与配置变化，支持私有条件请求。没有个人上下文。 |
| `POST /local-generations` | 携带原 `Idempotency-Key` 和 `{scene,input,planning_session_id?}`。按已有业务约束创建一次尝试，返回完整 messages、schema、模型参数、规则与包摘要、修订和到期时间。 |
| `POST /local-generations/{generationId}/result` | 携带新的 `Idempotency-Key` 和 `{base_revision,digest,output,finish_reason,model?,provider?,usage?}`。output 为原始模型文本，最多 500000 UTF-8 字节。仅 `stop` 可进入领域校验。自报信息不进入平台用量或收费。 |
| `GET /local-generations/{generationId}` | 查询当前尝试及其关联的 run 或 work，以及成功后的草案 ID。 |
| `GET /local-generations?prepare_key={key}` | 按原准备键查询，便于刷新或回包丢失时核对，只返回状态与资源标识。 |
| `POST /local-generations/{generationId}/cancel` | 取消未结算尝试。已结束的尝试返回原状态。 |

普通计划输入沿用 plan-runs 业务字段。对话规划提供规划会话 ID，输入与 `messages` 或 `drafts` 相同。课程输入沿用学习作业字段，kind 由 scene 决定。浏览器逐课支持已审阅文字和原资料收集任务。URL 与文件先经原资料收集流程，避免在准备尝试的事务里发起外部读取。

生成包及回执使用 `Cache-Control: no-store`。一个账号最多两个未结算尝试，单次有效期十分钟，现有课程并发和每日业务次数保护继续生效。状态包括 prepared、succeeded、cancelled、expired、rejected。Worker 不认领浏览器尝试。规则、对象、阅读授权或账号权限变化时，迟到结果不被接纳。尝试结束时从记录清除生成包和冻结上下文，空闲过期由下一次读取或准备收尾。原键原文的成功提交重放相同结果，同键不同体返回 409。失败包括 409 `LIGHTTICK_GENERATION_VERSION_MISMATCH`、`LIGHTTICK_GENERATION_CONTEXT_CHANGED`、`LIGHTTICK_GENERATION_CANCELLED`、`LIGHTTICK_GENERATION_EXPIRED`、`LIGHTTICK_GENERATION_IDEMPOTENCY_MISMATCH`，422 `LIGHTTICK_SCENE_OUTPUT_INVALID` 和 404 `LIGHTTICK_RESOURCE_NOT_FOUND`。撤销权限会阻止新写入，跨账号读写返回 404。

课节初次提交未通过可修复的校验时，结果返回 `status=prepared` 和 `repair_round`（1 至 3）。客户端用原准备键重新取包，以该包的新修订和摘要提交，并为修订版选择新的结果幂等键。最终成功回执不带 `repair_round`，原键原文可重放。学习作业返回的 `error_message` 可用于区分课节校验失败原因，历史响应可能缺少该字段。

浏览器调用用户选择的兼容模型，只发送该包的模型输入和可选的浏览器密钥。调用完成后，Zook 使用与服务器生成相同的校验和落库方式，只生成计划草案、对话回复或学习作业结果。计划确认、课程大纲采纳与发布、课次发布和排期确认仍由已有业务入口执行。

### LightTick 个人 GitHub 仓库设置

Canonical `/api/v1/lighttick/account/github`：普通 LightTick membership/owner 授权，所有响应 `Cache-Control: no-store`。唯一合同 `api-contracts/openapi/lighttick/github-settings.yaml`。

- `GET` 返回修订、`mode: default|custom`、`repository`、`branch`、`configured`、更新时间和 `storage: account_encrypted`，不返回 Token 或密文。default 使用 LightTick 云端内容及平台默认存档目的地。可选 `managed_repository` 返回 `provider: gitee|github`、配置状态、平台修订和 `automatic`。共享仓库地址与凭据只由管理端维护。
- `PUT` 接收 `base_revision, mode, repository, branch, token` 和原 `Idempotency-Key`。custom 仓库为 `owner/name`，分支为命名 Git ref；Token 非空字符串表示替换，显式 null 沿用该 owner/基线的已存 Token；首次配置必须提供。default 的三个配置字段均为 null，并清除个人密文。
- custom 保存前在事务外对固定 `api.github.com` 做一次只读分支检查，15 秒总期限；不跟随跳转，响应上限 1 MiB，不初始化/写入仓库。提交重新校验 membership/CAS。失败不保存，不回传供应商正文；原请求已接受时直接重放，不重复网络检查。
- `GET /receipts/{requestKey}` 返回同一设置原请求的接受结果；若之后发生其他修改，需另 GET 当前修订。原 key/body 不匹配返回 409。
- `POST /tests` 接收 `settings_revision`，可附 `config: {repository,branch,token}` 测试未保存输入；省略 config 测试已存配置。返回同一持久测试身份。`GET /tests/{id}` 和 `GET /test-receipts/{requestKey}` 读取最新终态；`POST /tests/{id}/cancel` 接收 `base_revision` 和原 key。
- 测试复用既有 worker，单 owner 一个未决测试、每日 UTC 24 次、60 秒租约、最多三次崩溃恢复，保存原请求与测试原子提交；取消、撤权、修订变化和 fence 失效不能发布成功。临时 Token 密文在终态/取消/恢复耗尽清除。

Token 只通过服务端独立私有 KV 主密钥和 AES-GCM 保存，绑定 owner/修订/仓库/分支，临时测试另绑定 ID；不进入普通回执、任务 payload、浏览器存储或本人数据导出。留空沿用时仍冻结基线，不能自动采用另一个设备的新 Token。浏览器保留非秘密草稿、基线、原 key 和加盐正文摘要，刷新后可通过回执恢复；缺少原 Token 时重输并核对摘要，不能新建请求代替重试。

成功只证明仓库/分支可读取，不证明 Contents 写权限；检查协议参考 [GitHub Get a reference](https://docs.github.com/en/rest/git/refs#get-a-reference)。本切片只恢复设置与连接能力，尚未将课程读取/发布连接到 GitHub；保存或清除设置都不会迁移、上传或删除既有 Zook 内容。完整内容存储迁移仍按行为账本待验收。

### LightTick 平台课程存档

管理员已配置平台私有仓库时，使用默认存储的正式账号发布新课程大纲或课节会自动排队写入加密副本。LightTick 继续提供课程读取和学习进度。草稿、私人笔记和答题记录不进入仓库。更换仓库后，新发布的版本使用新目标，原版本与待处理条目保留其原目标。

`POST /api/v1/lighttick/account/github/managed-course-archives/{routeId}` 保留给兼容客户端显式存档，接收 `route_revision`、`repository_revision` 和 `consent: true`。服务端核对正式账号、默认仓库设置、阅读权限与课程修订，生成不超过 1 MiB 的课程 Markdown 并加密写入平台仓库。相同内容与目标的重试使用同一文件。成功返回 `{ archived: true }`。

### LightTick 研究 AI、资料导读与报告

唯一合同 `api-contracts/openapi/lighttick/research-ai.yaml`。普通注册 LightTick owner，canonical `/api/v1/lighttick/investments/research-ai`；不要求资产账户，不进入通用 sync/push 或旧 pull。

- `POST`：`research_id, base_revision, kind: analysis|guide|report|evidence_review, consent: true, model_mode, model_revision`，以及原 `Idempotency-Key`。显式核对保存档案、引用资料/行情和模型设置后提交；服务端冻结标的、研究、行情快照、模型选择和场景/提示版本，并持久化接受回执。模型或研究修订不匹配返回 409，不自动采用当前修订。
- `GET ?research_id=...&cursor=...&limit=20`（1–50）、`GET /{id}`：读取持久任务、冻结输入及待审输出，分页绑定 owner/研究和目录修订。游标失效返回 409，客户端只重建云端列表，保留本机输入和原请求。
- `POST /{id}/cancel`、`POST /{id}/adopt`：`base_revision`＋原 key，CAS/持久回执。采用将结果确认为独立分析成果，不更改研究正文、证据、账户、行动或交易；需来源/模型仍匹配。重试同一创建请求返回相同任务最新状态；不重建请求。

场景 `lighttick.research.v1`、提示 `research-ai-v1`、逻辑模型 `novel-structured`；个人模式复用既有 PersonalModelDispatcher，密钥仅在服务端使用，不进入任务或回执。冻结输入上限 18000 字节，输出 2500 token/12000 字符，30 秒执行期限/60 秒租约、总执行尝试最多三次（含首次，崩溃恢复也计入），单 owner 一个未决任务、UTC 日最多 8 个、最多保留 200 个。调用/计算在 owner 事务外，完成重新检查权限、输入、模型、租约和 fence。提供商失败、非法引用、超时或截断不会生成模板或改用其他个人模型；平台路由沿用既有逻辑模型策略。

输出包括正文、冻结来源引用、局限、实际 provider/model 和提示版本。未核对资料不自动抓取，来源文字按不可信数据处理，未知引用/新 URL 拒绝。真实质量另验，不将合成响应当作投资判断。崩溃窗口恢复可能重新请求提供商，但不会重复产生分析成果；不宣称提供商计费 exactly-once。

`evidence_review` 使用 `stock-evidence-v1`，仅接受具有引用来源的股票档案。以任务创建时间为资料截止时刻，核对来源可获知时间，从完整日线快照冻结最近收盘、指标、供应商、缺项及摘要。模型输入限定标的和已批准的资料/行情事实，研究档案中的账户与组合字段留在 Zook。输出包含 `evidence_review.supporting`、`contrary`、`missing` 和 `review_triggers`。每条支持或反对观点附带同一任务的冻结来源 ID。资料只能支持提出待核对问题时，可以返回空证据栏。任务查看和采用继续复用现有流程。

本人授权导出只增加已明确采用的 `research.ai_artifacts`，无成果时保持旧导出结构；包含冻结输入/输出和来源身份，不包含模型密钥、队列租约或 fence。账号/整 App 删除覆盖任务表。旧客户端其他接口形状保持；新页面处理三方版本与原请求，不自动覆盖或重基线。

## LightTick 独立研究资料与版本引用

Canonical `/api/v1/lighttick/investments/materials`，沿用普通用户 LightTick membership 与 owner 身份；响应 `Cache-Control: no-store`。资料不依赖资产账户、标的或研究的生命周期，不自动抓取来源链接。

- `PUT /{id}`：`Idempotency-Key`、`base_revision`（新建 0）及 `title/content/locator/source_url/available_at/contrary_evidence`。可选 `instrument_id/account_id/period_end` 保留旧资料的标的/账户范围及覆盖截止日（含日期有效性校验）；省略保留旧值，显式 null 才清除。指定范围的固定版本只能引用到匹配研究，不因资料当前范围变化而放宽旧版。原文保留空白与换行，可获知时间必须带时区且不晚于保存时间；新版本不可变，返回独立 ID、`revision` 和正文/来源字段的 `content_digest`。同原 key/body 返回原回执；跨资源/版本复用 key 返回 409。
- `GET /`：`include_archived=false`、`limit=1..100`、`cursor`，返回摘要页；`GET /{id}` 当前版本；`GET /{id}/versions/{revision}` 精确历史版本；`GET /{id}/history?limit=1..20&cursor=...` 完整历史页。读取始终校验当前 owner 权限；归档版本可回看。
- `POST /{id}/archive`、`POST /{id}/restore`：原 key＋`base_revision`，产生同 ID 新版本。归档隐藏活动资料并拒绝新增研究引用和新的 AI 任务/采用，保留已有研究和确认成果。恢复不改旧引用；需要显式选择新版本。
- `GET /{id}/references?limit=1..100&cursor=...`：当前研究头版本的引用清单，含研究 ID/修订/标题/标的/归档状态及所选资料版本；不冒充全部历史入链。历史关系保留于不可变研究版本。列表/历史游标绑定 owner、资源/过滤及快照，变化返回 409，只重建云端读取，保留本机草稿和未决原请求。

研究 `PUT /api/v1/lighttick/investments/research/{id}` 新增可选 `material_sources: [{id,version,content_digest}]`（最多 30 个不同资料 ID）。版本/摘要精确匹配 owner 的历史资料；活动资料可选旧版本，跨研究/标的复用同 ID；旧客户端省略字段时保留已有引用，显式 `[]` 才移除。已归档资料的原引用可原样保留，不允许新增或切换成另一版本。资料改版不自动重写研究或任务。

研究 AI 创建时同时冻结已选独立资料原文、版本与摘要，支持 `material:{id}:{version}` 引用；仍受原 18000 字节场景输入限制，不静默截断。资料归档后未采用结果不可采用，已确认成果仍保留其冻结历史。资料修订不使旧固定版本变成新版本。

初始容量边界：每 owner 500 份资料、每份最多 100 版本，原文/反证各 12000 字符，定位 1000 字符、标题 200 字符、来源链接 2000 字符。达到边界明确拒绝。本人授权导出在已有有界包内添加非空 `investments.materials`（当前资料、全部版本、原 key/body 回执），同时保留研究关系和确认 AI 成果；没有资料时保持旧空包结构。超出 5000 版本/8 MiB 拒绝完整导出，不返回截断包。平台/产品/全 App 删除共用资料表清单；不把新资料实体放入旧 `sync/pull`，`sync/push` 仍 task-only。

### LightTick 版本化规则、筛选模板与可解释执行

唯一合同 `api-contracts/openapi/lighttick/screening.yaml`，canonical `/api/v1/lighttick/investments/screening`；复用普通 LightTick membership、owner 事务入口、原回执和现有 worker。全部读取 `no-store`，无需资产账户，不进入旧客户端 pull；通用 push 保持 task-only。

- `GET /catalog`：受控字段、单位、窗口、配方、算法和容量。`GET /rules|templates?include_archived=true&cursor=...&limit=1..50`；`GET /{kind}/{id}`、`/{id}/versions/{version}`、`/{id}/history`：活动/历史定义及分页。游标绑定 owner/资源/过滤/目录修订，失效 409，只重建读取，保留本机草稿与原请求。
- `PUT /rules|templates/{id}`：`Idempotency-Key`、`{base_revision,fields}`，新建 0；同 ID 不可变历史最多 100 修订（含归档恢复），每 kind 最多 200 个，每次正文 16000 字节。规则条件最多 10，有限 17 字段、all/any、精确十进制阈值、主/次排序、20 结果以及四种有限配方；条件与配方同时存在时为 AND。手动/原文明确/默认/建议映射保留引文和解释，原文明确数值、窗口及比较方向必须一致。不调用 AI，不执行任意代码。
- 模板固定规则 `id/version/definition_digest`、显式 1..20 标的池，可选账户、标签及 enabled。更新规则不会隐式更新模板；新版本须显式选择。`POST /{kind}/{id}/archive|restore` 使用原 key 和 `{base_revision}`；归档/停用阻止新执行及未完成结果发布，保留历史。普通定义编辑不改已冻结执行。标的变更/撤权/相关账户归档阻止迟到结果提交。
- `POST /runs`：`{template_id,base_revision,as_of,decision_at,sources,consent:true}`；sources 精确覆盖所选池，每项显式 snapshot_id/input_digest 或双 null 表示缺失；可选目标日 ST/停牌事实附来源和可获知时间。数据日期不得晚于决策日，决策/行情/状态可获知时间不得在未来，不自动换快照或供应商。冻结规则/模板/标的、完整行情/交易日历、复权口径、状态、参数与算法 `screen-rational-session-v1` 及摘要。
- `GET /runs?template_id=...&cursor=...&limit=1..50`、`GET /runs/{id}`、`POST /runs/{id}/cancel`：持久任务、分页摘要、解释结果及 CAS 取消。创建原 key/body 重放返回同一任务的当前状态；取消保留自己的原 key/body。每 owner 活动 1、UTC 日 20、保留 100，冻结输入 2 MiB；30 秒计算/60 秒租约、最多 3 次执行尝试，现有 worker 恢复过期租约。计算在事务外，发布再次校验 owner、上下文和 fence；取消后不接受迟到结果。

报告含全部池的 matched/excluded/unknown、逐条件实际值/单位/交易日期窗口/比较结果、主次排序依据、供应商/适配器/日历/复权/快照摘要及局限。严格按交易日窗口计算，缺数据/交易日历/换手率/零分母/未收盘时明确 unknown，不补零、不当作排除；all/any 使用三值逻辑。内部 BigInt 有理数精确比较和排序，展示截取 28 位小数不回灌计算。无公司行动仍明确 unadjusted，不宣称可交易或回测收益。人工 ST/停牌来源不是已验证交易所事实。

授权 review 导出非空 `investments.screening`：定义、全部版本、原 key/body、完整冻结数据/结果及创建/取消回执，不含 owner 内部字段、租约/fence、密钥；5000 项/8 MiB 超限明确拒绝，不截断。共用 owner 删除覆盖三张新表。此切片不代表旧 AI 解析、全部扩展字段/全市场扫描、预测监控、策略比较、回测和全领域迁移已等价完成。

### LightTick 预测、复盘反馈与日线监控

唯一合同 `lighttick/observations.yaml`，canonical `/api/v1/lighttick/investments/observations`，普通 LightTick owner/membership、全部读取 no-store，不进入旧 pull；通用 push 保持 task-only，不需要资产账户。

- `GET /catalog` 返回算法/周期/日线条件/供应商选择和容量。`GET /predictions|feedback|monitors|events` 分页 limit1–50，支持 cursor、include_archived、resource_id；事件可 unread。`GET /{kind}/{id}`、`/versions/{version}`、`/history` 保留同 ID 不可变历史。游标绑定 owner/过滤/头修订，失效409，保留草稿和未决原请求。列表/历史省略完整冻结正文，单记录读取保留来源投影，bulk bars 仅完整导出。
- `PUT /predictions/{id}`：原 Idempotency-Key、`{base_revision:0,consent:true,fields}`。方向 up/down、整数概率0–100或null、理由/反证各4000字、可选账户、明确基准 snapshot_id/input_digest/date 和最多20份固定版本引用。基准必须为登记前最近已完成沪深交易日且当时已可获知。冻结标的、日历、基准价/完整快照、登记时点、原始判断和来源内容；登记后不修改，补充通过 feedback。来源 kind 为 research/material/screen_rule/screen_run，同 owner、精确版本/摘要及匹配账户/标的。`GET /source-preview?kind&id&version&instrument_id&account_id` 返回服务端计算的精确引用及最多4000字摘录，truncated 显式提示；不自动读取外部链接。
- `POST /predictions/{id}/evaluate`：原 key、base_revision、as_of、decision_at、显式 sources[{id,input_digest}]、corporate_action_review（null或本人声明unchanged/source_label/available_at）、consent:true。冻结1/3/5/10个登记后才开盘的后续交易日、所选日线、当前参考日历、声明/参数/算法 `forecast-daily-rational-v1`。未来未到期pending；缺失/冲突/不完整区间/未确认公司行动为unknown，correct为null，不计命中。原始未复权价格变化可显示，不能代替收益；平价对看涨/看跌均为不正确。本人声明不代表独立核验公司行动。
- `PUT /feedback/{id}`：原 key、base_revision、consent:true；绑定 prediction_id、成功 evaluation_id、horizon、reflection/learned/next_step。冻结所用预测摘要和核对结果/摘要，保留版本历史；原文空白不裁剪，不自动创建下一步行动。prediction_id 不可改。
- `PUT /monitors/{id}`：原 key、base_revision、consent:true；固定账户/标的，名称、close/return_1d_pct/volume_ratio_5/price_above_ma20/ma_bullish、比较/精确阈值、明确csv/tushare/eastmoney/tencent、enabled、间隔300–86400秒、冷却60–604800秒。布尔条件使用gte 1；ma_bullish为MA5>MA10>MA20，不额外要求斜率。复用现有worker恢复扫描，不新增定时服务。仅计算已保存日线，不请求供应商；自动选择配置供应商唯一当天快照，多个候选明确unknown，不静默选择或换源。盘中等待15:30上海收盘；非交易日closed。`POST /monitors/{id}/check` 使用原 key、base_revision、consent:true，可明确 snapshot_id/input_digest，否则执行相同唯一来源政策。停止/归档/配置变化/撤权/标的变化阻止迟到结果或事件。`POST /monitors/{id}/stop` CAS/原回执；恢复归档不会自动把已停止监控启用。
- `GET /work?resource_id&cursor&limit`、`GET /work/{id}`、`POST /work/{id}/cancel`：持久任务、CAS取消/原回执；同创建key/body返回同任务当前状态。owner锁内冻结与发布，计算在事务外；30秒执行/60秒租约，最多3次尝试，过期租约由现有worker恢复。成功检查对监控ID＋配置修订＋来源交易日去重，冷却期明确cooldown，不追发漏过的历史通知。站内事件持久，`POST /events/{id}/read` 使用base_revision/原key，不自动交易、推送或承诺关页通知。
- `GET /calibration`：只读，每个预测×周期按as_of、decision_at、owner单调登记序号选择最近成功核对；未知/未到期不进入准确率/Brier。概率表示“所声明方向正确”的本人概率，统计不是实盘胜率。读取使用有界SQL投影，不载入历史行情大对象。

当前边界每 owner 预测200/反馈500/监控50/事件1000，资源100修订，任务保留300、UTC日40、活动2、冻结输入2MiB；自动和手动共用任务预算，达到边界明确拒绝/运行时标注，定时检查不保证无限保留。本人授权 review/export 的非空 investments.observations 包含当前记录、全版本、创建/取消/已读/停止的原key/body及完整冻结数据；不含密钥、租约/fence/内部owner。超过5000项/8MiB明确拒绝分块，不截断。共用 owner 删除覆盖三张新表。

私人HTTPS实时报价/Token、成本偏离提醒、全账户盘前盘后简报、旧扩展行为及完整迁移/回退尚未在本切片承接，仍列于U0/U5账本；不以日线监控代签旧功能完整等价或正式发布。


### LightTick 策略版本与受控持久回测

Canonical 前缀 `/api/v1/lighttick/investments`，合同 `api-contracts/openapi/lighttick/strategies.yaml`。沿用普通用户 LightTick membership，所有读写校验 owner；响应 no-store，不使用 admin 身份、不要求资产账户。

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/strategies/catalog` | 当前受控策略、参数轴及容量 |
| GET | `/strategies` | cursor/limit、include_archived 分页目录 |
| PUT / GET | `/strategies/{id}` | 保存完整字段与base_revision、读取当前版本 |
| GET | `/strategies/{id}/versions/{version}` | 精确不可变参数版本 |
| GET | `/strategies/{id}/history` | 绑定owner/当前修订的分页历史 |
| POST | `/strategies/{id}/archive`、`/restore` | 显式CAS生命周期，历史保留 |
| POST / GET | `/backtests` | 创建持久任务、cursor/limit/可选strategy_id分页历史 |
| GET | `/backtests/{id}` | 持久终态、冻结输入摘要与比较表；不内联大数组 |
| POST | `/backtests/{id}/cancel` | 原请求与base_revision取消，拒绝迟到发布 |
| GET | `/backtests/{id}/cases/{index}` | section=equity/orders/trades/execution/prices，cursor/limit分页明细及冻结事实 |

正式写入携带原 `Idempotency-Key`（8–128字符）；同key/body/resource重试沿用原回执，不重建请求。策略完整字段为name、description和全量config，支持threshold/ma_cross两种受控日线多头/T+1模型；金额/价格/费率均为十进制字符串。CAS冲突409保留本机/基线/云端；目录/历史游标失效409只重建读取，不清草稿或原请求。

创建回测显式提交mode、strategies精确id/version/definition_digest、axes、instrument_id、可选account_id（null）、snapshot_id/input_digest、start_at/end_at、decision_at、execution_review（可显式null）和consent=true。single采用1个版本，compare采用2–4个版本，grid采用1个版本、1–2轴、每轴最多4个不同值，总计最多16组合；非法组合整次拒绝，不静默跳过或自动采用最优参数。比较/网格共享同一数据、日历、区间和逐日执行条件，报告逐组合保留完整配置及摘要。

仅承接已有沪深股票未复权日线快照，最多500根；不抓取、不自动换源、不执行用户代码、交易或行动。冻结来源、参考日历、参数、算法及公司行动/停牌/涨跌停/历史可获知时点的本人来源声明；声明未独立验证。缺事实、日历未覆盖/过期、行情缺口明确产生incomplete且不展示虚构绩效；非法输入422。源必须在决策时点已可获知，当前未收盘日不能作为完整日线。

任务复用现有worker和受限计算线程，计算在owner事务外；每owner活动1、UTC日20、保留100任务，输入2MiB、报告6MiB，30秒期限/60秒租约/3次尝试。取消、撤权、归档或标的版本变化阻止迟到发布；归档后恢复也不接收旧执行。普通参数改版保留已经冻结的旧参数执行。恢复时若当前worker不支持冻结的算法版本，终态为failed/BACKTEST_ALGORITHM_VERSION_UNAVAILABLE，原输入保留，不用新算法重算原请求。预算429/容量413明确返回；失败不切策略或供应商。报告包含费用/税、资金曲线、信号/订单/成交、逐日条件、原始日线和缺失原因；历史缺失不补零。样本内比较不是样本外质量证明。

本人授权导出包含策略全部版本、完整冻结输入/报告和原创建/取消命令，过滤内部owner/租约/fence；5000项/8MiB超限明确失败，不返回截断包。共用账号删除覆盖新增三表。新领域不进入旧pull，通用sync/push继续task-only；无旧API别名或完整旧行为等价声明。

### LightTick 投资账本追加纠错

`POST /api/v1/lighttick/investments/accounts/{id}/events` 在既有fill/cash命令外支持 `kind=correction`。请求仍带原Idempotency-Key、账户base_revision与business_date；correction字段包含同账户当前目标的target_event_id、target_input_digest、原样reason，以及完整fill/cash replacement或显式null（作废）。不允许嵌套纠错、过期/跨账户目标或自动覆盖；同原key/body返回原工作终态，不创建第二次事实。

复用既有投资worker，成功时原子追加纠错事件、推进账户修订并保存重算报告；失败/取消不改变原事实或期初。有效替换可再次纠错；明确作废的当前状态可通过新补偿事实恢复。所有原记录、命令和历史报告保留，金额继续NUMERIC及API十进制字符串。资料未知继续未知，不虚构反向交易或现金调整。

新客户端用 `GET .../accounts/{id}/ledger?ledger_schema=2` 显式协商完整历史。每行新增effective_fact（当前状态输入/摘要，输入可为null）和superseded_by；报告在有纠错时新增effective_event_count、correction_count及projection_version。存在纠错、未解除账实事项或期初已修正（baseline_version>1）时未协商schema2的读取返回409（既有错误码`LIGHTTICK_VERSION_CONFLICT`，message含`LEDGER_SCHEMA_UPGRADE_REQUIRED`升级说明），须保留草稿/原请求并升级；原始期初且无纠错的旧读取保持原语义。报告event_count允许0，以承接无流水的期初修正核算。schema2当前有未解除事项时额外返回unresolved_portfolio_notices数量；report仍是保存时的原始核算快照，不能把其费用齐备状态当作当前数量/成本/可用现金已核对。解除后原报告不重写。新记录不进入旧pull，sync/push仍task-only。分页游标失效须重建已确认读取，不重建写请求。

### LightTick 估值、绩效与账实核对

正式合同为`api-contracts/openapi/lighttick/portfolio.yaml`。下表路径均接在`/api/v1/lighttick/investments/accounts/{accountId}`，由同一LightTick owner身份授权，使用现有worker。

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/portfolio/facts` | 本账户确认净值与账实通知分页 |
| PUT | `/portfolio/facts/{factId}` | 确认净值或CAS写通知；原Idempotency-Key、base_revision及base_account_revision |
| GET | `/portfolio/facts/{factId}` | 本账户当前确认来源/通知，用于显式三方核对 |
| GET | `/portfolio/facts/{factId}/history` | 通知不可变版本；history行id为补零版本号，fact_id保留资源身份 |
| POST / GET | `/portfolio/work` | 创建估值/期初预览或绩效任务；分页查询持久任务 |
| GET | `/portfolio/work/{workId}` | 持久回执与成功结果，不含内部冻结上下文、租约或fence |
| POST | `/portfolio/work/{workId}/cancel` | 按工作base_revision取消；原请求保持 |
| POST | `/portfolio/work/{workId}/adopt` | 明确采用成功估值/期初预览，匹配账户base_revision和preview_digest；绩效不走此入口 |
| GET | `/portfolio/baselines` | 期初版本分页，旧版本不覆写 |
| GET | `/valuations`、`/valuations/{valuationId}` | 已明确采用估值及当前stale判断；旧报告原文不改写 |

任务Input的kind为`valuation`（date、sources标的到来源ID映射）、`baseline`（完整baseline、reason）或`performance`（start/end，最多366天），均匹配账户base_revision。估值与期初预览成功不代表已采用；必须在页面核对结果后提交原预览摘要。源/账户/通知/版本变化拒绝迟到发布或采用，保留原命令并重新核对。期初采用保留原流水、旧baseline和历史报告，追加新版本及核算结果。

基金净值kind=fund_nav，显式提交正十进制nav、已公布date和source_label，只接受基金标的，不可原地修改；订正另建来源ID。通知kind=notice，保存notice_kind、date、reason、status、resolution及明确HTTP(S) source_url或null；解除必须保留说明，不自动补造持仓/交易。写入同时核对账户与事实修订，保留完整历史及原key/body。金额事实使用NUMERIC(28,10)，API十进制字符串，计算为独立Decimal60/half-even上下文。

估值使用上海15:30之后的已完成日期、已存未复权股票/ETF收盘或本人确认基金净值，固定ID/版本/摘要和参考交易日历。不发起网络取数、不换供应商；仅同标的最新日期的来源可入选，多来源未选择为conflict，缺失/过期/未知日历保留未知。quantity_verified、cash_verified与费用/结算完备分别呈现；未解除通知使相关数量/成本/净结果及账户equity不可确认。期初成本不充当市值。

历史口径是`current_audited_facts_by_economic_date`，不是当时可获知数据的回测。基线或相关有效流水/通知变化使旧估值stale，晚于估值日的新普通流水不使旧估值无故过期。绩效固定同一owner快照下的估值与当前事实，净收益金额=期末资产−期初资产−期间净入金；缺端点/过期/未知资产保持null。只有参考交易日连续、正资产、无外部入出金时展示最大回撤；TWR/XIRR继续null，不把收益金额当收益率。

v2算法`audited-economic-date-decimal60-calendar-v2`把完整参考交易日历（包括覆盖、来源、检查窗口、sessions与snapshot_hash）及算法身份写入冻结上下文，恢复不查询新日历替换旧输入。估值返回calendars，绩效返回calendar；旧v1历史结果仍可读取，允许省略新增日历字段，不用新版本补写旧报告。算法或日历不可用时明确失败。

沿用worker队列及恢复扫描，固定Node计算线程：128MiB老生代/16MiB新生代、30秒期限/60秒租约/最多3次。owner活动1、UTC日20、保留200任务；账户500来源/通知、每通知最多500版本、500采用记录，冻结输入2MiB/结果6MiB/请求64KiB。超容量明确拒绝，不截断为完成。分页cursor绑定owner/账户/目录摘要，失效只重建读取；原请求不重新生成。本人导出含期初历史、来源/通知版本、冻结输入、报告和原请求，省略秘密和内部租约；共用账号删除覆盖新表。全域分块迁移与正式发布仍单独验收。

授权导出覆盖全部原事实、纠错链和原命令终态；共用账号删除覆盖同owner全部记录。此能力不提供行情估值或投资建议，不代表全部旧投资行为等价或允许真实数据迁移/发布。

### LightTick 统计分类与局部表单（工程候选）

普通已注册 LightTick 账号使用现有 Bearer 与 app membership，全部响应 `Cache-Control: no-store`；访客不可用。唯一合同在 `api-contracts/openapi/lighttick/api.yaml`。

- `GET /api/v1/lighttick/form-records` 返回 `{ revision, data, updated_at }`，未建立时 revision=0。data 只含 modules、checkins、habits、customFields、customRecords、decisions、predictions、reviews、insights、todos。
- `PUT` 同路径接收 `{ base_revision, data }` 和稳定 `Idempotency-Key`（8–128字母/数字/下划线/连字符），明确替换本人整份局部表单。分类保留 id/name/color/order；最多100分类/字段、每类5000记录、10000日期、2MiB UTF-8。分类名称100字、颜色六位十六进制、打卡必须引用存在分类及真实日期。未知顶层字段拒绝。
- `GET /api/v1/lighttick/form-records/export` 返回 format_version=1、scope=`lighttick_partial_form_records`、exported_at 与同一事务读取的 snapshot；不是全账号备份，不提供自动导入或恢复。
- `POST /api/v1/lighttick/form-records/clear` 接收 `{ base_revision }` 与原请求编号，只清空上述表单；不删除独立 records、actions、tasks、课程、私人学习、账号设置或浏览器草稿。保留原操作回执，因此不是隐私擦除；完整账号删除走原接口。

写入、版本核对和回执在同一 owner 事务。重复原 key/body 返回原结果；其他 key 的旧版本或同 key 不同命令均409，输入应保留后显式比较。读取及回放均重新校验账号状态；其他账号只读写自己的数据。clear 丢响应后只重放原 key/body，不新建清空命令。本人授权 `review/export` 包含当前 form_records；账号删除同时清理新增表和原回执。新资源不进入旧 sync/pull/push；历史导入属于独立迁移门禁，本切片没有读取或自动迁移旧私人数据。

#### 局部表单按栏提交

`PATCH /api/v1/lighttick/form-records/sections/{section}` 使用同一普通账号权限、`Idempotency-Key` 与整份局部表单修订。section 为 habits/custom/decisions/predictions/reviews/insights/todos；请求 `{ base_revision, value }`，响应仍为完整 `{ revision, data, updated_at }`。habits 的 value 为日期→手工分钟/备注；custom 同时包含 customFields 和 customRecords；其余为该栏记录数组。其他栏逐字保留；并发修改即使发生在另一栏也409，不自动按数组下标合并或重基。

自定义字段删除必须同时核对并移除其关联单元格；保留不属于已删除字段的历史附加内容。日期和已填写数值按字段校验，空自报概率/数值不是0。范围/版本/原请求正文在等待owner锁前冻结；命令、写入和回执一起提交/回滚，回放重新鉴权。保存表单复盘、预测或勾选历史待办不会创建/完成原生任务、原生复盘或课程。历史表单待办与现有共享行动是不同身份，新行动继续使用原行动接口。无新增迁移，也不自动导入旧数据。

局部表单snapshot修订可读至PostgreSQL INT32上限2147483647；写入base_revision最高2147483646。最后一版仍可读取、导出和按原key/body重放；不回绕、不重置修订，不接受继续保存或清空。Web在达到上限时保留可读副本和下载入口。

历史表单待办的按栏编辑必须保留有效日期和非空内容；本入口不创建原生任务或第二种新待办来源。日期/字段数值校验失败保留本机输入，不将无效数值转为0。

## Feishu integration gateway

Dedicated machine credentials use `Authorization: Bearer <integration-key>` over HTTPS (HTTP only for local loopback testing). These are separate from App access tokens and administrator credentials. Zook owns the Feishu app secret and automatically caches/reacquires its tenant access token; no Feishu token is returned to callers. Deployment is required before these routes are available in a remote environment.

| Method | Path | Scope |
| --- | --- | --- |
| POST | `/api/v1/notifications/feishu/messages` | `messages:send` |
| GET | `/api/v1/integrations/feishu/bookkeeping/schema` | `bookkeeping:read` |
| GET | `/api/v1/integrations/feishu/bookkeeping/categories` | `bookkeeping:read` |
| GET | `/api/v1/integrations/feishu/bookkeeping/records` | `bookkeeping:read` |
| GET | `/api/v1/integrations/feishu/bookkeeping/records/{recordId}` | `bookkeeping:read` |
| POST | `/api/v1/integrations/feishu/bookkeeping/records` | `bookkeeping:create` |

Messages accept only `{ "text": "..." }` (1–2000 characters) and always target the configured owner. Expenses accept `title`, non-negative `amount` (two decimal places), `category`, `subcategory`, optional `note` (2000 characters), `source`, and explicitly confirmed `occurredAt` (Unix milliseconds). Category pairs/options are checked against the live ledger. Person defaults to the fixed owner, source defaults to the public expense account, and the ledger sets creation date unless explicitly overridden. There are no arbitrary recipient, Base/table, path, token, deletion, sharing or schema mutation parameters. Unknown properties are rejected.

All writes require an `Idempotency-Key` matching `[A-Za-z0-9._:-]{8,128}`. The standard envelope's `data` contains `{operationId,status,createdAt,result?,error?}`. `result` has `messageId` or `recordId`. `accepted` means accepted by Feishu, not read by the recipient. The same caller/operation/key and normalized input replay the original receipt; different input returns HTTP 409 `INTEGRATION_IDEMPOTENCY_CONFLICT`. Receipts have no expiry. `processing` and `unknown` must be investigated and must never be retried under a new key automatically; Base v3 provides no end-to-end exactly-once guarantee. `failed` includes a sanitized error and confirms no successful operation was reported. A process crash can leave `processing`; an operator must reconcile it with Feishu before any manual recovery.

`records` GET accepts `pageSize` (1–100, default 100) and opaque `pageToken`. Response: `{items:[{record_id,fields}],has_more,page_token?}`. Read pages sequentially until `has_more=false` before claiming complete totals. Only the expense field whitelist is returned; attachments are excluded.

Maximum body size: 16 KiB. Fixed one-minute limits: entry 120 requests/IP, ledger reads 60/client, writes 10/client/scope. Missing/revoked keys return 401 `INTEGRATION_AUTH_REQUIRED`; insufficient scope returns 403 `INTEGRATION_SCOPE_DENIED`; rate limits return 429 `INTEGRATION_RATE_LIMITED`; missing app configuration returns 503 `FEISHU_UNCONFIGURED`; upstream reads return 502 `FEISHU_UNAVAILABLE`. Authorization, tokens, message text and expense contents are excluded from integration audit logs.

Contract: `api-contracts/openapi/common/feishu-integration.yaml` is the generator snapshot exported from the workspace-owned `api/openapi/common/feishu-integration.yaml`; generated types/schemas live under `src/generated/openapi/`.

### Web 核心修复：独立学习笔记与 AI 反思（2026-11-16）

`GET /api/v1/lighttick/study-notes?q=&kind=&page=1&page_size=20` 返回 items/total/page/page_size；`GET/PUT /api/v1/lighttick/study-notes/{kind}/{courseId}` 读取和保存账号笔记。kind 为 yingyu/biaoda/renzhi/plan；新建采用唯一 courseId，更新携带 base_revision，冲突返回 409。PUT body 的 key 为稳定原请求键，相同键和正文重试返回持久回执，不会重复更新；会话与权限按 LightTick 账号校验。笔记与课程正式学习完成事实独立。

`POST /api/v1/lighttick/reflections/assist` 使用当前账号个人/平台模型选择；失败返回 status=failed 和 error，不以固定模板冒充模型产物。前端保留原文并展示重试。

课程正文生成维持每次 4,000 输出 token 和原成本上限，最长等待 90 秒，运行租约 105 秒覆盖该窗口；路线场景仍为 30 秒。个人模型普通调用仍默认 45 秒；场景可传内部有界超时（最高 90 秒），取消信号仍即时生效。方舟个人模型按官方 Chat API 的 thinking.type 关闭思考，避免把有限正文额度耗在默认思考上；没有切换模型或使用模板。


### LightTick DashScope Qwen course generation

When a scene requests `enable_thinking:false`, personal-model requests to `dashscope.aliyuncs.com` and its subdomains forward that top-level parameter for `qwen3.7-plus` and its dated snapshots. This avoids consuming the bounded course-generation window on default reasoning. Other models and hosts retain their existing request behavior; no provider switch, timeout extension, or output-validation relaxation is applied. Verified with the Coding Plan endpoint. Parameter reference: https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions/ .

### 工作汇报练习（P0，2026-11-17）

- `GET /api/v1/lighttick/learning/lessons/{lessonId}/report-practice?content_version={sha256}` 返回工作汇报四项标准与该课节版本的私人提交历史（最多50稿）。
- `POST` 同一路径，需 `Idempotency-Key`，正文 `{content_version, submission, parent_id: null | workId, consent: true}`。稿件最多6000字/18000字节；返回现有 LearningWork（kind=`report_review`），通过既有 `/learning/work/{id}` 查询异步状态。修改稿必须引用同账号、同课节和正文版本的历史稿件。
- 复用既有学习 worker、个人模型选择、取消、幂等回执、租约恢复与账号数据清理。需要当前阅读与私人学习授权，冻结每稿原文、标准和模型修订；未同意、越权、版本不匹配、额度不足分别拒绝，模型失败不生成模板反馈。
- 成功反馈含 `rubric_id`、服务端推导的 `verdict`、四项 `checks`（criterion_id/status/quote/explanation/suggestion）及模型标识。达到标准必须有稿件原文引用，伪造引用或缺项使检查失败；反馈只评价本稿，不自动完成课程或推断个人能力。
- 状态通过已有 work 协议变化；历史原稿和反馈不随修改覆盖。撤回私人授权后隐藏反馈并阻止新检查和在途结果落库。

### 2026-11-17 学习域检查与合同结构修复

- `npm run check:lighttick-learning-types` 覆盖学习域全部源码及其依赖、原生学习持久化适配器，保持 strict/noEmit；不隐藏目录、不降级检查规则。
- 目标工作区与 AI 证据既有四条路径归入 OpenAPI paths；补齐工作区、结果、计划、证据及反馈响应 schema，并导出客户端消费快照。路径、请求字段与响应含义不变。
- GitHub 内容同步使用实例仓库，按 CAS 递增修订号，先写课节再写带外键的正文；多文件共用同一集合。学习迁移与私人初始状态保留 moduleId。
- 内存学习适配器补齐模板查询、用户订阅与存储接口，账号隔离、事务快照与删除行为保持一致。用户存储配置明确携带 userId，删除旧类型抑制。
- 内容发布不再调用不存在的 NativeLearningRepository.executeRaw；需要 SQL 发布时必须显式提供内部批次适配器，缺失即503/LIGHTTICK_CAPABILITY_UNAVAILABLE，且在 GitHub 写入前失败。既有内容服务错误码补齐到后端类型枚举，不扩大为任意字符串。

2026-11-18 Web 新账号补齐：规划写接口同时核对运行时开关、full scope 与运营 `featureFlags.conversationalPlanning`，与public/config公布的能力一致。开关关闭时已接受的同key/body回执仍可重放，不重新入队。Web可直接以新目标名称开始规划，保存上下文、生成/编辑草案与最终确认仍使用独立版本核对。

复盘保存补齐：`POST /review-runs` 的可选 `mood/next_action/self_reflection` 仍按合同限长校验，现在会原样保存在复盘的可选 `user_notes` 中；GET复盘与列表均可回看。用户判断独立于服务端facts与AI洞察，AI完成或失败不会覆盖原稿，next_action不自动创建任务。旧复盘无此字段时不伪造历史输入。

汇报稿件检查（prompt 1.9.2）内部引用防抄写失真：服务端将同一份冻结原稿切成有序连续片段，模型仅选择片段编号，服务端还原原文后仍执行严格substring和四项验收标准校验；不接受未知/拼接编号、缺依据达标或伪造引用。该模型内部格式不改变公开提交请求或最终quote响应，未引入隐式二次付费调用。已有历史原稿和反馈保持不变。
### AINovel private web search

`POST /api/v1/ai_novel/ai/web-search` uses existing Bearer + `X-App-Id: ai_novel`, `X-App-Version` and AES-GCM JSON envelopes. Decrypted input: `{sceneKey, agentProtocol:"pi-v1", toolCallId, query, limit?, originalQuestion?}`. When available and at most 128 Unicode characters, `originalQuestion` contains the actual user question; after content moderation it is sent to DeepSeek as `ori_question`. Omit it when unavailable or longer than 128 characters. Version >=1.8.0, creative-scene eligibility, region config and server quotas are enforced independently of model tool visibility. `query` is 1–128 Unicode characters; `limit` is 1–5 (default5).

Decrypted data is `{status:"completed",results:[{sourceId,title,url,snippet,publishedAt}]}`, `{status:"blocked",code:"CONTENT_BLOCKED"}`, or `{status:"unavailable",code:"UPSTREAM_UNAVAILABLE"|"RATE_LIMITED"|"BUDGET_EXCEEDED"|"MODERATION_UNAVAILABLE"|"CREDITS_INSUFFICIENT"|"BILLING_UNAVAILABLE"|"CALL_CONFLICT"}`. Empty completed results mean a real zero result. Returned material is private internal model context. Clients render status only, without queries, result counts, links, source lists or snippets; existing local plaintext diagnostics and full tool traces remain available for development. Stop cancels the HTTP request and upstream search; already incurred search costs are not refunded. Successful nonempty, moderated results incur a fixed search charge from the existing periodic/gift credit account (default 2 points, versioned Admin `pointsPerSearch`). Failure, timeout, empty results, moderation blocks and cancellation before settlement incur no search charge. Auto chat promotions do not waive independent search charging. Credits are checked before the supplier request and atomically checked again when debiting. Confirmed insufficient funds return `CREDITS_INSUFFICIENT`. If the initial check fails, search returns `BILLING_UNAVAILABLE`. If valid results are ready and settlement errors or exceeds the search deadline, the results are returned and the charge is recorded as unconfirmed. A charge already in progress may still commit once. `toolCallId` must identify one search invocation across retries: clients generate a fresh random run namespace and an invocation sequence, rather than forwarding reusable provider tool IDs. It is scoped to the authenticated user and billing environment: repeated successful calls reuse retained original results with no new supplier request/debit; changed input or missing replay retention returns `CALL_CONFLICT` (use a new tool call). Price is captured at request start; already committed charges survive delivery disconnects, and retries never debit twice. Operator Admin tests do not debit users. Subsequent model tokens retain their existing billing rules.

### LightTick 个人投资工作台

投资日志合同位于 `api-contracts/openapi/lighttick/investment-journal.yaml`。以下路径相对 `/api/v1/lighttick/investments`，使用已注册用户的 LightTick membership 和本人权限，读写均返回 `Cache-Control: no-store`。写入仅在 `full` 可用，每笔写入需带原 `Idempotency-Key`。相同资源和请求体可重放原结果，冲突时保留本机草稿并读取最新修订。

| 方法和路径 | 行为 |
|---|---|
| `GET /journal` | 关注、最近决策、按上海自然日计算的到期复盘与下一次计划 |
| `PUT /journal/watchlist/{instrumentId}` | 提交明确的 `following` 状态 |
| `GET /journal/instruments/{instrumentId}/timeline` | 用 `kind` 过滤研究、决策、正式成交及复盘，游标绑定 owner、标的、筛选和数据修订 |
| `GET /journal/decisions` | 按发生时间倒序列出本人全部标的的决策。支持 `q`、`instrument_id`、`action`、`review_status`、`outcome`、`from`、`to`、`cursor`、`limit`。日期使用北京时间。筛选、所属人或匹配结果变化后旧游标返回 409，重新从第一页读取 |
| `GET /journal/decisions/{decisionId}` | 决策详情、修订目录、复盘与成交原始及当前状态，可选 `revision` 读取旧版本 |
| `PUT /journal/decisions/{decisionId}` | 用 `base_revision` 新建或追加版本。默认发生时间为服务端录入时间，可补记过去时间。可关联同标的、同账户的正式成交及研究、资料的准确版本 |
| `PUT /journal/decisions/{decisionId}/reviews/{reviewId}` | 对当前明确查看的 `decision_revision` 追加复盘结论和下一步 |
| `GET /journal/evidence/{kind}/{evidenceId}/{revision}` | 核对留存的研究或资料版本 |
| `GET /journal/receipts/{key}` | 只读核对原请求结果 |
| `GET /accounts/{accountId}/valuations/latest` | 按业务日期取最新已保存估值的资产、日期、价格覆盖、过期和待核对状态，无估值返回 `valuation: null` |

决策与复盘记录独立于账本事实，原事件和纠错状态均可追溯。授权全量导出包含工作台关注与日志各版本，所有者数据删除覆盖工作台表。投资日志保留已存在的研究、资料和预测反馈。单次写入上限 32 KiB，日志所有者存储上限 3 MiB，超限返回 413。

决策列表的 `review_status` 适用于当前修订。以 `pending` 筛选时包含所有当前未复盘决策，也包含已到期项。`latest_review` 与 `outcome` 指最近一次已保存的复盘，可以来自历史修订。`q` 匹配标的、当前决策内容或各次复盘的结果与下次做法。

### LightTick 投资分盘

合同位于 `api-contracts/openapi/lighttick/investment-buckets.yaml`。路径相对 `/api/v1/lighttick/investments/accounts/{accountId}`。本人读取，`Cache-Control: no-store`。写入需要 `full` 模式。

| 方法和路径 | 用途 |
|---|---|
| `GET /buckets` | 当前分盘与持仓、未分配份额和现金、估值日期/覆盖、实际仓位及偏离、历史修订目录 |
| `PUT /buckets` | 提交完整分盘和分配，在同一事务内核对分盘及账户修订、追加版本和处理原请求重放 |
| `GET /buckets/versions/{revision}` | 读取不可变历史分盘和分配、生效时间及当时的账户修订 |

写入提交 `base_revision`、`base_account_revision`、`buckets`、`allocations` 和原 `Idempotency-Key`。现有持仓以账本期初和有效成交/纠错重算。每条分配填写本账户标的、实盘及正十进制份额；同标的跨盘合计不得超过当前有效份额。观察盘保存本人标的和假设。实盘目标为百分比，合计最多 100%；可不填目标。估值使用日期最新的已保存估值，分母为全账户持仓市值（含未分配持仓），现金单列。实际权重、偏离按精确十进制计算，偏离单位为百分点。未保存估值、行情覆盖不足、估值过期、持仓变化或账实待核对使对应结果为未知。成交或纠错造成超额时显示原分配和差额，修订不会被自动改写。保存上限为 20 盘、200 条分配及账户 500 个版本。授权导出和账户删除覆盖分盘版本。

### LightTick tutor first lesson

`GET /api/v1/lighttick/learning/authority` may advertise `tutor_supported`. The authenticated starter endpoint `GET /api/v1/lighttick/learning/tutor/starter` returns the available topic, vetted material title, source digest and current preparation availability. Pass `tutor_topic: "structured-thinking-v1"` to the existing `POST /api/v1/lighttick/learning/work` route-draft and first-lesson requests to use this material. Both steps use the existing versioned adoption and publishing commands. A published tutor lesson carries optional `tutor` metadata and retains the normal content fields.

`GET /api/v1/lighttick/learning/lessons/{lessonId}/tutor-work?content_version={sha256}` reads authorized private turns and reports whether new model actions are enabled. A `POST` to the same resource takes `Idempotency-Key`, `content_version`, `action`, `concept_id` and `question_id`. The `explain`, `example`, `hint`, `ask` and `feedback` actions require explicit `consent: true`. Follow-up questions may pass `parent_id` and `message`, and a feedback challenge passes both with the reviewed answer revision. Feedback reads the previously saved answer identified by `answer_revision` (the private state's `notes_revision`). The `reference` action records opening the reference analysis locally to that published lesson without calling the model. Clients may poll the original work ID or list, and cancel through the existing work endpoint. Changes to consent, publication or the answer fence pending results. Help and feedback keep lesson completion and dates under the learner's control.

### LightTick tutor observations

`GET /api/v1/lighttick/learning/lessons/{lessonId}/tutor-observation?content_version={sha256}` returns this learner’s authorization revision, available feedback turns, optional current observation and the separate lesson completion fact. Discover support from `tutor_observation_supported` in the learning authority response. The endpoint requires owner access and current reading and private-learning consent.

Use `POST` on the same path with the original `Idempotency-Key` and `{content_version, base_revision, action}`. Use `allow` with `turn_id` to authorize reuse of a successful, undisputed review of the current answer for up to 30 days. Use `correct` with the learner’s new context (up to 280 characters), or `stop` to end reuse. Feedback consent applies to the original request. Observation approval is a separate choice. Course completion and course evaluation remain separate.

Future explanations in the same scope may use a short observation and whether assistance was used, or the learner’s own correction. The worker rechecks the source, answer revision, publication, goal, continued-use permission and expiry before generation and when accepting a result. A response that used a superseded observation remains readable in private history and cannot serve as the parent of a new question. `can_follow_up` indicates which turns can still be used. Clients can submit a fresh question with the current one-request consent.

### LightTick work-report practice

An authenticated registered member can read the four-check rubric and their submission history with `GET /api/v1/lighttick/learning/lessons/{lessonId}/report-practice?content_version={sha256}`. Reading requires private-learning consent and access to that publication.

Use `POST` on the same path with `Idempotency-Key` and `{content_version, submission, parent_id, consent: true}`. Omit `parent_id` for the first draft. A revision must reference that member’s previous attempt for the same publication. The server stores the exact submission and queues feedback. Poll the history or `GET /api/v1/lighttick/learning/work/{workId}`. Checks cover the conclusion, evidence, risk and request. Any displayed quotation comes from the saved submission. The call records practice feedback and leaves course and execution state intact.

### LightTick ordinary task progress

Use `POST /api/v1/lighttick/tasks/{taskId}/progress` with `Idempotency-Key`, `X-LightTick-Task-Schema: 2`, `base_version` and an action for an open ordinary task in an active plan. The existing task owner and version rules apply. Reuse the exact key and body to recover the original result. Reusing a key with another body or attempting a stale write returns 409.

| Action | Fields and result |
| --- | --- |
| `record_partial` | Send `outcome` and optionally `remaining_work`, `actual_minutes` for additional measured effort and `remaining_estimated_minutes`. The first record without an explicit remaining estimate leaves it unknown. A later record can retain or replace the estimate. The same task stays in progress with its original estimate. |
| `set_remaining` | Send `remaining_estimated_minutes` from 1 to 1440, or `null` to mark it unknown. |
| `wait` | Send `reason` and optionally `check_date` in the account calendar. Waiting leaves the date and task identity intact and pauses execution until an explicit resume. |
| `resume` | Reopen the same waiting task. An overdue task goes to the continuation list until the user chooses its date. |
| `split` | After a partial result, send the new `title`, `scheduled_for` and positive `remaining_estimated_minutes`. The response contains `task` and `remaining_task`. Linking, transferring the open work, and storing the replay receipt are atomic. |

`GET /api/v1/lighttick/today` advertises `task_progress_supported`. Its `remaining_estimated_minutes` sums only known executable remainders, and `unknown_remaining_task_count` counts open tasks that lack one. `waiting_tasks` and `continuation_tasks` are separate from that day’s load. Task and plan reads expose `execution_progress` when recorded, including links before or after transfer. A task whose remainder was transferred retains its original record and uses the legacy terminal status `cancelled` with `transferred_to_task_id`. Older clients can continue to read the unchanged task status enum.

With task schema 2, `GET /api/v1/lighttick/today` may include `missed_tasks` for open ordinary actions dated yesterday in the account timezone. The current plan, goal and any linked stage must still allow arranging the task. Confirm a new date with the existing reschedule command and task version. The same task carries its steps and existing start time. This group is excluded from today’s executable minutes. An action with an estimate but no saved work can also appear in `continuation_tasks` for existing clients.

`GET /api/v1/lighttick/tasks/{taskId}` reads the original task and steps for the authenticated owner, including guest accounts and tasks on other dates. `scheduled_date` uses the account calendar and is omitted when absent. The response includes recorded time, notes and execution progress when available. Lesson tasks require current Zook reading authority. Missing, other-account and inaccessible lesson tasks return the same 404. Send the existing `X-LightTick-Task-Schema: 2` header for accounts with manual or adopted plans. This read uses `Cache-Control: no-store`.

`GET /api/v1/lighttick/search` and `GET /api/v1/lighttick/timeline` apply the same current Zook reading authority to lesson tasks before calculating page length and cursors. Ordinary tasks and independent records remain available within the same account. Both reads use `Cache-Control: no-store`.

`POST /api/v1/lighttick/change-proposals/{proposalId}/undo` accepts `base_version` and `Idempotency-Key`. It restores the prior estimate for a single unstarted ordinary action within 24 hours of acceptance. The original task ID, date and proposal remain visible. Proposed and started actions, old approvals without a saved pre-image, changed planning conditions and expired windows cannot be undone. A successful response includes the proposal's `undo.state: "undone"`. Repeating the same request and key replays the saved response. Proposal reads expose the available action or its reason and can find accepted changes by the resulting `applied_plan_id`.

Footprint entries with `kind: "proposal"` use separate event IDs and a `resource_id` for the proposal. `event` and `actor` distinguish generation, user confirmation, application and withdrawal. Existing snapshots may omit these fields.

Use `GET /api/v1/lighttick/timeline?filter=all|ai|mine` to select all entries, attributable AI events, or the owner's confirmations, changes and reversals. The server applies the filter and current visibility before paging. Continue with a cursor from the same filter, or omit the cursor after switching filters. Legacy cursors and unattributed snapshots remain available in `all`.

Footprint search and filtering (F4) narrow the same stream before paging: `kind=record|goal|task|proposal` restricts one object kind (`course` / `article` are rejected until real rows exist), `q` is a case-insensitive containment keyword matched against the row title and snippet (proposal rows match their reason), and `from` / `to` bound `occurred_at` inclusively — each accepts an RFC3339 instant or a `YYYY-MM-DD` UTC date, where a date-only `from` starts that day and a date-only `to` covers the whole day. All parameters combine freely with `filter` and `aggregate`, and cursors are bound to the complete scope (`filter` + `kind`/`q`/`from`/`to`): paging with a changed scope returns `REQ_FIELD_INVALID` instead of silently mixing pages. Under `aggregate=proposals` the same keyword and date predicates choose the anchoring transition, keeping aggregated cards consistent with one-row-per-transition filtering.

Footprint rows for cross-period review agreements and daily-limit planning conditions (`review_agreement_*`, `goal_condition_*`) carry `snippet` text from the owner's own confirmed revision selected by `agreement_id` + `agreement_version` / `condition_id` + `condition_version`: the confirmed statement for agreements, and a human-readable summary ("every day 120 minutes (2026-12-15 to 2026-12-21); reason", with a null limit reading as "no daily limit") for conditions. The snippet never joins the originating review/reflection body, so revoking a source does not leak historical source text and a missing revision falls back to the previous no-snippet row.

Use `GET /api/v1/lighttick/timeline?aggregate=proposals` to fold each proposal lifecycle (generated, confirmed, applied, undone) into one card whose `proposal.steps` carry the complete transition history with per-step trace IDs identical to the non-aggregated row IDs. The card is positioned at the proposal's latest transition matching the `filter`, while `proposal.state` always reflects the newest transition and `proposal.plan_id` / `applied_plan_id` / `goal_id` feed the plan, goal and reverse-proposal entries. Pages never split or duplicate one proposal. Cursors from `aggregate=none` (the default, one row per transition) and `aggregate=proposals` are not interchangeable.

Effort accounting (G5b) separates recorded effort from estimates on task reads, `GET /api/v1/lighttick/growth/overview` and `GET /api/v1/lighttick/rhythm/weekly`. Task reads expose `actual_minutes_by_source`, a per-entry breakdown (`{timer, manual, estimate, unknown}`) that always sums to `actual_duration_minutes` / `actual_minutes`; records booked before G5b carry no breakdown and read back entirely as `unknown` (the G5a unknown-source rule), and only `timer` minutes may be presented as measured. The growth overview's day, week, recent and totals blocks, plus the weekly `stats`, carry an `effort` summary with three columns: `recorded_minutes` (= `timer_minutes` + `manual_minutes` + `unknown_minutes`; estimates never pose as measured), `estimated_minutes` (the tasks' planned estimates, with `carried_estimate_minutes` annotated separately for estimate booked as actual), and `unrecorded_tasks` (completed tasks with no recorded minutes at all). The legacy blended `minutes` field keeps its old meaning for older clients. Release note (accounting change): overview totals shrink versus the old blend whenever estimates used to fill in for missing records.

`q` on `/api/v1/lighttick/records` and `/api/v1/lighttick/search` also matches the current saved guided answers, including work takeaways and next actions. The query is a case-insensitive literal substring. Global search can show the matching answer as a bounded snippet and continues to exclude archived records. The record list honors its existing date and archive filters. Historical revisions remain available through the requested record's own history. Record reads use `Cache-Control: no-store`.

Use `POST /api/v1/lighttick/tasks/{taskId}/reschedule` with `Idempotency-Key` and `{base_version, target_date}` to move a pending task or a supported in-progress task within its active plan from today onward. An ordinary task started before today can move from yesterday when it qualifies as a missed action. Ordinary tasks also respect the goal deadline and linked stage dates. A task with unknown remaining effort needs an explicit estimate before moving. The action retains its ID and steps. Capacity checks use the remaining estimate. For explicit completion, omitting `actual_duration_minutes` preserves existing actual effort. Sending it with `actual_duration_incremental: true` adds measured minutes. Legacy clients supply the total. The cumulative total is capped at 1440 minutes.

### LightTick next-week advice

`GET /api/v1/lighttick/goals/{goalId}/next-week-advice?period_start=YYYY-MM-DD&period_end=YYYY-MM-DD` returns availability, the reviewed dates, the Monday–Sunday immediately following the reviewed dates in the account timezone and, when present, the latest run for those dates. Reviewing the previous week during the current week uses the current week, with past business dates unavailable for new tasks. If the following week has already ended, new advice uses the next upcoming week. Existing runs retain their captured dates. The review range may cover up to seven dates. The response is private and can be polled for run status. History remains accessible when generation is disabled.
`availability` shows the shared account and per-goal planned effort, plus the account-local dates, daily limits, rest days, unavailable weekdays and the goal deadline for the next-week range. An unset limit or incomplete effort yields null remaining minutes; work on other goals contributes only aggregate totals. New runs also keep the captured snapshot in `latest.availability` so the reviewed basis stays visible after later changes. When new work cannot fit, the model may suggest keeping the existing arrangement; an explicitly transferred action reuses its own reservation and is checked once against the resulting schedule.

Use `POST` on the same path with `Idempotency-Key` and the reviewed dates in the JSON body. Generation requires an active goal, registered LightTick membership, enabled AI coaching and the planning worker. It reads bounded facts and numeric capacity for that one goal. The optional `source: {reflection_id, reflection_version, excerpt}` authorizes an exact excerpt of up to 500 characters from the specified accessible reflection for that request. Stored task outcomes, waiting reasons, private notes and unrelated goals are not implicit prompts. Generation schedules no tasks. Source changes, disabling the model and invalid output can prevent a run from succeeding.

`POST /api/v1/lighttick/goals/{goalId}/next-week-advice/{runId}/decision` takes `Idempotency-Key`. Send `{decision: "keep"}` to keep the existing plan. To apply, send `{decision:"apply", tasks:[{id,title,scheduled_for,estimated_minutes,completion_criteria}]}` with a reviewed subset. IDs identify the original suggestions, so a client cannot attach different source tasks. Confirmation checks current versions, date and goal deadline, known remaining work, daily limits and applicable weekly capacity. A source-linked action transfers its remaining work atomically, preserving the original output and effort. An independent action leaves original tasks active. The returned `plan_id` belongs to the existing manual plan workspace. Repeat the exact body and key to retrieve the same decision. Re-review on a stale version or changed evidence. A transport failure does not imply that the decision was rejected.

### LightTick cross-cycle agreements

Registered owners can turn a reviewed conclusion into a durable cross-cycle agreement. Agreements carry provenance and are separate from confirmed daily budgets, which keep using reviewed condition commands.

- `GET /api/v1/lighttick/goals/{goalId}/agreements` lists entries with their full revision chains, so corrections and retractions stay readable. With `period_start` and `period_end` (optional, both required together), each entry also reports `window_status` — `carried`, `not_carried` (the owner did not allow future carry), `expired` (a temporary agreement's window ended), `upcoming`, `retracted`, or `source_revoked` (the reviewed source was deleted or edited and no longer backs the entry).
- `POST /api/v1/lighttick/goals/{goalId}/agreements` takes `Idempotency-Key` and `{id, base_version, source_kind, source_ref_id, source_ref_version, statement, scope, starts_on, ends_on, carry_forward, reason}`. `source_kind` is `next_week_advice`, `reflection` or `condition`; the source must exist at creation. `scope` is `ongoing` (`ends_on: null`) or `temporary` (bounded window). `carry_forward` is the owner's separate permission for future planning to inherit the statement. Confirmed daily budgets are not agreements and cannot be created here.
- `POST /api/v1/lighttick/goals/{goalId}/agreements/{agreementId}/correction` takes `Idempotency-Key` and `{base_version, base_revision, statement, scope, starts_on, ends_on, carry_forward, reason}`. The correction appends a new revision linked through `corrects_revision`; provenance stays fixed, a temporary agreement cannot silently become ongoing, and retracted agreements cannot be corrected (confirm a new one instead).
- `POST /api/v1/lighttick/goals/{goalId}/agreements/{agreementId}/retraction` takes `Idempotency-Key` and `{base_version, base_revision, reason}`. Retraction keeps the original wording and window, stops affecting future planning drafts, and leaves every confirmed revision readable.

An AI interpretation can be stored only with `ai_interpretation` plus `ai_interpretation_authorized: true`. It is always labeled separately as interpretation and never travels into planning; carry only includes the owner's confirmed statement. Agreements are stored in the goal's `confirmed_coach_agreements` audit scope and cannot be manufactured or erased through general goal PATCH.

Planning draft generation inherits eligible agreements automatically: active, carrying forward, overlapping the planning window and still source-backed. `POST /planning-sessions/{session_id}/drafts` accepts `excluded_agreement_ids` to remove advisory agreements from this draft one by one (budget conditions cannot be excluded there), and optional `agreement_refs: [{id, revision}]` pins. A pin that is corrected, retracted, expired or source-revoked fails with an explicit `409`/`422` instead of silently planning around it. The inherited statements are labeled `carried_agreements` in the generation input so the draft stays consistent with them.
`POST /api/v1/lighttick/goals/{goalId}/review-agreements` requires `Idempotency-Key` and the active goal's current `goal_version`. Create with `version: 0` and an explicit source (`weekly_review` or `reflection`, ID and current version), statement, scope and effective dates. Correct an existing agreement by submitting its latest revision. Use `active: false` to append a withdrawal. A temporary preference lasts at most seven business dates. Ongoing scope is an explicit choice with no end date. A saved agreement is scoped to the goal and does not create tasks. Existing daily limits are changed through `POST .../conditions`, which now accepts an optional source for the confirmed revision.

Continuation reads expose agreement history and applicable IDs. Next-week advice reads also show confirmed conditions and the agreements captured by a generated run. To omit a preference from one draft, send its ID in `excluded_agreement_ids` on the generation request. Exclusion never changes daily limits or withdraws the preference. A revoked or superseded source does not enter future advice. A pending draft is revalidated before use. Already confirmed decisions and tasks remain readable. Only the person's explicitly saved statement enters this context. AI output and one-time excerpts do not create agreements.

### LightTick shared weekly planning budget

Registered LightTick owners can read `GET /api/v1/lighttick/planning-capacity?date=2026-11-23`. Omitting the date uses the account business date. Every view represents Monday through Sunday in the account time zone, including weekends. Responses use `Cache-Control: no-store`.

Use `PATCH /api/v1/lighttick/planning-capacity` with `Idempotency-Key`, the latest `base_version` (initially 0), and `weekly_available_minutes`. Null disables the budget and 0 keeps a week free of new scheduled work. The default `plan_percent` is 80. Send 100 to use all available minutes. A change preserves existing arrangements and completion history. Android may send POST on this exact path with `X-HTTP-Method-Override: PATCH`; both transports use the same idempotency receipt.

The shared total includes scheduled work on active goals and active plans across the owner. Recorded completion uses its actual duration when present and counts in its completion week. Unfinished work uses the remaining estimate. Transferred and cancelled open items release their old reservation. The separate unknown counts disclose incomplete estimates; `remaining_minutes` is null when the total is incomplete. Over-limit confirmations return `422 LIGHTTICK_WEEKLY_CAPACITY_EXCEEDED`. Additional work requiring a missing estimate returns `422 LIGHTTICK_WEEKLY_CAPACITY_ESTIMATE_REQUIRED`.

With a budget enabled, general AI plan activation requires explicit dates because the existing Today fallback would otherwise show undated actions as executable. Undated manual entries can still be kept for later arrangement.

Use `GET /api/v1/lighttick/planning-capacity/preview?plan_id=…&plan_version=…` to review an owned saved manual draft or the current AI draft from a planning session. The read uses the account's calendar and the current budget. Each affected week reports known current, retained, proposed and projected minutes, shortfall against a configured limit, and counts of unknown time. Subject rows reflect the applicable subject limits. Undated actions are counted separately. A capacity block is reported in `block_reason`. Review stale draft, goal, and source-task conflicts before requesting a new preview. The preview uses `Cache-Control: no-store`. Confirmation still validates the proposed work against the current account state.

### LightTick goal list pagination

Start with `GET /api/v1/lighttick/goals?limit=20`. Paginated results are ordered by creation time, newest first, with ties broken by descending goal ID. Goal edits do not change that order. Pass the returned `next_cursor` unchanged to read the next page. The last page returns `null`.

Page sizes range from 1 to 100. A request with only a cursor defaults to 20 goals. The cursor is scoped to the authenticated LightTick member. Malformed cursors and cursors from another account return 400. Requests that omit both parameters retain the existing complete list for older clients.

### LightTick review of goal conditions and task dates

Use `POST /api/v1/lighttick/goals/{goalId}/conditions/preview` with `{period_start, period_end, condition, moves}` to review an account-local window of up to 31 days. A move supplies `{task_id, base_version, target_date}` for an upcoming ordinary action in its confirmed plan. Send `condition: null` to reconcile an already saved condition. The preview returns daily limits and reserved effort before and after, task dates and affected shared capacity, without writing; completed records stay visible and read-only, and condition-only reviews may include past dates or a paused goal.

Submit the same input with its `preview_revision` to `POST /api/v1/lighttick/goals/{goalId}/conditions/apply` with `Idempotency-Key`. The server checks the current account state and atomically saves the condition revision, task dates and receipt. Reuse the identical key and body to recover an accepted receipt; preview again on a version conflict. The standalone `POST /conditions` still saves a condition without moving tasks. Outstanding work can appear as `condition_adjustment` on continuation responses and `condition_adjustments` on Today; an existing manual draft can report `conditions_review_required`.

### LightTick planning agenda

Use `GET /api/v1/lighttick/planning-agenda?starts_on=2026-11-30&ends_on=2026-12-06` as a registered LightTick owner. Both parameters are inclusive local calendar dates. Windows may cover at most 31 days. The read returns `starts_on`, `ends_on`, `timezone` and items sorted by scheduled date then stable ID. Each item gives its goal and action IDs and titles, task status, scheduled date, estimated minutes and recorded actual minutes when available. Agenda items, Today tasks, and task details include `subject_id` and `subject_title` when the parent plan is linked to a subject.

The agenda uses the action's current date, including a move beyond the original plan dates. It shows open dated actions on confirmed active plans for active or recovering goals and keeps completed entries on active plans when their goal stops. Stopped learning routes do not show pending lessons; access to learning entries follows the account's current reading authority. Draft, cancelled and undated actions are excluded. Switching the range writes nothing. The response uses `Cache-Control: no-store`. Invalid, reversed or oversized bounds return `400 REQ_FIELD_INVALID`.

Use the optional `goal_id` to limit the agenda to an owned goal. An unknown or inaccessible goal returns `404 LIGHTTICK_RESOURCE_NOT_FOUND`. Set `include_completed_history=true` to include completed actions from superseded plans in the same scheduled date window. Pending actions from superseded plans stay out of the agenda and current learning access still applies. Omitting both optional parameters shows current dated actions across your goals.

### LightTick planned rest

Read `GET /api/v1/lighttick/planning-calendar/rest?date=YYYY-MM-DD` for an account date's `planned_rest`, `version` and `scheduled_action_count` from the confirmed agenda. A date with no choice has version zero. Send `PUT /api/v1/lighttick/planning-calendar/rest` with `Idempotency-Key` and `{date, planned_rest, base_version}` to save or clear a choice for today or a future account-local date. A cleared date retains its version. Past dates are read-only.

Marking rest preserves existing actions and completion facts. Today includes `planned_rest: true` for an explicit mark, and the agenda includes `rest_dates` for its selected window. New growth actions on those dates require choosing another date or clearing rest. Saved-plan capacity review reports `block_reason: "planned_rest"` and `planned_rest_dates`. Confirmation or a conflicting new task placement returns 422 `LIGHTTICK_PLANNED_REST_CONFLICT`. Existing work can still be finished.

### LightTick planning calendar availability

Read `GET /api/v1/lighttick/planning-calendar/availability` for `{available_weekdays, version}`. ISO weekdays use Monday as 1 and Sunday as 7, with distinct entries returned in ascending order. The default `null` at version zero allows all days. An explicit empty array allows no standard day. Use `PUT` on the same path with `Idempotency-Key` and `{available_weekdays, base_version}` to save the preference. Blocked standard days reject new dated work with 422 `LIGHTTICK_UNAVAILABLE_PLANNING_DAY`, while explicit planned rest keeps precedence.

### LightTick ordinary task prerequisites

Read `GET /api/v1/lighttick/tasks/{taskId}/prerequisite` for the owned ordinary task's current prerequisite, version, edit availability and choices. Set or remove its single predecessor with `PUT` and `Idempotency-Key`, using `{base_version, prerequisite_task_id}`. Use `null` to remove it and reuse the same body and key after a lost response. An unstarted pending task in an active confirmed plan can select another ordinary action in that plan. Self links, cycles and inaccessible choices return 422 `LIGHTTICK_TASK_PREREQUISITE_INVALID`.

Only completion of the original prerequisite satisfies the link. An unmet or unavailable predecessor blocks start, completion, execution progress and checking steps, including corresponding offline writes, with 409 `LIGHTTICK_TASK_PREREQUISITE_BLOCKED`. Date and estimate edits can retain the original task and its reservation. Task detail and period agenda can include `task_prerequisite`. Today can show `prerequisite_waiting_tasks` and `prerequisite_ready_tasks` separately from executable minutes. A formerly due action retains its original date until the owner confirms a valid new date.

### LightTick stage outcome evidence

Read `GET /api/v1/lighttick/goals/{goalId}/outcome-evidence` for an owned goal. Filter by `stage_id` or an inclusive account-local date window with `starts_on` and `ends_on`. Request `include_task_choices=true` with a stage ID to show the stage's completed tasks in that window. Each evidence item identifies its stage, occurrence date, recording timestamp, metric, value, and whether that revision is current. A correction is resolved across the entire history before a date filter applies.

Send `POST` on the same path with `Idempotency-Key`, `{stage_id, occurred_on, metric, value, task_id?, corrects?}` to append evidence or a correction. Evidence is append-only: a correction references the current revision's `id` and `version`, and a stale reference returns 409 `LIGHTTICK_VERSION_CONFLICT`. A stage holding outcome evidence cannot be removed from a goal roadmap.

### LightTick annual planning

Use `GET /api/v1/lighttick/planning-year?year=2026` to read an owned annual overview. Omitting `year` uses the account's current business date. The response includes the calendar year, account timezone, business date, eligible goals with roadmap versions and outcomes, and twelve monthly counts. It shows undated stages and stages whose dates intersect the year. Draft, active and recovering goals are available for planning. Paused and ended goals appear when the year includes their deadline, a dated stage or qualifying action history.

Monthly counts use each confirmed action's current scheduled business date and stable identity. A completed action appears in both the scheduled and completed counts. Open actions require an active plan and an active or recovering goal. Completed history on confirmed active or superseded plans remains visible. Current learning access applies. Use `/api/v1/lighttick/planning-capacity` for the separately managed weekly budget.

Send `POST /api/v1/lighttick/planning-year/confirm` with `Idempotency-Key`, `year` and up to 30 distinct goal changes. Each change supplies `goal_id`, `base_version` and the complete ordered `stages` definitions from the goal's canonical roadmap. Keep stages outside the year intact. Normal deadline, saved outcome and linked-plan rules apply. Confirmation updates the affected roadmap versions together and returns the annual overview. A stale, inaccessible or invalid change rolls back the entire request. Confirmation preserves goal deadlines and scheduled work. Repeat the same key and body for the original result. Reads and confirmation responses use `Cache-Control: no-store`.

Send `POST /api/v1/lighttick/planning-year/draft` with `Idempotency-Key`, `year`, one to eight existing editable `goal_ids` in priority order and an optional `focus` of up to 500 characters. The endpoint uses the existing full-scope planning and coaching configuration. Poll `GET /api/v1/lighttick/planning-year/draft/{runId}` for `queued`, `running`, `succeeded`, or `failed`. Repeat the original request and key to recover the same run. Both responses use `Cache-Control: no-store`.

A successful draft provides a summary, whole roadmap definitions and versions for any proposed changes, month focus and advisory weekly minutes by selected goal. The weekly total uses the account's current planable limit. When that limit is undefined, all allocation minutes are null. Budget, date or selected-goal changes during generation can invalidate a draft. Review, edit and confirm chosen roadmap definitions through the existing annual confirmation endpoint. Time allocations remain advisory, and later scheduling checks actual capacity again.

When estimated weekly time exceeds the shared allocation, `weekly_tradeoff` shows the estimated demand, available minutes, exact shortfall and per-goal estimates in the selected priority order. A `decision_needed` result has empty changes, month focus and allocations. A `reduced_scope` result includes the alternative allocation and any validated stages for review. For accounts without a weekly limit, all allocation minutes are null and the tradeoff is omitted.

### LightTick goal roadmap

`GET /api/v1/lighttick/goals/{goalId}/roadmap` reads a registered owner's stages in their saved order. Older goals start at `version: 0` with an empty list. A stage has a stable ID, a title, a criterion for confirming its outcome, and optional inclusive calendar dates. If linked plans exist, the ten latest are returned with their source, status and period. All successful roadmap responses use `Cache-Control: no-store`.

Send `PATCH` to the same path with `Idempotency-Key`, the latest `base_version`, and the ordered `stages` definitions. Supply both dates or null for both. A stage can end on or before a valid goal deadline. Preserve IDs when editing or reordering. Saving a roadmap creates no dated actions. Existing milestones and confirmed work are retained. A stage with evidence or linked plans cannot be removed.

`POST /api/v1/lighttick/goals/{goalId}/roadmap/stages/{stageId}/outcome` takes the idempotency key, `base_version`, `state` (`achieved` or `reopened`), and a nonempty `note`. The server records the timestamp. The current decision is in `outcome` and up to ten earlier decisions appear in `outcome_history`. The existing goal event log retains older decisions. Reopen an achieved stage before editing its criteria, title or dates. Paused and ended goals remain readable. An invalid definition returns `400`, a missing owned resource returns `404`, and a stale version or an ineligible transition returns `409`.

### LightTick goal subjects

`GET /api/v1/lighttick/goals/{goalId}/subjects` returns the registered owner's subject definitions, recent evidence and weekly usage. An existing goal with no subjects returns `version: 0` and an empty list. The week is Monday to Sunday inclusive in the account time zone. Responses use `Cache-Control: no-store`.

Send `PATCH` to the same path with `Idempotency-Key`, the current `base_version`, and up to 30 definitions. Each definition includes `id`, `title`, `outcome_criteria`, `priority`, `weekly_minutes` and `archived`. Keep IDs stable. The minutes are an absolute subject limit independent of the account allocation percentage. Null leaves only applicable account and plan limits, and zero disallows new weekly load with positive effort. Changing a limit keeps recorded and scheduled work. Archive a subject with linked plans or evidence to retain its history.

Use `POST /api/v1/lighttick/goals/{goalId}/subjects/{subjectId}/outcomes` with the idempotency key, `base_version` and a nonempty `note`. An optional `task_id` must be an owned task linked to the same goal and subject with saved partial or completed work. The latest observation appears in `latest_outcome`. Up to ten earlier observations appear in `outcome_history`, and the goal event log retains older observations. Paused and ended goals and archived subjects remain readable.

For scoped actions, dated additions and reviewed rescheduling recheck the owner and subject limits in the same transaction. Completed tasks count their actual minutes when available, while pending tasks count their remaining estimates. A subject needs an estimate when its existing pending work leaves usage uncertain. Over-limit and missing-estimate rejections return `422 LIGHTTICK_SUBJECT_WEEKLY_CAPACITY_EXCEEDED` and `422 LIGHTTICK_SUBJECT_WEEKLY_CAPACITY_ESTIMATE_REQUIRED`. A new plan for a missing or archived subject returns `409 LIGHTTICK_PLANNING_SUBJECT_UNAVAILABLE`.

### LightTick goal result milestones

`GET /api/v1/lighttick/goals/workspace` returns each goal's result and saved milestones in the standard response envelope. To update an active goal, send `PUT /api/v1/lighttick/goals/{goalId}/result` with `mode` and optionally `milestones` (up to 50 entries with unique `id`, a nonempty `title`, boolean `completed`, and optional RFC 3339 `completed_at`). Supplying a list replaces the stored list. Omitting it preserves the list when switching metrics. To clear it, send `{ "mode": "unset", "milestones": [] }`. Milestones mode requires a nonempty list and defaults `target` to its length. Invalid input returns `400 REQ_FIELD_INVALID`, and an inactive goal or a concurrent update returns `409`.

### LightTick learning modules and study notes

`GET /api/v1/lighttick/learning/modules` returns the signed-in member's modules after reading consent. The collection and lesson lists accept `module_id`; their cursors bind to the filter. A new collection may specify a predefined or owned `module_id` and a description. Later writes retain the module and preserve the description when omitted. A published lesson inherits its collection's module.

`GET /api/v1/lighttick/learning/continuation` browses published lessons on active courses after reading consent. It considers private completion only when the member has granted private-learning consent. Pass `collection_id` to limit it to one course.

`GET /api/v1/lighttick/study-notes` supports `q`, `kind`, `page` and `page_size`. `GET /api/v1/lighttick/study-notes/{kind}/{courseId}` returns a note or `data:null`. Save on the same path with `PUT`, `notes`, optional `answers`, `base_revision`, and `Idempotency-Key` or the legacy body `key`. Writes require full scope. A stale revision returns 409 and the original key with the original payload replays the receipt.

## LightTick 已确认计划局部重排

注册用户可通过 `GET /api/v1/lighttick/plans/{planId}/reschedule` 查看本人活动计划可以改期的行动和日期范围。请求使用任务合同版本 `X-LightTick-Task-Schema: 2`。

`POST /api/v1/lighttick/plans/{planId}/reschedule/preview` 接收 `base_plan_version` 和 `moves`。每项指定 `task_id`、`base_version`、`target_date`。预览校验计划范围、休息日、可安排日、阶段截止和容量，返回所选行动的原日期、新日期与 `preview_revision`。预览无任务写入。

`POST /api/v1/lighttick/plans/{planId}/reschedule/confirm` 带同一组选项、`preview_revision` 和 `Idempotency-Key`。服务端再次检查后在同一事务更新指定任务，保留任务 ID，写入既有任务及同步事件。同键同请求返回原回执。版本或约束变化时重新预览。接口响应使用 `Cache-Control: no-store`。

## LightTick 家庭理财

`/api/v1/lighttick/household-finance` 使用注册用户的 LightTick 身份。资源仅本人可访问，响应使用 `Cache-Control: no-store`。`core` 保留读取和导出，`full` 支持提交命令、情景及分析。币种为人民币，业务日使用上海时区。金额为精确十进制字符串，未知值返回 `null` 或明确的缺项标识。

`GET /household-finance` 可传 `date` 查看该日账面口径，可传 `month`（`YYYY-MM`）计算月报预览。当本人核对完该期证券资金流后，可带 `flows_confirmed=1` 预览投资收益金额。账户包含余额、来源日期、可用金额、可用日与估值覆盖。关联证券账户仅采用本人原账户中已保存的估值。近期缺口和月报按已核对范围计算。

`POST /household-finance/commands` 提交 `base_revision`、`kind` 和 `data`。所有命令带 `Idempotency-Key`，返回 `revision` 与变更 `id`。同键同输入重放原回执，版本或输入不同返回 `409`。

| `kind` | `data` |
| --- | --- |
| `account` | `name`、`kind: asset / liability / investment`，可带已有 `id` 或 `investment_account_id`。 |
| `balance` | `account_id`、`date`、`balance`，可带 `available` 和 `available_on`。同一日期的新观测成为该日的最新来源。 |
| `goal` | `name`、`amount`、`due_date`，更新时带已有 `id`。 |
| `allocation` | `account_id`、`goal_id`、`amount`。零金额释放已有预留。 |
| `obligation` | `name`、`amount`、`due_date`、`direction: incoming / outgoing`、`status: planned / confirmed / settled`，可带 `id` 和 `goal_id`。 |
| `transfer` | `from_account_id`、`to_account_id`、`amount`、`fee`、`date`、`status: pending / settled`，更新时可带 `id`。已核对在途可引用 `debit_observation_id` 与 `destination_observation_id`，实际到账可带 `settled_on`。 |
| `report` | `month`，可选择 `flows_confirmed`。文档保留各自采用的盘点时点及来源。 |

`POST /household-finance/investment-preview` 使用选中的家庭账户 ID、已有标的、拟议动作、假设金额、费用、资金范围、现金底线、可选权重上限、自设跌幅和最迟用钱日。买入或加仓的金额包含费用，减仓、卖出或赎回的金额为扣费前毛额。`available_on` 表示情景中的可转回日期，同日时序未知则按未确认覆盖处理。返回当前和模拟的证券持仓市值、仓位、家庭现金、压力损失以及 `preview_id`。证券仓位分母为所选账户内的持仓市值。模拟请求不会产生实际成交。

`POST /household-finance/investment-decisions` 带原 `scenario`、`preview_id`、本人 `reason`、可选 `counterevidence` 与 `review_on`，并提交 `Idempotency-Key`。服务器重算和比对后写入已有证券决策日志，并保存同一时点的家庭比较结果，返回 `decision_id` 和 `preview_id`。`GET /household-finance` 在 `decisions` 返回这些结果。持仓和结算继续由投资账本确认。

`POST /household-finance/analysis` 需明确 `consent: true`。目标传 `goal_id`。月报传 `month`，可按 `report_id` 选择已保存版本，或用 `flows_confirmed` 解释当前预览的核对口径。投资传原 `scenario` 和页上 `preview_id`，来源变化时返回 `409`。服务先计算可核对的 `points`，再按 `mode: rules / ai` 和 `reviewed_at` 返回。受控的 `household_finance_review` 只向模型发送问题类别及匿名发现代码，模型只调整已有要点的顺序。场景须为路由配置 `costUsdPerMillionInputTokens` 和 `costUsdPerMillionOutputTokens` 两个保守费率。缺费率、超过上限或模型故障时保留规则结果，上海业务日每个用户最多尝试六次模型排序。

`GET /household-finance/export` 导出本人的家庭账本、历史观测及保存报告，既有证券账本在原导出范围。家庭账本随现有 LightTick 本人删除流程清理。唯一合同为 `api-contracts/openapi/lighttick/household-finance.yaml`。

## LightTick 提案撤销与时间线事件（G7/G8）

`POST /api/v1/lighttick/change-proposals/{proposalId}/undo` 撤销已接受提案造成的排期变更，恢复接受前的排期。请求带 `Idempotency-Key`，请求体为 `LightTickVersionedCommandRequest`（含 `base_version`，取提案当前 `version`）。成功返回提案数据，`status` 进入新终态 `undone`（状态机 `accepted → undone`）。v1 硬边界：仅支持排期调整（`defer_task`）类提案一键撤销，diff 含其他动作返回 `409`；且要求提案带接受时写入的排期快照（功能上线前接受的历史提案缺快照，返回 `409`）。放行条件为全部满足：接受在 24 小时内、受影响任务均未开始（无执行进度且状态为 `pending`/`deferred`）、提案所依据的规划条件未变化、当前生效计划仍是接受时生成的计划。任一条件不满足返回 `409`，带客户端可直接展示的中文原因并引导生成反向提案；提案不存在返回 `404`。撤销按快照原子回退受影响任务的排期与状态，`accepted` 提案转 `undone`，计划谱系与账本全保留。成功撤销写入 `undone` 时间线事件并归属 `user`，足迹账本同时保留原变更与撤销记录。同键重放返回原结果，不二次撤销。

`LightTickTimelineItem` 新增可选 `event`（`generated`、`confirmed`、`modified`、`undone`、`applied`）与 `actor`（`user`、`ai`、`system`）。缺省 `event` 视为普通状态快照，缺省 `actor` 按 `system` 显示，与旧条目兼容；字段随时间线读取返回。

### OrangeWrite invitations

These endpoints require the OrangeWrite Bearer session and `X-App-Id: ai_novel`. They use the same account-region and billing-environment rules as other OrangeWrite credit endpoints.

| Method | Endpoint | Result |
| --- | --- | --- |
| GET | `/api/v1/ai_novel/invitations` | Own code, redemption eligibility, prompt visibility, and inviter progress. |
| GET | `/api/v1/ai_novel/invitations/history` | Delivered redemptions for this account and billing environment, newest first. Each item includes code, redeemedAt, rewardType and localized rewardText. Credit rewards also include points. Revocation preserves prior rewards. |
| POST | `/api/v1/ai_novel/invitations/redeem` | Body `{"code":"ABC234"}`. Returns the status and original reward amounts. Retrying the same code never grants again. |
| POST | `/api/v1/ai_novel/invitations/dismiss` | Saves dismissal of the bookshelf prompt. Eligible users can still redeem through Account. |

China accounts must have a linked phone number and other accounts a linked email address to retrieve their code or redeem. Status returns a null code and `requiredBinding` when contact verification is needed. The redeem endpoint returns HTTP 429 during the account cooldown, with `Retry-After` and `data.retryAfterSeconds`.

The chapter task counts a successful `chapter_draft` LLM request started after redemption. Both the original redemption and this chapter task count once per invited account. See the [OpenAPI contract](api-contracts/openapi/ainovel/invitations.yaml) for response fields and errors.

Friend redemption requires an account that joined OrangeWrite on or after the campaign start and less than 168 hours ago. Older accounts receive HTTP 403 `INVITATION_EXPIRED` when attempting a new friend redemption. `canRedeem` and the signup prompt concern friend codes. `canRedeemPromotion` keeps the same input available regardless of age or friend history. Each promotion can be redeemed once per account. On success display `rewardText` and the optional second line `inviterRewardText`. Promotions omit the second line even when status includes an earlier friend receipt. History returns a compact `rewardText` localized at read time. Both endpoints use `X-App-Locale`. Treat `rewardType` as an open string and display the text even when the type is unfamiliar or points are absent. Existing numeric credit fields remain available.

### LightTick 专注与休息

已注册账号可在 core 和 full 下使用 `/api/v1/lighttick/focus`。各端点使用 `Cache-Control: no-store`。

- `GET /focus/current` 读取当前会话和偏好。`PUT /focus/preferences` 更新默认专注分钟、休息分钟和提醒偏好。
- `POST /focus/sessions` 开始专注或休息。每个账户最多一场进行中或已暂停的会话。`GET /focus/sessions` 分页读取历史。`GET /focus/sessions/{sessionId}` 查询指定会话。
- `POST /focus/sessions/{sessionId}/commands` 支持暂停、继续、提醒延后、关闭提醒、保存和作废。写入使用请求键和版本检查。`GET /focus/requests/{requestKey}` 可恢复原收据。

业务日按会话开始时的账户时区确定。到时提示和显式保存是两步。专注历史计入已保存且大于零的专注时长，课程、行动和现有任务的完成仍由各自流程确认。

### LightTick 独立阅读

已注册 LightTick 账号通过 `/api/v1/lighttick/reading/independent` 访问自己的粘贴文章、阅读事实和任务。成功响应使用 `Cache-Control: no-store`。`GET /library` 和 `GET /catalog` 提供分页列表和分类。导入先用 `POST /import-preview` 核对重复来源，再用 `PUT /articles/{articleId}` 明确采用新文章或新版本。文章的版本、设备位置、私有反馈、归档和删除均可独立核对。写请求使用 `Idempotency-Key` 及合同要求的当前版本，`GET /receipts/{operationId}` 可读取原回执。

`/vocabulary` 保存带原文版本的词条和复习记录。`/sources`、`/preferences`、`/recommendations`、`/schedule` 和 `/work` 管理阅读来源、每日推荐及采集、摘要、翻译和精读任务。任务结果固定原文版本，采纳后才写入阅读库。core 可读历史及回执，可取消任务、关闭推荐、停止指定日程或管理阅读备份。新建和编辑内容需要 full。

`POST /backups` 创建固定版本的分片阅读副本，随后从 `GET /backups/{backupId}` 读取清单，再从 `GET /backups/{backupId}/parts/{partIndex}` 逐片下载并校验摘要。`POST /articles/{articleId}/delete` 使用预览摘要确认永久删除，同时撤销含原文的阅读副本并对既有回执记录清除标记。账户删除清理独立阅读数据。

知识条目、回顾来源和实践可引用 `kind=article` 及确切内容版本。回顾分别呈现 `article_saved` 和 `article_read`。删除原文后保留本人写下的知识和实践，原文摘录停止提供。账户数据导出含独立阅读内容。

### LightTick 账户备份与恢复

注册账号可在 `/api/v1/lighttick/backups` 管理本人备份。响应使用 `Cache-Control: no-store`。`POST /backups/export` 接收空对象，冻结并签名业务数据。`GET /backups` 返回清单，`GET /backups/{backupId}` 下载签名包，`DELETE /backups/{backupId}` 删除副本。每个账号最多保留 10 份备份或预检，单份归档至多 8 MiB。

full 模式下，`POST /backups/preflight` 检查签名、账户、数据库结构和存储额度。预检有效期为 24 小时。确认后向 `POST /backups/restore` 发送 `{preview_id, mode:"replace", confirmed:true}`。预检后的数据变化会使替换返回 409。成功替换会同时保存可下载的回滚副本。导出、预检和恢复要求 `Idempotency-Key`，core 模式仍可重放已成功的请求。复用现有登录签名密钥轮换，恢复范围排除设备凭证、支付、套餐权益和运行时任务。阅读永久删除记录会阻止旧归档恢复已删除原文。

## OrangeWrite 云同步（开发中）

需先执行迁移 180、181、182。同步开关不影响账号注销。API 和 worker 均需升级，worker 每轮最多处理 10 个到期账号，单个账号清理失败会回滚并在 5 分钟后重试。应用配置 `ai_novel.cloud_sync` 默认关闭。本地测试配置为
`{"enabled":true,"maxBooks":{"free":1,"plus":10,"pro":50,"max":200}}`。
仅在完成协议、冲突恢复和双端验收后开放。用户和区域取自已认证会话。
POST `/api/v1/ai_novel/sync/{status,mode,consent,list,operations,changes}`，
契约见 `api-contracts/openapi/ainovel/cloud-sync.yaml`。status 可选传 bookIds（最多 256 本）。已同意同步且未暂停时返回 bookVersions，按当前账号列出所请求作品的最新序号（十进制字符串，含删除事件），没有记录的作品省略。仅供判断是否需要更新，不能据此推进本地游标。
先读 status，写入携带 modeVersion
和唯一 opId，同一操作重试保持原参数。未同意或本地模式下禁止读写作品。
changes 用 after、until 固定快照，落盘后用 next 翻页。计数仅含当前代有效作品。
canUpgrade 仅在商品目录存在更高会员档位，且新上限高于现有上限并能容纳当前云端作品时为 true。仅设置 Max 名额不会开放 Max 购买入口。
写作对话 dialogue 和 completeTurn 的 generation 须为 0 到 2147483647 的整数，格式错误返回 400 REQ_INVALID_BODY。

对话有独立进度。operations 的 dialogue 以 topic、generation、turn 标识完整分支。write:<book> 需要有效作品，kickoff:<session> 用代次 0。开书结束发送 {id, retired:true}，旧分支不能复活。list 传 channel=dialogues 和 after，逐条返回最新分支，空数组表示结束。operations 的 completeTurn 按 topic、generation、terminal（末条助手消息 ID）登记服务端首次完成时间，上传顺序不改变已登记的时间。未登记的离线历史首次上传时登记。无法证明完成时间的独立分支只保存副本，不覆盖当前对话；延续当前历史和明确清除上下文除外。结束标记需提供 baseVersion，旧版本不能结束已更新的讨论。服务端校验清除上下文标记。客户端不执行历史工具调用。
管理员使用 GET/PUT /api/v1/admin/apps/ai_novel/cloud-sync 读取或保存 enabled 与 maxBooks（free、plus、pro、max 非负整数）。配置有修订记录。

### AINovel 创作统计明细

登录后提交 `POST /api/v1/ai_novel/statistics/snapshot`。可附带按字数降序的前四本作品 `books: [{bookId, words}]`，不传标题和正文。可同时提交上海日期 `hourlyDate` 和从零点开始的 24 个整数 `hourlyWords`，合计必须与该日新增字数一致。旧版快照会清空这些扩展字段。

`GET /api/v1/ai_novel/statistics` 返回对应的 `books`，以及截至上海当日的 365 个 `writingTrend.history` 日记录。保留原有 30 天 `writingTrend.days`，仅在 history 缺失时使用。每日 `chatTokens` 和 `embeddingTokens` 来自服务端，来源不完整时两项都省略。仅当当日字数与 Token 的小时明细均完整时返回 24 项 `writingTrend.hours: [{hour, words, tokens}]`。旧服务仅有 30 天，缺失明细表示未知。

### OrangeWrite story ideas

GET `/api/v1/ai_novel/public/story-ideas?locale=zh-CN` returns `data.locale` and `data.ideas` with localized `genre` and `prompt`. Use a supported canonical UI locale. Missing or unknown locales return 400. An empty genre means unclassified. Only the prompt is submitted. For public/config, X-App-Version 2.0.0 and later (including numeric +build) omit both legacy prompt arrays. Older, missing and malformed versions retain plain strings.
