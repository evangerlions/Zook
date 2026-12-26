> 2026-11-08 LightTick当前版本隔离：新增版本化settings.runtimeScope（默认core），公开runtime_scope与503错误语义、直接API／队列入队／恢复调度／执行和迟到结果共用裁决。保留核心手动闭环、授权历史、回执、取消与监控停止；没有新DDL或独立服务。范围限定实现不代表全部516旧行为等价、三端／其他App混合P95或正式发布完成，详见README_API及plan当前版本任务。

# 当前后端实现概览

OrangeWrite 2.0 起，写作助手通过现有 `update_book_settings` 工具设置本机换行标记可见性（`showParagraphMarks`），每次只修改一项。1.9 客户端仍仅接收首行缩进选项。

OrangeWrite 反馈支持 [独立反馈运维权限和只读事件同步](ops-api-spec.md)。用户在结单后再次留言时自动回到处理中。

## 请求并发与事务

HTTP 请求默认不加全局锁。全局锁只用于启动配置和数据库初始化。新增接口应在业务写入处选择账户行锁、按资源加锁或数据库约束。跨多条记录的操作需要短事务，嵌套写入复用当前数据库连接。涉及多个账户时，按固定顺序锁定。

模型调用、商店验单和验证码发送放在事务外。返回后重新核对账户状态和订单归属，再提交权益和流水。积分写入按账户和计费环境隔离。后台模型冒烟测试通过原子操作占用测试名额，等待模型响应时释放数据库连接。

## OrangeWrite 消息中心

公开配置可发布多条非私密公告。客户端只为登录用户展示消息中心。个人反馈继续使用鉴权后的反馈列表、对话和已读确认接口，未读会话和公告分开处理。

## OrangeWrite 华为账号登录

1.8.0 发布修复在既有第三方授权、登录和账号绑定协议中增加 `huawei`。
仅 `ohos` 可创建/完成华为登录与绑定授权；服务端兑换一次性授权码，使用华为
JWKS 本地验证 ID token 的 PS256/RS256 签名、issuer、audience、nonce 和时效。
身份落库复用 app-scoped 唯一写入路径。所有新 SDK 使用 `X-Identity-Schema-Version: 2`，
个人信息读取不按平台过滤已绑定身份；旧 SDK 未声明新 schema 时只在统一响应投影中
隐藏华为绑定，避免旧严格枚举解码失败，真实绑定与 UID 不变。CORS 允许该通用请求头。
迁移 `153_huawei_auth_identity.sql` 扩展既有约束；凭证通过 Server → Passwords
的 `ainovel.auth.huawei.client-secret` 管理。代码/测试完成不代表部署已生效。
接入协议见 [README_API](../README_API.md#orangewrite-华为账号登录与绑定)。

## LightTick 默认课程仓库

管理端可选择 Gitee 或 GitHub 私有仓库作为默认课程存档目标。新发布的课程大纲、课节版本与待存档任务原子提交。现有 worker 对目标仓库进行异步写入并重试，LightTick 保留业务读取。仓库文件是加密副本，迁移 161 将待处理任务和密钥记录纳入账号清理。参见 [管理端配置](admin-api-spec.md#lighttick-默认内容仓库)。

## LightTick 文章阅读辅助

文章库的中英文内容可复用阅读导读队列生成中文总结与分析。英文段落翻译通过已收录文章的正文版本和字符区间定位来源，沿用阅读导读模型路由及个人模型设置。找文章支持网站域名范围，合并可用的搜索上游、默认出版方更新和主题精选，实时报告检索及 AI 筛选阶段。热门推荐由出版方近期文章和人工选入的常读文章组成。接口见 [阅读域](../README_API.md)。

## LightTick 浏览器个人模型

Zook 提供静态场景合同、冻结的单次生成包、结果回传、取消和回执查询。PostgreSQL 119 迁移保存尝试状态并纳入账号清理。通用计划、对话规划及学习作业共用平台生成的消息构建、校验和草案落库。浏览器仅执行到个人模型的调用，现有平台与服务端个人模型沿用原队列。详见 [接口文档](../README_API.md#lighttick-浏览器个人模型生成)。

普通新课程大纲可通过现有 LightTick 搜索上游检索公开课和教学大纲。平台模型、服务端个人模型和浏览器个人模型共用同一生成与引用校验，按学习者确认的目标、基础和时间安排取舍课程内容。结果记录采用的搜索来源，搜索不可用时仍可按学习需求起草。详见 [学习任务接口](../README_API.md#lighttick-学习任务与资料-worker)。

## LightTick 家教首课（本地候选）

经审阅的结构化思维首课使用既有课程准备、发布和 LearningWork 队列。即时课内帮助和显式作答反馈绑定本人授权、正文版本和已保存答案修订，使用单独的私有回合。课程日期和学完状态沿各自原写入确认。迁移 121 为发布物添加可空教学主题并索引私有回合。接口见 [README_API](../README_API.md#lighttick-tutor-first-lesson)。

## LightTick 课程到今日

周月行动视图以账号时区读取本人已确认计划的指定日期任务。活动任务和完成记录按当前计划日期排列，任务移出原计划窗口后仍可在新日期找到。读取无需生成或改动计划。详见 [行动日程接口](../README_API.md#lighttick-planning-agenda)。

目标阶段路线以现有目标的版本和执行历史为权威。阶段目标、日期、完成依据及已关联计划独立呈现，阶段成果由本人确认。更新与重开使用所有者锁和幂等回执，通过既有 Postgres 目标字段及审计事件保留历史。详见 [阶段路线接口](../README_API.md#lighttick-goal-roadmap)。

年度 AI 草案复用 LightTick 运行记录、队列和可配置场景。模型读取本人选中的有效目标、有限阶段信息及共享周预算上限。运行结果提供阶段和月度建议，调整须经年度路线的显式批量确认，近期行动仍由原排期流程处理。详见 [年度规划接口](../README_API.md#lighttick-annual-planning)。

目标级对话规划另支持最长 12 个日历月的滚动范围。规划会话分别保存整段范围和近期执行条件，确认草案时原子写入阶段路线与首七天行动。账户业务日、目标截止日、已有阶段及任务容量仍在服务端校验。详见 [对话规划接口](../README_API.md#对话规划会话p2默认关闭)。

同一会话支持周期打卡。模型生成每个选定星期的动作模板，确认首周后 worker 按账号业务日滚动建立周任务。已批准的规则、接续日期与待调整周保存在会话记录，写入与进度推进在同一账户事务中。暂停和冲突处理使用原有版本及请求回执。迁移 157 添加 worker 的到期索引。

同一目标可以并行维护多个科目。各科目保存成果标准、优先级、每周分钟限制和本人记录的成果。Zook 依据已确认计划的科目归属汇总执行投入，确认或改期时在账号事务内同时校验适用的账号和科目限制。归档保留计划与成果历史。详见 [科目接口](../README_API.md#lighttick-goal-subjects)。

正式课程可通过学习排期预览绑定本人目标，确认后复用计划和日期任务。Today 附带已固定的课程来源，显式联合完成在账号事务内同时更新任务与指定正文版本。单主目标、课次去重、预算、先修、授权和写入开关由 Zook 校验。接口见 [README_API](../README_API.md#lighttick-课程日期安排)。

学习排期可选一次次日接续与账户本地时间提醒。PostgreSQL 保留每任务的顺延处理状态，Worker 使用现有同任务改期、授权与推送服务。Today 区分自动顺延和需调整的遗留任务。平台推送开关和设备授权单独控制消息。

## LightTick 原生学习、知识与回看（2026-11-04，本地候选）

U1–U4 本地工程切片已验收。正式课程路线/阶段/不可变版本、私人学习历史、位置/明确学完及兼容进度由 Zook 原生承接；AI、文本文件、资料采集复用既有 worker，有预算、取消、租约/fence、恢复和显式采纳。旧镜像身份必须冻结/导入/对账/激活后切换，不恢复 Python 或独立 Grow 服务。

知识/认知有 CAS、原请求回执、历史与精确来源；统一回看只聚合本人已保存/确认事实，分别统计学完、行动/任务完成、执行和自述反馈，不由数量推断能力。Grow 提供完整表单与授权导出，双端提供可信 Web 接续入口。平台/产品/全 App 删除共用领域表清单，文件物理删除由既有 worker 处理持久 outbox，拒绝迟到上传确认；不保证立即擦除离线设备或改变备份保留策略。

085–091 已在专用 localhost PG 与合成账号验证，Chrome 八组及双端适用专项通过。导出/投影有明确容量上限，超限拒绝；分块迁移、旧专题逐行为等价、金融/混合负载及真实模型/真机/长期/真实迁移/发布仍独立待执行。见 [U4 证据](verification/grow-react-u1-20261103/u4-review-cleanup.md)。学习/知识新实体均不进入旧 task-only sync。

投资 U5 正在实施：已固定旧纯记账算法 11 组黄金向量，Node 独立 60 位十进制上下文与边界测试；新标的/期初账户采用 owner CAS、精确 NUMERIC 和不可变期初关系。已接成交/现金命令、领域终态回执、现有 worker 事务外核算与 CAS/fence 提交，正式流水精确 NUMERIC，React 明确核对/未决恢复/取消与未估值快照。行情、研究和回测仍未交付，U5 整项未勾选。内部已补四种 Node 日线 adapter、指标与内置回测依赖（47 项专项、全量 unit 2420 通过/1 跳过）；日线部分现已接公共 API、精确不可变快照、平台配置/单值秘密和既有 worker，Grow 可在无资产账户下导入/读取与核对历史资料；完整研究/规则/筛选/预测/监控、复权与正式回测页面仍未交付，不计整个 U5 完成。

## Grow React Web 首批实现（2026-11-03，本地候选）

Grow沿用LightTick appId/公共认证与`/api/v1/lighttick/...`，现有Web进程可默认关闭地承载固定SHA/digest静态包，无独立Grow服务。React源码保留Grow仓库，已接记录、手动基础计划、今日任务、AI 规划会话、共享行动完整字段/层级/复盘和目标审阅续排；正式学习、知识与回看另见上节；复杂投资/研究专题仍按 U5 推进，旧Python部署不恢复。

本轮修复task sync状态/变更/回执的事务边界，并保持冲突/拒绝原结果重放；不把task-only push扩大为全实体同步。共享Web代理使用可重放请求体，保留POST认证401及二进制语义。通用 LightTick REST 回执补齐资源类型/ID 匹配，跨目标/任务复用同 key 不再误回另一资源的成功回执。字段合同和原生版本不改变。

实际测试与未完成范围见[首批报告](verification/grow-react-u1-20261103/README.md)及[同步覆盖表](verification/grow-react-u1-20261103/sync-coverage.md)。未发布、未迁移真实数据；历史账号的真实权威切换及全专题等价尚未验收。

## BodyLog 小组邀请码闭环（2026-11-01）

定向邀请返回账号绑定的六位短码与七天有效期；预览不披露成员/打卡，兑换校验预览身份并保持重复请求幂等。PostgreSQL 在同一事务中串行化用户配额和小组最后名额，内存实现对应同样规则。复用既有邀请记录，无新 migration；实现不代表已经部署。接口见 `README_API.md`，并发门禁可用 `test/support/run_bodylog_group_postgres.py` 在全新临时 cluster 复跑。

## AINovel Alipay backend MVP

CN Android store/direct Android, Web and Windows use persisted one-off Alipay orders with the six existing product keys. Official SDK signed queries and RSA2 form notifications converge to shared membership/financial/admin records under one atomic settlement. Highest active tier wins; duplicate settlement does not extend twice; account soft deletion preserves financial evidence without granting. Public payment identities and callback rules are code-owned; deployment identity alone permits production online and both payment environments on local/dev. Separate merchant Secrets/gateways route into one business implementation; there is no payment selector, sandbox enable flag or key-path env variable. Both payment environments share Alipay prices from the existing versioned Admin delivery config within each deployment; catalog and new orders read current prices, while existing orders retain frozen amounts and can settle after new sales stop. No enablement/price-approval flag or env/code price fallback exists. Verified full-refund notifications preserve the original payment, record the refund, and recompute membership before acknowledgement. Production callback delivery depends on the merchant's Alipay checkout product. Public contracts and integration semantics are in `README_API.md`; admin reads remain under `/api/v1/admin/billing`.

## FrogSleep 搭子 PostgreSQL 并发门禁

搭子领域 slot、relationship 与原子接受的真实并发验证使用独立命令：
`FROGSLEEP_TEST_DATABASE_URL=postgresql://... npm run test:postgres:buddy`。该 URL 必须指向可丢弃的
PostgreSQL 数据库；测试会执行仓库真实 migrations，并使用两个独立连接池。普通 `npm test` 不读取此变量，
也不会连接数据库。

## 1. 文档目的

本文档用于说明当前仓库中已经完成的后端工作，方便后续继续开发、接手维护和对照设计文档推进。

当前实现是一个基于 TypeScript 的 MVP 骨架，重点是把核心业务规则先落地并通过单元测试验证。
FrogSleep 搭子闭环已覆盖统一邀请、授权、通知、成长主页、共同目标、里程碑与隐私周报；P3 通过 `012_frogsleep_buddy_governance.sql`、`buddy-governance.ts`、运营 runbook 和专项安全审查补齐数据保留、漏斗、护栏熔断与事故响应。
需要注意的是，当前仓库仍然使用轻量运行时骨架，HTTP、数据库和队列还没有切到正式框架；不过后台状态持久化已经统一收敛到 Redis-backed `KVManager`。

### API 合同所有权与运行时边界

公共 OpenAPI 的唯一来源是 `api-contracts/openapi/**`。该目录只参与维护期生成和 lint，不属于根 npm workspace，也不会复制进生产 Docker 镜像。运行时代码只依赖提交后的 `src/generated/openapi/public-contracts.generated.ts`，不得直接读取 `api-contracts/`。旧 API 仓库、submodule 和同步脚本已停用，完整流程见 `docs/api-contracts.md`。

LightTick 已在独立 feature worktree 中实现统一后端：唯一产品 key 为 `lighttick`，
外部接口合同位于 `api-contracts/openapi/lighttick/api.yaml`，Zook 运行时类型由
`npm run generate:public-contracts` 固化到 `src/generated/openapi/`。产品域已包含目标、
计划、Today、任务命令、复盘、提案、同步、设备、通知、AI run，以及 additive 的
action-first 渐进启动闭环。渐进启动提供确定性 starter fallback、首次行动事实反馈、
三日预览、周承诺门槛、同 lineage 任务变体和暂停/恢复模式；原 plan-first onboarding
继续兼容。受限游客身份可通过设备绑定证明事务升级到正式 LightTick membership，迁移保持
资源 ID、版本、执行事件、幂等结果和同步序列，并以独立升级操作记录支持丢失响应重放。
刷新令牌使用原子消费标记保证并发轮换只有一个成功；登出保留产品数据，LightTick 删除则要求
5 分钟有效的一次性密码重新认证证明，并只清理 LightTick membership、数据和会话。
LightTick 独立公开配置在产品关闭时仍可读取，并以固定白名单响应环境、双端最低版本、
游客有效期、功能开关与 HTTPS 法律/支持入口；管理配置中的密钥和内部字段不会透传。
LightTick 通知已复用公共 APNs/FCM 适配器，但使用产品自有安全载荷、APNs topic 和可选独立
Firebase 项目；调度按业务日期幂等，遵守 profile timezone、安静时段、分类偏好和暂停目标，
不可恢复 token 只失活匹配的 LightTick device，日志不记录 token 或 provider 凭据。
周承诺新增账户隔离的只读状态接口，返回已保存档位与实时有效行动资格；读取无副作用，缺资料的保存明确失败，避免未持久化的假成功。
Phase 2 已实现执行事实与审计、Coach chat 消息存储、DNA 用户反馈、事实驱动提案、复盘决策和 Today 节奏建议。复盘采纳使用数据库事务及版本 CAS，失败整体回滚；有效完成会中断连续跳过。DNA 通过 additive evidence JSONB 迁移保留数值偏差，零偏差或无证据不输出方向建议。目标支持按日、周、月配置复盘频率；goal context、milestone、outcome evidence 和 task family 为后续规划提供 owner-scoped 持久化基础。公开协议统一维护于 README_API.md 与 LightTick OpenAPI，生成快照供运行时使用；这些能力只对正式账号开放。
能力仍受 `LIGHTTICK_ENABLED` 控制，完成 main 同步、真实 PostgreSQL 升级
测试和 dev rollout 前不得视为线上开放。旧 Go 后端和 Flutter 客户端仅用于行为核对，
不再拥有生产数据、合同或运行时。

## 2. 当前已完成的主要功能

### 2.0 BodyLog app-scoped 产品能力

BodyLog 复用共享邮箱验证码认证，并提供固定产品作用域 `bodylog` 的公开 API：

1. `GET /api/v1/bodylog/profile` 获取或初始化昵称、预设头像和完成状态。
2. `PUT /api/v1/bodylog/profile` 校验 2–20 字符昵称、头像白名单，并复用 Common 内容安全能力。
3. PostgreSQL 通过 `021_bodylog_profiles.sql` 保存资料；内存数据库提供一致的测试实现。
4. 删除 BodyLog app 账号会清理 BodyLog 服务端资料，保留共享 Zook 用户与其他 app 数据。
5. 好友申请、拉黑和举报由 `022_bodylog_social.sql` 持久化，拉黑会隔离共享社交状态。
6. 排行榜只接收冻结的目标快照和完成聚合，服务端负责计分与公开资格判定。
7. 邀请归因包含同设备、自邀请和重复归因防护；挑战仅允许邀请未拉黑好友。

BodyLog 远程能力按 `accountSocial`、`friends`、`competition`、`challengeCreation`、`growth` 独立 fail-closed。登录后路由逐域检查配置，缺失或关闭时返回 `404 BODYLOG_FEATURE_DISABLED`；匿名公开配置不受这些业务开关影响。`api-contracts/openapi/bodylog/api.yaml` 以 `x-bodylog-feature-gates` 记录门控路径。当前功能分支中的路由开关修改和定向用例尚未合并/部署，不代表生产环境已经具备该回滚行为。

七日成长计划 v1 使用 `localGoal` mission：每天至少一个启用习惯达成其本地每日次数或时长目标即可完成当日任务。客户端只提交日期、时区、完成目标数/适用目标数、定义版本和稳定事件 ID；服务端按账号/本地日期唯一覆盖，并在单一事务中更新聚合、任务和计划。旧手动完成路由返回 `409 BODYLOG_GROWTH_LOCAL_EVIDENCE_REQUIRED`；奖励领取保持幂等，领取后阻止改变任务完成状态。迁移会结束旧定义的活动计划但保留其历史任务/奖励。新端点和迁移仍在功能分支，需审查、部署及客户端兼容性验证后才能由生产开关开放。
8. 完整外部契约位于 `api-contracts/openapi/bodylog/api.yaml`。

新增搭子、小组、7 天成长计划、通知偏好和推送设备接口。PostgreSQL store 通过请求事务上下文执行，搭子接受需要接收者确认，小组成员变更与组长转让原子保存。小组新增排行榜（`GET /groups/{groupId}/leaderboard`）、移除成员（`POST /groups/{groupId}/members/remove`，组长/管理员可移除，组长可按角色边界移除任意成员，管理员仅能移除普通成员，不能移除组长）与组长转让（`POST /groups/{groupId}/transfer`，仅现任 leader）。小组详情新增 `isOwner`/`isAdmin` 权限标记，`invitationToken` 仅组长/管理员可见。列表与详情、排行榜均使用批量查询（`listGroupMembersByGroupIds`、`listBodyLogProfilesByIds`）避免 N+1。新增本地日志 eventId 去重、保留 occurredAt 的搭子补报、排行榜冻结快照读取、最近成长计划读取及产品内云端权益查询。BodyLog 推送已接入自己的设备表与通知偏好，实际使用 APNs/FCM dispatcher，缺少产品配置时明确失败。Growth 入口默认关闭；任务完成与计划计数在同一 SQL 内提交。订阅查询和里程碑奖励使用已有订阅记录；本次不包含 IAP 验证接口。

搭子后台任务每天执行不活跃扫描：达到 7 个 UTC 日期时向双方排入连续打卡提醒，达到 14 天时解除关系；每日 job key 防止同一日期重复扫描。BodyLog 管理端打卡完成率按每日记录中的完成成员数 / 参与成员名额加权；贡献榜从 app-scoped BodyLog profile 读取昵称与头像。商店购买可通过 `POST /api/v1/bodylog/subscription/purchases` 验证 StoreKit 2 JWS 或 Google Play token，按 app-scoped 账号写入云端权益；凭证归属以数据库原子唯一约束防止跨账号重复认领。验签依赖运行环境提供 Apple Root CA 与 Google Play 服务账号。

BodyLog Admin API 扩展了用户查询与状态、举报和屏蔽管理、排行榜条目、挑战、成长计划、奖励、功能开关、运营指标及系统配置，并为 profile 搜索、举报和后台列表增加 PostgreSQL 索引。接口定义见 [admin-api-spec.md](admin-api-spec.md#314-bodylog-管理接口)。当前用户状态仅作为 BodyLog profile 字段保存，不会自动阻止用户请求；通知、计分和赛季配置也只持久化在 `zook_config`，尚未驱动运行时。用户数据清理仅删除文档列出的部分 BodyLog 关联数据；手动关闭赛季接口已移除，因为当前数据模型无法正确执行该操作。

BodyLog worker 以 UTC 日期结算已结束的前一天，周一生成上一周报表。任务领取标记与结算数据在同一 PostgreSQL 事务中提交，失败回滚后可重试；不依赖进程内时间戳或独立 KV 标记。真实数据库验证命令为 `BODYLOG_TEST_DATABASE_URL=postgresql://... node --experimental-transform-types --test test/integration/bodylog-postgres.test.ts`，使用独立临时 schema，覆盖迁移重放、多连接任务去重与回滚。发布前须在 dev 环境验证当前 main SHA；这些本地验证不表示已上线。

对应核心文件：

1. `src/modules/bodylog/bodylog-profile.service.ts`
2. `src/app/bodylog-v1-routes.ts`
3. `src/infrastructure/database/postgres/migrations/021_bodylog_profiles.sql`
4. `test/unit/bodylog-profile.api.test.ts`
5. `src/modules/bodylog/bodylog-social.service.ts`
6. `src/modules/bodylog/bodylog-leaderboard.service.ts`
7. `src/modules/bodylog/bodylog-invitation.service.ts`
8. `src/modules/bodylog/bodylog-challenge.service.ts`

### 2.1 API / Worker / Admin Web 三入口

当前项目已经具备三个入口：

1. `src/main.ts`
   用于启动 API 服务，对外提供 HTTP 接口。
2. `src/worker.ts`
   用于启动 Worker，负责异步任务处理和失败事件重投。
3. `apps/admin-web/server.ts`
   用于启动后台管理前端服务，对浏览器提供控制台页面，并把 `/api/*` 请求代理到 API 服务。

### 2.2 认证与鉴权

已实现以下认证与鉴权能力：

1. Bearer 单轨认证。
2. Access Token 签发与校验，新签发默认 60 分钟（3600 秒），已签发 Token 按原 `exp` 校验。
3. Refresh Token 轮换与撤销，60 天滚动有效期不变。
4. Web / App 两类客户端返回数据差异。
5. 登录失败次数限制与临时锁定。
6. `appId` 作用域校验。
7. `X-App-Id` 与 Token 中 `app_id` 的一致性校验。
8. 本地开发环境支持指定邮箱的 email-code 登录旁路，便于本机联调。

对应核心文件：

1. `src/modules/auth/auth.service.ts`
2. `src/modules/auth/token.service.ts`
3. `src/core/guards/auth.guard.ts`
4. `src/core/guards/app-access.guard.ts`
5. `src/core/context/app-context.resolver.ts`

### 2.3 App 成员关系与默认入组策略

已实现以下 app 级别规则：

1. `AUTO` 模式下首登自动加入 app。
2. `INVITE_ONLY` 模式下拒绝未受邀用户首登。
3. 自动为新成员绑定默认角色。
4. 校验 app 状态与 app 内成员状态。

对应核心文件：

1. `src/modules/app-registry/app-registry.service.ts`
2. `src/services/versioned-app-config.service.ts`

### 2.3.1 AINovel RevenueCat 会员同步（支付测试准备）

AINovel 的 App Store / Google Play 会员状态可通过 RevenueCat 与 Zook 同步：

1. `POST /api/v1/ai_novel/billing/sync` 从 Bearer Token 解析 Zook 用户 ID，服务端查询 RevenueCat subscriber；客户端不能传 user ID、receipt、product 或 entitlement。
2. 仅 `plus` / `pro` / `max` 对应的配置商品与同档 entitlement 可以更新 `ai_novel` 会员投影；`GET /api/v1/users/me` 返回该投影。重复同步按 provider transaction ID upsert。
3. RevenueCat webhook 使用部署配置的静态 `Authorization` 和 app ID 校验，再查询 RevenueCat subscriber 作为权益依据；事件按 `app_id + event.id` 去重。
4. RevenueCat 不可用时返回 pending 与现存状态，但有效期已过的会员不会继续被当作 active；grace period 使用其有效截止时间。注销清理、权益同步和商店通知在同一账号行上加锁。冷静期内照常记录支付事件，不恢复登录。注销完成后保留标记注销时间的交易证据，不再发放权益。
5. 当前实现覆盖 RevenueCat 同步、webhook、会员投影，以及 Server Admin 的跨应用只读会员列表、收入概览和订单详情。经过授权的 webhook 会把交易 ID、商品、状态、平台、Sandbox 标记和可用的实付金额 / 币种写入同一交易表；数据库另存 webhook 事件 allowlist 字段，并以 `(app_id, event.id)` 幂等。Admin 查询支持稳定 cursor、订单详情、当前会员投影、事件分页和读取审计；账号删除仅标记交易行并保留财务证据。收入金额缺失时保持 `null`，不能由商品标价反推。支付宝订单保留 checkout ID 和支付宝交易号；收到验签通过的全额退款通知时，财务记录和对应权益在同一事务内更新。订单记录和 Docker stdout 全流程日志是两个不同概念：后台订单页用于查询持久化事实，容器日志用于 deep-dive。接口合同见 `api-contracts/openapi/ainovel/billing.yaml`、`billing-provider.yaml` 与 `api-contracts/openapi/common/billing-admin.yaml`。

### 2.4 RBAC 权限模型

已实现 app 作用域下的权限判断：

1. 用户通过角色获得权限。
2. 权限基于 `roles -> role_permissions -> permissions` 关系计算。
3. 可对接口执行权限断言。

对应核心文件：

1. `src/modules/iam/rbac.service.ts`
2. `src/core/guards/rbac.guard.ts`

### 2.5 Analytics 事件与指标聚合

已实现以下统计能力：

1. 批量写入行为事件。
2. 支持 `page_view`、`page_leave`、`page_heartbeat`。
3. 按 app 维度统计 DAU。
4. 按 app 维度统计新用户数。
5. 按 `pageKey + platform` 聚合页面停留时长。
6. 按 `Asia/Shanghai` 自然日口径聚合。

对应核心文件：

1. `src/modules/analytics/analytics.service.ts`

### 2.5.1 OrangeWrite GA4 / Sentry 透明网关

OrangeWrite telemetry 使用独立的 raw-body 网关，不进入 JSON 业务路由，也不
复用 Zook Analytics 事件模型：

1. `POST /telemetry/ga4` 原样转发官方 GA4 Measurement Protocol JSON；
   Zook 只从环境变量注入 measurement ID 与 API secret。
2. `POST /telemetry/sentry/api/{projectId}/envelope/` 原样转发 Sentry
   Envelope；project、public key 与 HTTPS ingest origin 必须匹配服务端白名单。
3. 两条 lane 都限制 method、content type、body size、每 IP 速率与三秒上游
   timeout；不重试、不持久化 payload。
4. 网关日志只记录 request ID、lane、path、status、latency、byte count 与
   bounded failure code，不记录 body 或 provider credentials。
5. Sentry 成功响应的 event ID body、content type 与 rate-limit headers 会在
   64 KiB 上限内原样返回；`X-Forwarded-For` 只信任 loopback 或
   `ZOOK_TRUSTED_PROXY_IPS` 明确配置的反向代理。
6. `POST /api/v1/analytics/events/batch` 保持原实现，OrangeWrite 新 telemetry
   不调用该接口。

对应核心文件：

1. `src/modules/telemetry/telemetry-gateway.ts`
2. `src/modules/telemetry/telemetry-rate-limiter.ts`
3. `src/application-telemetry-runtime.ts`
4. `test/unit/telemetry-gateway.test.ts`

### 2.6 文件上传流程骨架

已实现以下文件流程：

1. 生成上传预签名信息。
2. 确认上传后写入文件记录。
3. 下载前按 `app_id + owner_user_id` 做访问校验。

对应核心文件：

1. `src/infrastructure/files/storage.service.ts`

### 2.7 通知与失败事件补偿

已实现以下异步机制：

1. 通知任务入队。
2. 入队失败写入 `failed_events`。
3. Worker 可扫描并重投到队列。
4. 队列支持重试和死信队列模拟。

对应核心文件：

1. `src/services/notification.service.ts`
2. `src/services/failed-event-retry.service.ts`
3. `src/infrastructure/queue/bullmq/in-memory-queue.ts`

### 2.8 审计、日志、异常与校验

当前横切能力也已经补齐：

1. 审计日志写入。
2. 请求日志输出。
3. 统一异常转换。
4. 基础请求参数校验。

对应核心文件：

1. `src/core/interceptors/audit.interceptor.ts`
2. `src/core/interceptors/request-logging.interceptor.ts`
3. `src/core/filters/http-exception.filter.ts`
4. `src/core/pipes/validation.pipe.ts`
5. `src/infrastructure/logging/pino-logger.module.ts`

### 2.9 Common 配置与 LLM 路由监控

当前已经补齐两类 Common 级能力：

1. `common.email_service_regions` 的强类型配置、版本记录与恢复
2. `common.llm_service` 的强类型配置、版本记录与恢复，以及可选的 OpenRouter `oa-hmac-v1` 透明代理路由；代理开关和 Key ID 存配置，HMAC secret 从 `common.passwords` 动态读取；内置禁用的 OpenRouter `openrouter/free` 测试模型不会改变 AINovel 默认路由
   - `common.llm_service.upstreamHeaders` 默认开启，黑名单按 Provider 实例 key；从与路由同一配置版本判定。Chat、Embedding、Admin 冒烟及熔断探测在统一 OpenAI-compatible HTTP 发送层追加 Codex 上游请求头（Originator 为 codex_exec，User-Agent 固定为 `codex_exec/0.178.0 (Mac OS 27.2.1; arm64) xterm-256color (codex_exec; 0.178.0)`，并固定携带 X-Codex-Exclude / X-Codex-Exclude-Stream-Fields）、请求 ID；AINovel 有真实 session/turn 时带 21 字段元数据（窗口和轮次头使用 X-Codex-Window-Id / X-Codex-Turn-Metadata），`context_window_id` 与 `window_id` 相同、初始窗口为 `thread_id:0`，强制工具补齐重试保留同一原始追踪上下文。Admin PUT 以 expectedRevision 原子拒绝过期写入，旧 RAW 或 PUT 中省略的请求头策略字段沿用当前值；启动自动导入 B.AI / 百炼 Token Plan / 方舟 Agent Plan 时不写入 header 策略，保留写锁内最新值。原始身份仅用于服务端假名化和既有内部观测；代理路由不变，未实现的 Codex 能力为 null 或不发送。
3. 阿里云百炼 Token Plan 作为独立 Chat Provider `bailian_token_plan` 接入其套餐专属 OpenAI-compatible Base URL，与 `bailian_coding` 完全分离；`common.passwords` 中存在 `bailian.token_plan_api_key` 时，启动配置迁移会幂等加入 Token Plan Provider 和其支持的文本模型，不改变现有默认模型或既有模型路由；当前不使用 Anthropic 端点或依赖 Responses API 的内置 Harness
4. B.AI 作为独立 Chat Provider `bai` 接入 `https://api.b.ai/v1`；`common.passwords` 中存在 `bai.api_key` 时，启动配置迁移会幂等加入 `bai-glm-5.3-flash`，通过 `{{zook.ps.bai.api_key}}` 动态解析密钥，不改变默认模型、AINovel 选模权重或 embedding 路由。GLM-5.3-Flash 默认使用 low reasoning effort，为用户可见输出保留预算；B.AI 可选择独立的 HMAC 透明代理配置，不读取本机 HTTP(S) proxy 环境变量。

[MiniMax Coding Plan](admin-api-spec.md#minimax-coding-plan)（`minimax_coding_plan`）支持对话、流式响应和工具调用。计费账号复用关联供应商的密钥，按地区查询 5 小时和 7 天额度，两个周期分别预警。启动时不新增路由或分配流量。

Step Coding Plan（`step_coding_plan`）复用 OpenAI 兼容的对话、流式解析、工具调用和用量统计。仅注册对话适配器，供应商和路由由 [Admin 显式配置](admin-api-spec.md#step-coding-plan)，不修改启动时的模型或权重。计费账号关联该供应商后，Worker 定时查询对应地区的套餐额度，Admin 支持手动刷新和剩余比例预警。

OpenDesign（`opendesign`）通过 OpenAI 兼容对话接口接入 Flash Eco，支持流式响应和工具调用。复用 `deepseek-v4-flash` 逻辑模型，路由由 [Admin 配置](admin-api-spec.md#opendesign) 显式启用。

OpenCode Go（`opencode_go`）使用 Zook 自身的 User-Agent 和OpenCode 网关共用的会话头策略，复用 OpenAI 兼容适配器，支持 Chat、SSE、工具调用、Embedding 和 Admin 路由测试。通过 [Admin 配置](admin-api-spec.md#opencode-go) 显式接入。根据 Go 的模型短 ID 选择思考档位，DeepSeek V4.1 Flash 默认 low，V4 Pro 默认 high，Qwen 3.7 Plus 默认预算为 512 tokens。未识别的模型沿用上游默认值。

聊天请求在选定实际路由后统一应用思考强度默认值，流式和普通请求共用 `src/services/llm-low-reasoning.ts`。按服务商和模型版本选保留思考的最低档。通常为 `low`。百炼及 OpenRouter 的 DeepSeek V4 Pro、Flash 分别使用上游版本 `0813`、`0731`，逻辑模型键不变。百炼及 B.AI GLM-5.2 用 `high`，B.AI Kimi K3 仅有 `max`。OpenRouter 通过 `reasoning.effort` 设置，Qwen3.7 Flash 用 `minimal`。百炼 Qwen3.6 Plus 和 Qwen3.7 Plus/Max 用 `thinking_budget=512`，不改变正文输出上限。方舟专属接入点按实际路由的逻辑模型识别。切换备用路由时重新判断。明确关闭思考、明确指定强度或思考预算时保留调用方设置。未确认支持的模型不追加参数。新增模型路由时核对上游支持的档位并更新兼容列表和测试。向量请求不受影响。

5. LLM 按 `auto / fixed` 两种策略路由；公共方法 `resolveLlmRoutingUnit(did, uid)` 直接接收两个可空字符串，各取清洗后的末尾 3 个 base36 字符，使用两者之和对 1,000 取模形成稳定 Provider 分桶；任一入参清洗后不足 3 位时，该项由方法内部 `Math.random()` 生成的 0–999 值替代
6. PostgreSQL 脱敏 LLM call observation；每 route 健康窗口按 observation 时间顺序派生最近 100 个健康影响样本，客户端取消和内容业务拒绝不污染健康分
7. canonical 路由 scorer 统一 Chat、Embedding 和 Admin runtime 的 `weight × healthScore`、全零回退与 fixed 选择；健康加权概率用于缺省身份请求，完整 DID+UID 请求按基础权重保持稳定 Provider 分桶
8. 默认 48h 的 Admin LLM 运营看板：调用/Token/可靠性、P50/P95、Provider Model 和 Provider 汇总、动态路由分、独立 Provider × Model cross aggregate 矩阵与筛选下钻；一次响应的历史 aggregates 来自同一 repeatable-read snapshot
9. LLM metrics 将路由 Model 与实际 Provider Model 分开：前者解释动态选择，后者用于 Token/延迟运营排行
10. 调用观察不保存 prompt、response、userId、Authorization 或 Provider 原始 payload，并由 worker 清理 35 天前数据
11. 可选的 route circuit breaker 只处理 Chat 流式首个有效 chunk 前失败：滚动 24 小时累计四次普通失败，或两次白名单余额错误（不限不同用户数）先进入确认状态。余额白名单为 BAI 的 `insufficient_user_quota`，以及 OpenRouter 的 402 + 明确 openrouter_credits 来源且无其他 reason。裸 402、Key 上限、临时并发预算、weight_exceeds_budget 和未知 reason 都走普通失败。普通确认最多两次；确认探测遇到一次白名单余额错误立即隔离当前 route。首个有效 chunk 清零未熔断计数，Redis 失败窗口保留 24 小时加 1 分钟。正式熔断沿用 worker 两次连续成功恢复及手动解除；管理台展示确认、熔断和下次探测信息。关闭开关清除全部既有状态。
12. LLM 运营与 AINovel 反馈的低频内部告警直接复用 CI/CD 的 `EMAIL_USERNAME`、`EMAIL_PASSWORD`、`EMAIL_TO_ADDRESS` SMTP 契约；worker 对超过 20 次调用且成功率低于 90% 的完整小时、以及正式 route 熔断分别发送去重邮件
13. AINovel 反馈持久化成功后通过同一 SMTP 告警路径发送反馈正文；同一用户按 Asia/Shanghai 自然日最多一封，投递失败不会影响用户反馈提交

对应核心文件：

1. `src/services/common-email-config.service.ts`
2. `src/services/common-llm-config.service.ts`
3. `src/services/llm-manager.ts`
4. `src/services/llm-routing-score.ts`
5. `src/services/llm-call-observation.ts`
6. `src/services/llm-health.service.ts`
7. `src/services/llm-metrics.service.ts`
8. `src/infrastructure/database/postgres/postgres-llm-observability.ts`
9. `apps/admin-web/app/components/llm-monitor/`
10. `docs/admin-web-design.md`
11. `src/services/llm-route-circuit-breaker.service.ts`
12. `src/services/llm-route-circuit-recovery.service.ts`

### 2.10 App 级 i18n 设置与本地化工具

当前已经补齐一版服务端多语言文本底座：

1. `i18n.settings` 的 app 级强类型配置、版本记录与恢复
2. 请求 locale 的统一解析与 normalize
3. 文本 locale fallback 统一工具
4. `*_i18n` 字段的批量本地化工具
5. Admin API 的 i18n 设置读写与回滚

对应核心文件：

1. `src/services/app-i18n-config.service.ts`
2. `src/services/request-locale.service.ts`
3. `src/services/i18n.service.ts`
4. `src/shared/i18n.ts`

### 2.11 客户端日志任务拉取与加密上传

当前已经补齐一版客户端日志上报底座：

1. 客户端日志上传任务拉取
2. `AES-256-GCM` 密文上传
3. `gzip + NDJSON` 解压与解析
4. 窗口、条数、大小限制校验
5. 日志上传记录与已接收日志行入库

对应核心文件：

1. `src/services/client-log-upload.service.ts`
2. `src/app.module.ts`

### 2.12 产品公开配置接口

当前已经提供一条通用产品公开配置接口：

1. `GET /api/v1/{productKey}/public/config`
2. 数据来源是后台维护的 `admin.delivery_config`
3. 返回值为当前 app 配置的 JSON 对象
4. 如果请求同时携带 `X-App-Id` 或 Bearer Token，则必须与 path 中的 `productKey` 对应 app 一致
5. 这里的 `productKey` 是 URL namespace；运行时数据与鉴权仍使用 `appId`
6. LightTick 使用独立的 `/api/v1/lighttick/public/config` 合同，不返回通用接口的原始
   `config` 对象；它在业务关闭时仍提供安全启动元数据，且只有运行时与后台开关同时开启时
   才会把公开能力标记为启用

### 2.12.1 产品升级目录

统一升级目录由公共配置键 `common.release_updates` 管理。后台可以在一个版本化
配置中登记多个产品、多个平台和多个分发渠道；同一产品的 Android 直下载包、Google
Play、App Store、OpenHarmony、Windows 直下载包等使用独立 target，因此各平台的最新
版本可以不同。每个 target 的 `delivery` 为 `download` 或 `store`，分别要求
`latest.downloadUrl` 或 `latest.storeUrl`。Web 直连更新通过刷新当前页面完成，可省略
`latest.downloadUrl`。`mandatory` 与 `minimumSupported` 供客户端
决定普通升级还是强制升级，`reminder.maxCount` 与 `reminder.intervalSeconds` 控制同一
已安装 build 的可选提醒次数和频率（`maxCount=0` 表示不限），`experiments` 用于配置可选实验包和灰度比例。产物可选提供 `messageI18n`，由客户端按当前语言显示更新消息；缺失时客户端不使用固定替代消息。

公开接口为 `GET /api/v1/{productKey}/public/update`，无需登录。响应只包含该
`productKey` 的启用 target 和启用中的实验包，不会把其他产品的产物目录下发给客户端。
AINovel 的既有 `GET /api/v1/ai_novel/public/config` 也会带上同一份
`config.releaseUpdate` 投影，方便客户端复用原有公开配置请求。
当前客户端升级弹框与下载 / 商店跳转仍由 AINovel 实现，Zook 只负责版本化存储、校验和
产品隔离投影。

### 2.13 AINovel 加密 AI 能力接口

当前 `ai_novel` 已经补齐一版正式 AI 能力接口：

1. `POST /api/v1/ai_novel/ai/chat-completions`
2. `POST /api/v1/ai_novel/ai/embeddings`
3. 两条接口都强制要求 Bearer 鉴权与 `app_id = ai_novel`
4. 请求与响应都支持 `AES-256-GCM` JSON envelope
5. 解密成功后的业务成功与业务错误都会加密返回
6. `scene_key` / `sceneKey` 只选择 AINovel 的 Prompt、工具和响应工作流；客户端不允许直传底层 `model`、`modelKey`、`providerModel` 或 routing tier 字段。所有文本场景共用服务端 `ai_novel.model_selection.chat.default` 选出的模型
7. 所有 Agent scene 都采用单轮 tool-calling HTTP/SSE 输出：Zook 注入唯一 system prompt，并按解密后 context 的 `suppliedTools` 过滤工具；AINovel 的 Pi Agent 负责工具执行、error tool result、interactive tool 暂停和下一轮回写。解密 inner body 的顶层 `agentProtocol = pi-v1` 启用按需上下文：Zook 不再把 raw context 拼入 system 或 user message，当前状态由客户端 Agent 的真实 read tool 返回；缺失该字段的旧客户端保持原有 context 组装。Zook 不修复 tool name 大小写，也不规范化或重写客户端工具 payload
8. assistant 历史消息可携带 `reasoningContent`，Zook 在百炼/OpenAI-compatible provider 请求中转成 `reasoning_content`，保证深度思考模型的多轮 context/cache 连贯；该字段只用于 provider context replay，不作为普通用户可见内容展示
9. AINovel 通过 AES-GCM 的 `agent-skills/query` / `agent-skills/fetch` 在每个 app 生命周期首次懒加载 Skill manifest 与仅有变更的 package，并固定本地 snapshot。只有 `agentProtocol = pi-v1` 的 interactive Write Agent，且 `suppliedTools` 声明 `read` 并提供非空批准 catalog 时才可使用虚拟 `read(path)`。Pi 客户端在每次 Agent run 开始时将 catalog 作为独立 bootstrap system-reminder 放入正常 transcript；Zook 仅用加密 context 过滤 schema，不向模型串行化 raw catalog。完整内容和 references 由 AINovel 的本地 allowlist snapshot 作为 normal tool result 返回，运行中不访问网络。旧客户端、其他 Agent scene 与 Generation Job scene 不提供 Skill
10. local/dev 环境额外提供 AINovel Trace Console：客户端向 `POST /api/v1/ai_novel/debug/traces` 发送结构化 capture，Zook 用鉴权用户记录 `uid`，将 `sessionId` 作为 `cid`，按 `kind + sessionId` 追加保存；`/debug/traces/data` 默认按最近活动返回 sessions，并支持 uid/cid 过滤；`/debug/traces/{sessionId}` 默认渲染 Sessions → Turns → request details，带 `Accept: application/json` 时返回同一会话的结构化数据，由 Admin `/conversation-records` 直接呈现三栏 Sessions → Turns → Detail；按用户消息聚合 Pi/tool loop，展示相邻 turn 上下文 diff、彩色消息、折叠请求和 raw JSON。online/production 返回 404；shared dev 的 GET 需要 Admin 认证
11. `POST /api/v1/ai_novel/ai-output-reports` 与 `POST /api/v1/ai_novel/ai-output-reactions` 提供独立的 AI 输出举报/点赞协议；举报正文加密落库，支持客户端幂等键、账号小时限流、Admin list/detail/status 与审计记录
12. AINovel 已完成的 Chat 会保存最后一条用户正文和最终 AI 正文，并同时关联认证 UID、请求 `X-DID`、请求 ID 与 scene；每位用户在第 121 个 Turn 写入时裁剪为最新 100 个 Turn。Admin 可在 `ai_novel` 工作区按 UID 或 DID 查看，每页最多 100 个 Turn（200 条消息），不保存 System Prompt、Reasoning、Tool 参数或 Provider 原始 payload

对应核心文件：

1. `src/modules/ai-novel/ai-novel-llm.service.ts`
2. `src/services/aes-gcm-payload-crypto.service.ts`
3. `src/app.module.ts`

### 2.14 AINovel 产品级模型选择

当前 `ai_novel` 使用单一默认模型权重路由：

1. `ai_novel.model_selection` 使用通用版本化 App 配置存储，结构为 `schemaVersion + chat.default[]`，不支持会员档位或场景级模型覆盖
2. `chat.default` 的每一项为 `modelKey + weight`，模型键不可重复，每项权重非负且最多两位小数，总和必须等于 100，0 表示关闭。Admin 的 AI Model 页面可在两个模型间转移百分点，预览并合并保存为一个版本
3. Auto 通过 `llm-routing-affinity` 按设备和账号稳定分桶，在模型健康及重试排除调整后按顺序累计权重选模。供应商分桶独立，手动选模不参与 Auto 分流
4. 整条配置不存在时使用代码默认 `qwen3.6-plus: 100`；配置损坏或引用失效模型时明确返回 `AI_UPSTREAM_CONFIG_INVALID`
5. Provider、上游 `providerModel`、密钥、Provider 路由权重和健康路由仍由 `common.llm_service` 负责
6. Embedding 使用代码中固定的 `text-embedding-v4` common model key，其 Provider 路由仍归 `common.llm_service`

### 2.14.1 AINovel 产品级模型点数费率

AINovel 点数费率独立存放在版本化 App 配置 `ai_novel.model_point_pricing`，由 Admin Web 的 AINovel AI Model 页面维护，不混入 `common.llm_service`。配置按逻辑模型键分别保存输入和输出每百万 tokens 点数；后台同时展示 OpenRouter 美元/M token 参考价、匹配情况和备注。

初始代码值按 OpenRouter 模型目录参考价乘以 `10,000 点/USD` 换算，仅是运营复核前的内部统计草案，不代表会员月额度或实际模型账单。当前包括 OrangeWrite 使用的 chat、embedding 和内容安全模型键；没有精确 OpenRouter 型号的 Doubao Seed / Text Embedding v4 标为近似参考。缺少费率表示未计价，0/0 才表示显式免费。

LLM/Embedding 运行时只对 `usageOwner.appId = ai_novel` 的实际请求解析这份费率，使用同一 provider usage / 本地估算 pipeline 产生点数观测；其它产品不套用 AINovel 费率。该能力只供后台观测与未来结算复用，当前没有会员余额扣减。

对应核心文件：

1. `src/modules/ai-novel/ai-novel-model-point-pricing-config.service.ts`
2. `src/modules/ai-novel/ai-novel-model-point-pricing-defaults.ts`
3. `src/services/llm-point-pricing.ts`
4. `src/app/admin-ai-novel-model-point-pricing-routes.ts`

对应核心文件：

1. `src/modules/ai-novel/ai-novel-model-selection-config.service.ts`
2. `src/modules/ai-novel/ai-novel-model-weight-selection.ts`
3. `src/services/common-llm-config.service.ts`
4. `src/modules/ai-novel/ai-novel-llm.service.ts`
5. `src/app.module.ts`

### 2.15 FrogSleep 多 App 兼容后端

2026-10-11本机2A增量：私人专注session按认证app/user及可选客户端ID原子幂等写入，内容修正保留实体ID；PostgreSQL 021迁移整理旧重复并安装部分唯一索引，Memory适配器遵循同一语义。具体见README_API私人专注段与本机验证记录；dev/online迁移和发布证据仍待补。


当前 `frogsleep` 已作为 Zook app-scoped 产品接入，固定 app id 为 `frogsleep`。Zook 是当前多 app 注册、登录、session、refresh、app membership 与 FrogSleep 兼容层的后端所有者；FlutterDemo/AINovel 风格客户端继续走 `/api/v1/auth/*` 平台契约，FrogSleep 业务接口统一走 `/api/v1/frogsleep/*` 产品作用域契约，OpenAPI 来源为 `api-contracts/openapi/frogsleep/api.yaml`。所有 product-scoped 路由统一要求 token app scope 匹配、access token active、app 存在且当前用户 app membership active，避免已删除/封禁 membership 继续访问 ai_novel 或 FrogSleep 业务接口。FrogSleep 已作为 dev / online 部署槽的线上联调产品开放：`DEPLOY_SLOT=dev` 或 `DEPLOY_SLOT=online` 时默认 seed `frogsleep` app 并分发 FrogSleep 路由；`FROGSLEEP_ENABLED=true` / `FROGSLEEP_ENABLED=false` 可显式覆盖该默认值；测试仍可通过选项 `frogsleepEnabled` 控制。

FrogSleep `/api/v1/frogsleep/*` 成功响应采用迁移期双兼容格式：保留 Zook 标准 `code + message + data + requestId` 响应包，同时把对象型 `data` 字段复制到响应根部，让 Sleep 客户端可以读取 Go 后端风格的 raw JSON 字段。对象型业务详情还会同时提供根对象和嵌套对象，例如根部 `session_id`、`relationship_id` 与 `summary` / `relationship` 容器并存；列表接口保持容器字段，例如 `sessions`、`moments`、`pending_invites`、`sleep_reports`。业务 payload 避免占用顶层 `data` 字段，以免覆盖 Zook envelope。`/v1/*` 不属于 FrogSleep 外部 API；客户端必须使用 `/api/v1/frogsleep/*`。通用 `/api/v1/auth/*` 仍保持 Zook 平台响应契约。当前 iOS 项目使用的额外兼容字段也已纳入后端能力，包括 shared session 的 `shared_session_id`、`initiator_user_id`、`date_anchor`、`initiator_state`、`partner_state`，summary/recap 的 iOS 可见字段，preferences 更新后的 `relationship` 容器，以及 focus invite/message/achievement 的 iOS 读取别名。

已实现能力：

1. 在 dev / online 槽或显式启用时，在 seed/bootstrap 中注册 `frogsleep` app、默认角色和 `admin.delivery_config.inviteLinks`；默认关闭时 admin app 列表不出现 FrogSleep。
2. `/api/v1/frogsleep/auth/*` 兼容邮箱验证码、无验证码注册发码、密码注册、密码登录、密码重置、密码修改、token refresh、logout，并支持 `identifier`、`email_code`、`verification_id` 等兼容字段别名；邮箱 bind/change 使用独立 `email-change` 验证码 purpose，由 `/api/v1/frogsleep/auth/email/change-code` 发码，email-login 验证码不能修改共享账号 email。
3. `/api/v1/frogsleep/me`、当前 FrogSleep app 账号删除 `DELETE /api/v1/frogsleep/me/account`、邮箱 bind/change、`/api/v1/frogsleep/devices` app-scoped 设备注册与删除；FrogSleep 不提供删除共享 Zook 用户或其他 app membership 的接口，`DELETE /api/v1/frogsleep/me/account` 不要求 `confirmation`，会将当前用户的 FrogSleep membership 标记为 deleted、撤销 FrogSleep app session，并清理 FrogSleep app-scoped runtime data，包括睡眠报告快照、进度快照和权益记录。`/api/v1/frogsleep/auth/password/change` 修改共享 Zook 账号密码，会影响同一账号在其他 app 的密码登录；FrogSleep 专注匹配 `display_name` 等 profile 字段保存在 FrogSleep app-scoped entity payload，不写入共享 user。
4. 睡眠搭子邀请、pending 查询、登录后 preview 恢复、code/token/id 接受、拒绝、取消、当前关系、暂停、恢复、解除、守护偏好、共同守护 session、事件、暂停今晚、最新 summary/recap；睡眠关系状态机显式限制 `revoked` 为终态，`shared-sessions` 按 `relationship_id + date_anchor` 幂等，事件只接受 `interrupted`、`returned`、`paused_tonight`、`morning_completed`，守护偏好只接受文档化字段。summary/recap 已从最小占位升级为基于共同守护 session 和事件派生的 `artifact_version`、`visible_state`、`had_recovery`、`combined_result_type`、`supporting_line`、`recommended_next_step` 等字段，但仍不声称提供睡眠阶段或医疗级评分。守护偏好响应带回 `relationship`，共同守护 session 响应带 iOS 可解的发起人、双方状态和日期锚点 alias。邀请接受会记录 `source_invite_id`、`accept_source`、`accepted_at`、`accepted_by_user_id`，用于邀请转化分析；无指定目标的公开/纸条邀请不能被任意登录用户 decline，只能由发起人 cancel。
5. 专注搭子 session 上报、历史查询、周统计、成就、匹配资料、受控匹配搜索、候选邀请、直接邀请、登录后 preview 恢复、code/token 接受、关系动作、消息、presence、对比、共同专注时刻；session 上报校验 ISO 时间和非负有限时长，sessions / achievements / messages / shared 列表返回兼容容器字段并附加 `pagination` 元数据。presence 现在由 focus session、消息和共同专注时刻推导 `focusing`、`recently_active`、`idle`、`stale`，comparison 支持 `week_start`，messages 支持 `receiver_user_id` / `since`，shared 支持 `room_id` / `from` / `to` 并校验非法时间窗。匹配搜索会过滤未授权公开匹配、条件不兼容、已有关系、已被当前用户 dismiss/report 的候选人，并返回 `recommendation_type`、`privacy_note_key`、`why_recommended`、`invite_prompt_key` 等受控推荐解释字段；当前用户有未过期 outgoing pending 邀请时返回 `pending_invites` 空态，关联邀请过期时会先刷新 invite/relationship 状态再恢复搜索；dismiss/report 排除数据批量读取。专注关系动作仅允许 `accept`、`decline`、`revoke`，`revoked` 为终态且不能继续用于消息、presence、共同专注时刻；专注邀请、消息和成就响应同时提供 iOS 当前客户端读取的 alias。
6. FrogSleep 云端产品数据：支持 app-scoped 原始终态睡眠、报告快照、进度快照和当前权益查询。受限云游客由独立设备密钥创建/恢复，凭升级证明和正式目标会话原子迁移私人数据；旧设备ID单字段入口仍返回 `409 FROGSLEEP_GUEST_UPGRADE_UNSUPPORTED`，不能按设备 ID 认领数据。用户确认后的本地游客报告及已结束专注记录也可通过登录账号的标准上传接口绑定。报告内容通过 `snapshot_data` 返回，原始记录放在 `data.sleep_session`，避免覆盖 Zook envelope；进度 namespace 采用 allowlist；权益无记录时返回 unknown/free。logout 只撤销 FrogSleep app 登录态；`DELETE /api/v1/frogsleep/me/account` 清理当前用户的 FrogSleep 产品数据，保留共享账号和其他 app 数据。
7. FrogSleep push payload 类型、通知入队、worker 设备分发、无设备成功收敛、provider 失败写入 failed event；APNs/FCM 对不可恢复无效 token 会仅清理当前 app/user/token 对应的 FrogSleep device，可重试 provider 错误继续走 failed event / retry 行为。
8. 睡眠搭子和专注搭子邀请 HTTP 中转端点，302 跳转到 deep link；中转会尽力记录 `first_opened_at`、`last_opened_at`、`open_count` 等打开统计，统计失败不影响 302。
9. PostgreSQL migration `006_frogsleep_app.sql` 新增 `zook_frogsleep_*` 表；内存数据库同步实现对应测试存储。
10. 搭子成长 P2 已增加共同目标持久化与 API 基础：支持四类中性模板、双边同意、IANA timezone 周窗口、版本/幂等动作、暂停/完成状态和可验证来源事件进度；`011_frogsleep_buddy_goals_reports.sql` 同时预备了里程碑与按查看者过滤的周报表及去重索引。
11. P2 worker 已接入首次有意义互动、首次共同行动和每周两次成长行为里程碑，以及按设备时区/查看者生成的周报。里程碑、周报和对应 notification outbox 在同一事务中写入；重复 worker tick 不重复物化，晚到验证事件只在内容变化时增加周报版本，撤权后读时再次删除对方统计。

对应核心文件：

1. `src/app/frogsleep-v1-routes.ts`
2. `src/modules/frogsleep/frogsleep-app.ts`
3. `src/modules/frogsleep/sleep-buddy/sleep-buddy.service.ts`
4. `src/modules/frogsleep/focus-buddy/focus-buddy.service.ts`
5. `src/modules/frogsleep/sleep-buddy/sleep-buddy-invites.ts`
6. `src/modules/frogsleep/focus-buddy/focus-buddy-invites.ts`
7. `src/modules/frogsleep/frogsleep-validation.ts`
8. `src/modules/frogsleep/frogsleep-notifications.ts`
9. `src/services/apns-push-dispatcher.ts`
10. `src/infrastructure/database/postgres/postgres-frogsleep.ts`
11. `src/infrastructure/database/postgres/migrations/006_frogsleep_app.sql`
12. `docs/public-frogsleep-invites.md`

## 3. 当前可用接口

当前已经接入到应用入口中的接口包括：

1. `GET /api/health`
2. `POST /api/v1/auth/login`
3. `POST /api/v1/auth/refresh`
4. `POST /api/v1/auth/logout`
5. `POST /api/v1/auth/login/sms-code`
6. `POST /api/v1/auth/login/sms`
7. `POST /api/v1/auth/login/one-click`
8. `POST /api/v1/auth/register/sms-code`
9. `POST /api/v1/auth/register/sms`
10. `POST /api/v1/auth/password/sms-code`
11. `POST /api/v1/auth/password/reset-by-sms`
12. `GET /api/v1/users/me`
13. `POST /api/v1/users/me/delete`
14. `POST /api/v1/analytics/events/batch`
15. `GET /api/v1/admin/metrics/overview`
16. `GET /api/v1/admin/metrics/pages`
17. `POST /api/v1/files/presign`
18. `POST /api/v1/files/confirm`
19. `POST /api/v1/notifications/send`
20. `GET /api/v1/admin/apps/common/auth-rate-limits`
21. `PUT /api/v1/admin/apps/common/auth-rate-limits`
22. `GET /api/v1/admin/apps/common/email-service`
23. `PUT /api/v1/admin/apps/common/email-service`
24. `GET /api/v1/admin/apps/common/llm-service`
25. `PUT /api/v1/admin/apps/common/llm-service`
26. `GET /api/v1/admin/apps/common/llm-service/metrics`

27. `GET /api/v1/admin/apps/common/llm-service/metrics/models/{modelKey}`
28. `GET /api/v1/admin/apps/{appId}/i18n-settings`
29. `PUT /api/v1/admin/apps/{appId}/i18n-settings`
30. `GET /api/v1/admin/apps/{appId}/remote-log-pull`
31. `PUT /api/v1/admin/apps/{appId}/remote-log-pull`
32. `GET /api/v1/admin/apps/{appId}/remote-log-pull/tasks`
33. `POST /api/v1/admin/apps/{appId}/remote-log-pull/tasks`
34. `POST /api/v1/admin/apps/{appId}/remote-log-pull/tasks/{taskId}/cancel`
35. `GET /api/v1/admin/apps/{appId}/remote-log-pull/tasks/{taskId}`
36. `GET /api/v1/admin/apps/{appId}/remote-log-pull/tasks/{taskId}/file`
37. `GET /api/v1/admin/apps/{appId}/ai-routing`
38. `PUT /api/v1/admin/apps/{appId}/ai-routing`
39. `GET /api/v1/admin/apps/{appId}/ai-routing/revisions/{revision}`
40. `POST /api/v1/admin/apps/{appId}/ai-routing/revisions/{revision}/restore`
41. `POST /api/v1/admin/sensitive-operations/request-code`
42. `POST /api/v1/admin/sensitive-operations/verify`
43. `POST /api/v1/admin/apps/{appId}/log-secret/reveal`
44. `GET /api/v1/logs/policy`
45. `GET /api/v1/logs/pull-task`
46. `POST /api/v1/logs/tasks/{taskId}/ack`
47. `POST /api/v1/logs/tasks/{taskId}/fail`
48. `POST /api/v1/logs/upload`
49. `GET /api/v1/{productKey}/public/config`
50. `POST /api/v1/ai_novel/ai/chat-completions`
51. `POST /api/v1/ai_novel/ai/embeddings`
52. `POST/GET /api/v1/ai_novel/debug/traces` 与相关 data/session GET（local/dev only；shared dev GET 需 Admin 认证）
53. `POST /telemetry/ga4`
54. `POST /telemetry/sentry/api/{projectId}/envelope/`

橘子写作收到注销申请后立即撤销会话及旧扫码授权，状态变为 `PENDING_DELETION`。168 小时内，只有通过身份和地区检查并成功完成的主动登录才会取消注销。冷静期结束后，worker 分批永久清理云端作品、对话、回收站和用量明细，失败重试不延长恢复期限。新旧客户端沿用原请求和响应。

以下操作对橘子写作在冷静期结束后执行，其他产品沿用原有时机。`users/me/delete` 会将当前 app membership 标记为 `DELETED`，撤销该 app 下用户 session，清理 app 侧 analytics、files metadata、client logs、notification jobs、user roles，并保留全局 `zook_users` 与 audit logs。

FrogSleep 产品接口已经接入应用入口，代表性接口包括：

1. `POST /api/v1/frogsleep/auth/email/send-code`
2. `POST /api/v1/frogsleep/auth/email/change-code`
3. `POST /api/v1/frogsleep/auth/email/login`
4. `POST /api/v1/frogsleep/auth/password/register`
5. `POST /api/v1/frogsleep/auth/password/login`
6. `POST /api/v1/frogsleep/auth/password/reset/request`
7. `POST /api/v1/frogsleep/auth/password/reset/confirm`
8. `POST /api/v1/frogsleep/auth/password/change`
9. `POST /api/v1/frogsleep/auth/token/refresh`
10. `POST /api/v1/frogsleep/auth/logout`
11. `GET /api/v1/frogsleep/me`
12. `DELETE /api/v1/frogsleep/me/account`（删除当前 FrogSleep app 账号）
13. `POST /api/v1/frogsleep/devices`
14. `DELETE /api/v1/frogsleep/devices/{deviceId}`
15. `POST /api/v1/frogsleep/sleep-buddy/invites`
16. `GET /api/v1/frogsleep/sleep-buddy/invites/preview`
17. `GET /api/v1/frogsleep/sleep-buddy/invites/pending`
18. `POST /api/v1/frogsleep/sleep-buddy/invites/accept-code`
19. `POST /api/v1/frogsleep/sleep-buddy/invites/accept-token`
20. `POST /api/v1/frogsleep/sleep-buddy/invites/{inviteId}/accept`
21. `POST /api/v1/frogsleep/sleep-buddy/invites/{inviteId}/decline`
22. `POST /api/v1/frogsleep/sleep-buddy/invites/{inviteId}/cancel`
23. `GET /api/v1/frogsleep/sleep-buddy/relationships/current`
24. `POST /api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/pause`
25. `POST /api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/resume`
26. `POST /api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/revoke`
27. `PATCH /api/v1/frogsleep/sleep-buddy/relationships/{relationshipId}/preferences`
28. `GET /api/v1/frogsleep/sleep-buddy/guardianship/status`
29. `POST /api/v1/frogsleep/sleep-buddy/shared-sessions`
30. `GET /api/v1/frogsleep/sleep-buddy/shared-sessions/active`
31. `POST /api/v1/frogsleep/sleep-buddy/shared-sessions/{sessionId}/accept`
32. `POST /api/v1/frogsleep/sleep-buddy/shared-sessions/{sessionId}/events`
33. `POST /api/v1/frogsleep/sleep-buddy/shared-sessions/{sessionId}/pause-tonight`
34. `GET /api/v1/frogsleep/sleep-buddy/shared-summaries/latest`
35. `GET /api/v1/frogsleep/sleep-buddy/shared-recaps/latest`
36. `POST /api/v1/frogsleep/focus-buddy/sessions`
37. `GET /api/v1/frogsleep/focus-buddy/sessions`
38. `GET /api/v1/frogsleep/focus-buddy/stats/week`
39. `GET /api/v1/frogsleep/focus-buddy/achievements`
40. `POST /api/v1/frogsleep/focus-buddy/achievements/notify`
41. `POST /api/v1/frogsleep/focus-buddy/match-profile`
42. `GET /api/v1/frogsleep/focus-buddy/match-profile/me`
43. `DELETE /api/v1/frogsleep/focus-buddy/match-profile`
44. `POST /api/v1/frogsleep/focus-buddy/matches/search`
45. `POST /api/v1/frogsleep/focus-buddy/matches/{userId}/invite`
46. `POST /api/v1/frogsleep/focus-buddy/matches/{userId}/dismiss`
47. `POST /api/v1/frogsleep/focus-buddy/matches/{userId}/report`
48. `POST /api/v1/frogsleep/focus-buddy/invites`
49. `GET /api/v1/frogsleep/focus-buddy/invites/preview`
50. `POST /api/v1/frogsleep/focus-buddy/invites/accept-code`
51. `POST /api/v1/frogsleep/focus-buddy/invites/accept-token`
52. `GET /api/v1/frogsleep/focus-buddy/relationships/current`
53. `POST /api/v1/frogsleep/focus-buddy/relationships/{relationshipId}/accept`
54. `POST /api/v1/frogsleep/focus-buddy/relationships/{relationshipId}/decline`
55. `POST /api/v1/frogsleep/focus-buddy/relationships/{relationshipId}/revoke`
56. `POST /api/v1/frogsleep/focus-buddy/messages`
57. `GET /api/v1/frogsleep/focus-buddy/messages`
58. `GET /api/v1/frogsleep/focus-buddy/presence`
59. `GET /api/v1/frogsleep/focus-buddy/comparison`
60. `GET /api/v1/frogsleep/focus-buddy/shared`
61. `POST /api/v1/frogsleep/product-data/sleep-reports`
62. `GET /api/v1/frogsleep/product-data/sleep-reports`
63. `PUT/PATCH /api/v1/frogsleep/product-data/progress/{namespace}`
64. `GET /api/v1/frogsleep/product-data/progress/{namespace}`
65. `GET /api/v1/frogsleep/product-data/entitlements/current`
66. `GET /frogsleep/sleep-buddy-invite`
67. `GET /frogsleep/focus-invite`

搭子增长 P0 另提供统一邀请与定向授权资源：`GET /api/v1/frogsleep/buddy/invitations`、邀请预览及显式 accept/decline/cancel，以及 `GET /api/v1/frogsleep/buddy/relationships/{relationshipId}/grants` 和 `PATCH /api/v1/frogsleep/buddy/relationships/{relationshipId}/grants/{grantId}`。接受邀请时按睡眠/专注领域分别创建双方的方向性分享授权；后续只有授权人本人能按版本修改自己的授权。方向授权已接入 Focus presence/周趋势对比/共享时刻/结构化互动，以及 Sleep 每日总结/联合回顾/共同睡眠活动。Migration 009 为旧关系幂等回填双向授权，应用层也在首次访问时补全未迁移数据；暂停、撤销、拉黑或单项授权撤销会立即终止对应读取与互动。

搭子通知支持 `GET/PATCH /api/v1/frogsleep/buddy/notifications/preferences`。Worker 将分类禁用和五分钟内同目标同事件合并为整体抑制；安静时段、同类冷却和每日预算仅抑制 Push，仍保留站内 feed。每次抑制都在 outbox 或 delivery 中记录稳定原因码，重试投递不会重复生成站内通知。

搭子增长 P1 通过 `/api/v1/frogsleep/buddy/hub`、`activity`、`shares`、`interactions` 和 `joint-activities` 提供。Hub 按对方身份合并同一人的睡眠/专注领域，不同对方保持分离；状态、每日总结、活动和夜间共同活动均在读取时重新校验方向授权。结构化分享仅保留白名单数值并最长 30 天过期；受限互动不接受自由文本；分享、互动和共同活动创建/响应使用幂等 key 并与通知 outbox 在同一排他会话中写入。

搭子增长 P2 已挂出 `FROGSLEEP_BUDDY_GROUP_ENABLED` 灰度后的 2-5 人群组搭子接口：`/api/v1/frogsleep/buddy/groups` 支持创建/列表/详情/更新，子资源支持群组主页、邀请、邀请 accept/decline/cancel、成员移除、角色调整、leave/pause/resume/dissolve 和共享基线授权视图。PostgreSQL 通过 `019_frogsleep_buddy_group_lifecycle.sql` 增加 canonical group aggregate、成员版本、邀请版本和 abandoned forming group 过期函数；应用层以 group 表为 source of truth，成员和邀请操作使用版本比较更新。

worker 会消费搭子 notification outbox，幂等生成站内 feed，并把只含 opaque notification ID 与安全路由的 Push 放入现有通知队列。站内 feed 支持分页、未读数、单条/全部已读和鉴权目标解析；物化与 APNs 入队分别记录 delivery attempt。

这些接口统一在 `src/app.module.ts` 中完成装配和分发。
客户端日志回捞的后端实现说明已经单独整理到 [client-log-remote-pull-backend.md](client-log-remote-pull-backend.md)，这里仅保留目录级摘要。最新实现已经改成“日志文件直接落本地 `.ndjson`，admin 前端本地解析浏览”，不再把日志逐行写入数据库。

补充说明：

- 目前仓库里已经预置了腾讯云短信验证码发送能力和腾讯云图形验证码校验能力，分别位于：
  - `src/services/tencent-sms-verification.service.ts`
  - `src/services/tencent-captcha-verification.service.ts`
- 目前腾讯云短信验证码发送能力已经接入对外 auth 主链路，用于短信登录 / 注册 / 密码重置。
- 后台现已补充一块 `common` 工作区下的短信验证码观测能力，可按 appId 查看最近 7 天短信记录，并通过受控 reveal 查看验证码明文。
- 后台现已补充一块 `common` 工作区下的认证风控配置页，用来统一调整验证码 TTL、发码冷却、发码 / 提交窗口限流、账号自然日配额、IP 自然小时配额，以及单验证码错码上限。
- 这些短信验证码记录会由 worker 在每天凌晨 4 点后执行一次硬删除清理，避免过期敏感数据继续保留。
- 短信发码接口支持一个仅用于联调和自动化测试的 `test` 布尔字段；当为 `true` 时，服务端会继续生成并缓存验证码，但不会真正调用短信发送服务。
- 当前验证码在有效期内最多允许输错 10 次；超过上限后，验证码立即失效并要求重新发码。
- 腾讯云图形验证码校验能力仍保留在后端，但当前短信主业务默认不启用验证码风控。
- 运行时默认复用 common password 工作区里的：
  - `tencent.secret_id`
  - `tencent.secret_key`
    作为腾讯云主凭证，不再单独维护短信专用的另一套密钥命名。
- 个验一键登录服务通过 `common.getui_gy_service` 启用，每个 Zook AppID 独立映射一套直接保存的个验凭据：
  - `apps[appId].appId`
  - `apps[appId].appKey`
  - `apps[appId].appSecret`
  - `apps[appId].masterSecret`
- 后台读取配置时会对 `appKey`、`appSecret`、`masterSecret` 脱敏；需要输入二级密码后才能查看明文。

## 4. 当前目录结构

### 4.1 顶层目录

```text
.
├── apps/
├── docs/
├── src/
├── test/
├── buid_readme.md
├── package.json
└── package-lock.json
```

### 4.2 src 目录说明

```text
src/
├── main.ts
├── worker.ts
├── app.module.ts
├── core/
│   ├── context/
│   ├── filters/
│   ├── guards/
│   ├── interceptors/
│   └── pipes/
├── infrastructure/
│   ├── cache/
│   ├── database/
│   ├── files/
│   ├── kv/
│   ├── logging/
│   ├── queue/
│   └── runtime/
├── modules/
│   ├── analytics/
│   ├── app-registry/
│   ├── auth/
│   ├── frogsleep/
│   ├── iam/
│   └── user/
├── services/
└── shared/
```

### 4.3 目录职责

1. `src/main.ts`
   API 进程入口，启动 HTTP 服务。
2. `src/worker.ts`
   Worker 进程入口，处理后台任务。
3. `apps/admin-web/server.ts`
   Admin Web 进程入口，负责控制台页面静态分发和 API 代理。
4. `src/app.module.ts`
   项目运行时装配中心，负责把各模块和路由串起来。
5. `src/core/`
   放守卫、拦截器、过滤器、上下文解析和基础校验。
6. `src/modules/`
   放核心业务能力模块。
7. `src/services/`
   放跨模块服务，例如配置服务、通知服务、失败事件重投服务。
8. `src/infrastructure/`
   放基础设施适配层，例如内存数据库、缓存、Redis KV、队列、日志、文件服务和运行时依赖探测。
9. `src/shared/`
   放共享类型、错误定义和公共工具函数。

### 4.4 test 目录说明

```text
test/
└── unit/
    ├── admin-web.server.test.ts
    ├── analytics.service.test.ts
    ├── app-access.guard.test.ts
    ├── auth.service.test.ts
    └── rbac.service.test.ts
```

当前测试覆盖：

1. 认证链路核心规则。
2. app 作用域拦截规则。
3. RBAC 权限判断。
4. analytics 指标计算规则。

## 5. 当前运行方式

常用命令如下：

```bash
npm run dev
npm run admin
npm run worker
npm test
```

默认 API 端口当前为 `3100`，也可以通过环境变量 `PORT` 覆盖。
Admin Web 默认端口当前为 `3110`。

## 6. 当前实现边界

当前实现已经可以用于验证设计规则，但还存在以下边界：

1. 还没有真正接入 NestJS 和 Fastify。
2. 还没有接入真实数据库和 ORM。
3. 还没有接入真实 BullMQ，也还没有把主业务数据迁移到正式数据库。
4. 密码哈希当前采用开发期适配实现，生产环境应替换为文档要求的 `argon2id`。
5. 当前更适合作为“业务规则原型”和“后续正式工程化改造”的基础。

## 7. 后续建议

建议下一步按以下顺序继续推进：

1. 把内存数据库替换为 Prisma + Postgres。
2. 把内存缓存和队列替换为 Redis + BullMQ。
3. 用 NestJS + Fastify 重构 HTTP 入口。
4. 补 integration / e2e 测试。
5. 增加 `compose.yaml`、环境变量模板和部署脚本。

## 8. FrogSleep 统一搭子邀请能力（2026-07）

当前实现已具备 canonical `/api/v1/frogsleep/buddy/invitations` 创建、收发箱、ID/code/token/notification locator 预览、accept/decline/cancel、按领域结果、邮件投递状态和 HTTPS handoff。目标支持 user ID 与未注册邮箱；邮箱注册后通过 verified email 原子认领，不向调用方暴露账号是否存在。

PostgreSQL migration 017 增加 app-scoped code/token 唯一约束、recipient binding、邮件 delivery/attempt outbox，并非破坏性投影仍存活的 sleep/focus 旧邀请。邮件 worker 使用公共腾讯云 SES 配置，支持 provider correlation、指数退避、最多五次、永久配置错误直接死信及 callback 状态回写。Admin 只读诊断接口只返回掩码邮箱和投递元数据。

能力开关依赖 `FROGSLEEP_BUDDY_INBOX_ENABLED`、`FROGSLEEP_BUDDY_EXPLICIT_CONSENT_ENABLED` 和 `FROGSLEEP_BUDDY_EMAIL_ENABLED`；handoff base URL 使用 `FROGSLEEP_BUDDY_HANDOFF_BASE_URL` 或 app delivery config。生产可用仍以 migration、API/worker 同版本、SES sender/template/callback、真实邮箱与两账号验收全部通过为前提。

### LightTick 对话规划 P2（2026-09-13）
新增 PlanningSession 六个公共接口、摘要来源合并、异步澄清/草案调整、版本失效与原子确认；默认由 LIGHTTICK_CONVERSATIONAL_PLANNING_ENABLED 关闭。迁移 060 为独立增量表，支持 owner 删除。新草案复用现有计划/任务，旧客户端无需修改；原生入口和真实 provider 质量验收属于 P3。接入协议见 README_API.md；契约位于 api-contracts/openapi/lighttick/api.yaml。

已支持直接按新目标名称创建会话和按目标读取近期会话摘要。接续一个已确认周期时，使用账号业务日和旧计划的结束日确定下期初始日期，并在编辑、生成和确认时检查旧周期与新版安排。会话和计划使用现有存储，原有任务可继续回看。[对话规划接口](../README_API.md#对话规划会话p2默认关闭)

从目标阶段开始时，会话、草案和生效计划保存同一个阶段引用。AI 收到选定阶段的名称、达成标准和日期范围。保存阶段路线成果和确认具体行动是分别记录的决定。[对话规划接口](../README_API.md#对话规划会话p2默认关闭)


LightTick App 闭环增量：计划确认已原子保存 guidance、完成标准与步骤；Today 按用户业务日聚合活跃计划并排除完成目标；复盘支持日/周/月且按目标、时区收集执行事实，run 携带 review_id；调整可引用同目标复盘，复盘建议生成未来可审阅周期。迁移 064 新增任务 guidance。上述为候选实现能力，不等于真实 provider 质量、真机推送或 Online 发布已验收；见 `docs/lighttick/app-loop-integration.md`。

普通任务的执行候选复用已存在的任务进度列，支持记部分成果、单独估剩余分钟、等待外部输入和显式恢复。用户可保留同一任务或确认拆分剩余量，原任务与剩余任务在同一事务中连接。Today 与计划容量区分已知剩余、待估及外部等待。复盘证据保留部分进度事实和时间，不计成完整完成。课程继续沿自身排期和完成规则。

周期回顾的下周建议沿用 LightTick AI 运行与队列，仅消费当前目标的限量结构化事实与当次选中的回顾片段。模型接收被冻结的业务日期、预算与可接续来源，生成阶段仅产生供审阅的建议。显式保留时只保存决定，确认时复用手工计划事务和同键回执核对来源、期限、日期与负荷。由本次建议确认的计划保留运行来源，部分成果与下一周任务可双向追溯。

课内家教采用独立的未来使用授权，绑定同一目标和课程中的指定反馈及作答版本。迁移 122 增加学习观察授权，实际教学状态从授权和仍有效的原始反馈重建。过期、争议、改答、课程版本变化和撤权会隔离原观察以及未确认的复习来源。复习仍通过原课程排期创建与确认，已确认事实可回读。

已发布课程可按本人当次反馈或显式选中的有效学习观察生成未来路线草案。沿用 `learning_route` 校验与 Work 回执。先采用草案，再确认发布新版本。模型输出和发布各自检查已发布课节及其所属阶段。生成、采用与发布会重新核对绑定的观察。原课文、日期任务和已完成事实以既有记录读取。此能力沿用已有记账、队列和路线存储。

LightTick 通用规划增量：独立个人复盘（无需AI保存、版本冲突保护）、整个计划/日期范围复盘、独立AI分析记录及计划重复任务确认保护；见 README_API.md。真实模型质量与设备发布门禁仍需独立验收。

### 橘子写作付费与用量（2026-10-11）

Admin 橘子写作空间新增只读 `/ainovel-usage`，GET `/api/v1/admin/apps/ai_novel/usage`。迁移075在现有扣费事务里同步保存调用级两池/平台承担证据、赠送/拦截事件、窗口快照；不另行计算扣费、不修改额度/费率。仅完整覆盖、稳定、已结束的活跃七天窗口用于分布与只读调额重放。财务依据已有支付证据，按币种/环境区分；历史消耗不回填，厂商金额成本不可统计，消耗不按Sandbox隔离，不推算利润。窗口提前重置或已知会员到期会排除不完整样本。上线仍需应用迁移及实际环境验证，测试数据不能当成生产客户证据。

### FrogSleep 后端四项闭环修复（2026-10-18，未发布）

- 新 sleep 领域关系接入现有状态、session、偏好和晨报读取；接受时建立默认 revoked 的方向授权，显式开启后才允许共享。双方暂停独立记录，解除事务释放双方领域 slot。
- 睡眠通知按接收方偏好在入队和投递前复核，关闭后已排队任务终结并记录抑制outcome；个人流程及事件保存不被推送设置阻断。
- 缺失 provider 或当前平台 dispatcher 明确 FAILED 并保留 failed-event 重投，日志不再伪装为 FrogSleep 成功发送；SENT 表示任务终结，provider_accepted才表示提供方接受；无设备记录NO_ACTIVE_DEVICES。
- 睡眠报告使用数据库游标分页，排序/边界与公开时间戳保持毫秒精度，稳定 ID 处理同时间戳；移除完整历史恢复的500条上限。
- 专项验收入口：`test/unit/frogsleep-sleep-domain-loop.api.test.ts`、`frogsleep-sleep-notification-preferences.test.ts`、`frogsleep-push-provider-readiness.test.ts`、`frogsleep-sleep-history-pagination.test.ts`。真实 PostgreSQL 在一次性库运行 `FROGSLEEP_TEST_DATABASE_URL=postgresql://... node --experimental-transform-types --test test/integration/frogsleep-backend-loop-postgres.test.ts`；包含完整关系生命周期、1100条历史、微秒边界及投递补偿。本轮全量单元/API测试1331项通过；真实PostgreSQL七个子场景通过（TAP含父测试计8项），覆盖授权撤回后的通知抑制、错域/陌生人拒绝及会话与解除的真实锁竞争。OpenAPI生成一致性与lint通过。源码行数门禁仍有9个主线已存在的超限文件，本轮未修改这些文件。测试通过不代表真实邮件、设备推送或线上放行。
FrogSleep 2A 统一邀请增量（2026-10-11）：预览返回独立域状态/CAS 版本/动作，正确邮箱账号可在显式命令中认领，accept/decline/cancel 同键同版本回放不重复关系、slot 或事件；accept 使用持久化原关系回执且不自动授予共享。新旧接受共用 slot 锁并重验既有关系，终态兼容 child 同步、错误角色回放拒绝。022 仅回填唯一可核实的旧关系。1306 项后端单测、10 项新增 PG 专项及既有 7 项 PG 回归通过；当前合同 lint 0 errors/194 warnings。仍缺 dev/provider/真机和完整方向授权发布证据；不表示线上已发布。详见 `docs/frogsleep-phase2a-invitation-closeout-verification-2026-10-11.md`。


FrogSleep 2A 方向授权/生命周期增量（2026-10-11）：统一关系元数据与 pause/resume/revoke/mute/unmute，支持 canonical 和兼容关系。按本人方向提交全类别 CAS 的原子授权批次，新关系默认无共享；双方 domain slot 锁串行化生命周期、授权与共享协调写入，解除/拉黑释放原关系槽位并关闭共享会话。通知打开和 Buddy worker 每次尝试重验目标/成员/方向授权/静默；旧睡眠 Push 入队也适用关系静默。共同目标/里程碑/报告读取覆盖关系失效后的保护。客户端4.3与后端2.2的本机证据见 `docs/frogsleep-phase2a-lifecycle-closeout-verification-2026-10-11.md`；完整 provider/已排队 Push 投递与 dev/真机/发布不在本机通过范围。


FrogSleep 2A 双账号旅程增量（2026-10-11）：canonical Focus关系投影到既有读端，私人记录优先提交，按slot锁/双向授权生成不重复的共同专注时刻，并返回稳定viewer身份。共同守护独立记录双方晨间结果，双方完成才终态；开始/仪式事件兼容、原时间重试去重、每人summary/recap原位更新、旧单主回顾与redacted处理已纳入本机测试。正式HTTP router的内存fixture和独立PG连接结果见 `docs/frogsleep-phase2a-two-account-journey-verification-2026-10-11.md`。2.7为新增本机旅程任务，§3 dev/provider/真机与发布门槛继续未完成。


FrogSleep 2A 通知增量（2026-10-11）：2.3本机收口。outbox/通用Push/failed-event用稳定job身份和跨进程锁，设备processing/确认/未知回执持久化，部分失败只重试未确认设备；通用队列实际发送重验当前静默、授权、开关和设备。无设备保留站内动态，缺provider不会logging-only冒充成功。邮件claim独占、终态/禁用检查与未知结果死信；068确认状态和069当前设备归属迁移。客户端站内入口与打开后重新验权已对齐。本机1338后端、37 PG、74 iOS定向与generic build通过，见 `docs/frogsleep-phase2a-notification-closeout-verification-2026-10-11.md`；后端累计10/17，真实provider/dev/设备和发布仍未完成。

### 2026-10-11 Sleep API 与后台接入

- 私人报告与report_preferences：稳定ID/账号级幂等key/If-Match修订、epoch、数据库分页、历史固定restore、提交有序changes、墓碑；070/071扩展和重复快照冲突保留，账号删除纳入清理与最小epoch guard。当前不自动压缩墓碑/回执；关写入回滚保留防复活事实。
- 管理系统：FrogSleep项目新增Sleep运营，聚合概览与10类分页元数据；用户级读与Push原任务重试分别需要现有二次授权，均审计，禁止跨App、终态、未知结果、耗尽预算重试。当前邮件诊断合同保留。
- 新增能力完成本机API/数据库/浏览器验证；客户端2B恢复及游客绑定、当前dev/真实provider/真机/发布仍分别验收，不能据此宣布二期全部上线。
## FrogSleep 二期账号数据基础（2026-10-17，本地验收）

A03/A10：复用 focus/sessions 和 product-data/sleep-reports 的上传链路，按真实账号及稳定客户端记录 ID 对终态结果去重，相同结果返回原记录、冲突内容返回409；绑定作业 owner 不匹配返回403。客户端确认和分类上传仍由后续双端任务落实。新增 membership 行锁协调上传与删除，删除提交后晚到上传不能重新写入。

账号删除现补齐规范化领域关系、双方 grant、领域决定、邀请邮件任务及相关通知的清理，释放另一方领域占位。删除与接受使用相同 slot 锁，PostgreSQL 失败回滚；保留全局身份与其他 app 数据。本地专项225项单元/API回归和独立 PostgreSQL 4个业务场景通过；不代表代码已合并、部署或 staging 联调通过。


### 2026-10-18 本地分支整合后的 Sleep 能力

已整合报告修订同步/固定恢复/提交增量/墓碑、账号数据清理及确认导入、统一领域邀请与方向授权、双人守护和真实完成事实、通知耐久回执和Sleep运营后台。新增修复：报告since保留完整DB分页，专注周统计消费week_start，确认导入标记持久化防止省略binding绕过，Sleep通知复核偏好，共同活动/目标/周报只计真实终态事实。后续已补原始终态睡眠同步和独立凭据的安全游客升级；仅设备ID的升级仍409。活动设备状态、客户端恢复和真实provider/dev/真机验收仍需独立完成。详见 `docs/sleep-api-capability-audit-2026-10-18.md`。


### 2026-10-18 本地 P0 首次共同完成

统一逐域关系投影已接入成长中心、目标、Focus runtime 与里程碑读取。共同活动新增持久化 start 与双方真实会话完成判定；目标自动按类型、接受时间窗及时区累计，双方达标后完成；专注稳定 session_id 重传去重。相关实现和合同仅本地验证，尚未推送或发布。


Sleep追加快照整合：冻结任务期间新增的 `7dfbedd`，保留原主线幂等/授权/通知与恢复协议，补齐目标接受/暂停进度边界、活动真实完成时间归属、每位晨间参与者独立完成时间与终态、canonical撤销遮蔽旧关系，以及私人专注完整历史/周统计。公开读端过滤和解除/拉黑清理分别验证，兼容事实不能绕过canonical撤权。

## FrogSleep 原始睡眠与可信游客补齐（2026-10-18）

新增 product-data/sleep-sessions 的创建、详情、完整修正、固定边界列表和墓碑删除，复用私有 versions/receipts/epoch/restore/changes；072扩展kind。原始记录只接受终态，含有界事件与客户端历史JSON，不恢复设备锁或自动诊断。073保存云游客凭据哈希及创建/升级回执；account/guest-sessions 返回30天受限身份，中央鉴权限制平台/其他产品能力，refresh不续游客有效期。account/upgrade 要求正式目标、独立来源证明、确认、epoch与幂等key；最新原始记录/报告/偏好含墓碑同事务迁移，相同去重、冲突回滚、来源失效，回执支持响应丢失后重试。PG复用ambient事务，memory适配器匹配回滚语义。公共接入详见 docs/public-frogsleep-personal-sync.md、docs/public-frogsleep-guest-upgrade.md；双端凭据存储/恢复/真机与dev发布未在本轮执行。

2026-10-18 dev 联调修正：CORS允许PUT及私人同步头；私人Sleep的报告/原始会话/报告偏好/恢复与游客端点由各自资源服务拥有事务，跳过会吞掉异常后仍提交的泛型请求事务，避免升级409留下部分迁入数据。其他业务路由未纳入该事务边界修复。新增真实HTTP dev验收入口，显式区分游客部分旅程、正式账号升级和独立可删QA账号的完整旅程，禁止重定向跨出dev、禁止使用相同账号兼任删号目标；本机真实PG还验证SQL提交先于KV清理。

同日dev发布20261018_002（source main 2405765，release 84b59f7）完成80项真实HTTP私人数据检查，包含原始同步、正式目标游客升级/碰撞回滚、游客删号后新身份空历史与旧epoch/游标拒绝。正式注册账号删号仍缺独立可销毁QA凭据，未标为真实dev通过；详细边界与复验证据见 docs/frogsleep-dev-personal-sync-acceptance-2026-10-18.md。


### LightTick 行动计划联动（功能开关）

新增 PostgreSQL 074 迁移与账号事务锁，支持年/月/周/日层级、执行事实、复盘、请求回执和 Grow 单写者接管。canonical API 见 README_API.md 和 docs/public-lighttick-actions.md；现有 goal/plan/task API 独立。未启用生产或迁移真实账号。


### 2026-10-28 Sleep 发布基线工程门禁

为消除 origin/main 既有 8 个超长源码阻断，按原职责提取基础设施装配、响应投影、数据库类型端口、RBAC、BodyLog 查询/通知及后台 API 模块；保留原外部方法、初始化顺序、SQL 和事务回调。未引入其他产品待发布功能，未调整行数阈值或豁免名单。Sleep 业务、合同与发布结果另行记录。


Grow I1 独立记录候选：LightTick records 提供无目标原文、版本编辑、归档恢复、导出与 sync/pull 变化；新表 zook_lighttick_records / record_versions。来源身份接管、旧 Grow 历史导入与 AI 不在本轮范围。未部署。


2026-10-25 Grow G1：独立记录已与当前 shared action 主线整合；新增记录专用一对一绑定、私人暂存、来源冻结凭证、事务激活、防重放、激活前取消和只读恢复导出。PostgreSQL 076 为增量迁移；无真实用户搬迁、无环境发布。原生草稿转属和磁盘存储由客户端负责，后端只接受明确同步后的正式账户记录。

迁移入口使用专用连接的会话级 advisory lock，串行多个 API/worker 实例的 DDL 重放，覆盖每个迁移文件的独立事务；连接结束/异常断开自动释放。并发 records + handoff PostgreSQL 验收实际复现过无锁 DDL 死锁，并已回归。

沿用 PostgreSQL 074 JSONB workspace及账号事务锁；P0 v2内部运行时已支持nullable日程、time/content/check、累计分钟、completion/reversal、实际日期、来源证据消费与稳定错误码。公共写入与新接管硬关闭，既有开关仅提供读取；实际来源登记/投递和v2快照接管仍未完成，不声明可用content_receipts。canonical API见README_API.md和docs/public-lighttick-actions.md；现有goal/plan/task独立。原生未改，未发布或迁移真实账号。

### 2026-10-21 LightTick 连接 P0 C2

新增已绑定 Grow 私有来源证明、HMAC 行动上下文、确认事件 inbox/幂等回执和完成核对。复用现有 owner JSONB workspace/事务锁；没有新增独立后端。Grow 使用租户 publication journal + outbox 恢复投递，私密内容不进入事件载荷。普通连接写入、配对、v2 接管及公开消费者能力仍关闭。C3 接管与原生消费者、生产部署待后续验证；详见 docs/public-lighttick-actions.md 与 docs/verification/lighttick-source-delivery/README.md。

### 2026-10-21 C2 验收工程门禁修复

8 个超长文件已按现有职责拆分：基础设施装配、LightTick 响应投影、数据库 BodyLog 类型端口、RBAC 查询、成长后台查询、习惯模板 CRUD、小组查询/日记录/通知及后台 BodyLog/LLM API。外部方法、初始化顺序、SQL 查询和事务 query 回调保持不变；现有行数阈值/豁免名单未修改。详见 `docs/verification/lighttick-source-repair/README.md` 的回归与等价核对证据。本轮不实现 C3，不修改原生端或连接写入门禁。

2026-10-21 LightTick C3 增量：内部八类快照 v2 的只读全图预检、原子导入和持久幂等接管回执可在隔离环境验证；公开配对/导入/普通写入继续关闭，未增加运行时预检路由。Grow 接管前后回执查询已衔接。私有协调与来源屏障已补齐：先等待在途来源、复核摘要、原子备份/冻结，再导入并核对回执；pending 暂停新确认，未完成来源日志阻断冻结，迁移事件延续 C2 outbox 核对。隔离 HTTP 与双方进程重启恢复见 `docs/verification/lighttick-handoff-cutover/README.md`。原生 C4/C5、真实环境与公开放行仍未完成，不能标记全部 P0 通过。


2026-10-25 Grow 原生执行整合候选：records 与 P0 v2 三模式运行时共存；公共行动写入与完整接管通过独立 `LIGHTTICK_ACTIONS_V2_ENABLED=1` 显式启用，默认关闭。新增正式账户本人学习计划进度读取及绑定来源签名投递，进度保存在既有 owner workspace，不新增第二套课程完成事实。H5 负责制订及完善，手机负责读取、学习、执行、记录和通知；真实账号、生产及真机验证仍待办。当前协议见 README_API.md 和 docs/public-lighttick-actions.md 2026-10-25 节。

2026-10-25：Grow 原生阅读新增独立课程只读镜像、单独授权与来源版本/绑定校验；正式学习写入和学完确认仍归 Grow。详情见 README_API.md 的原生课程只读接入。
### 2026-10-23 FrogSleep support notes（本地，未发布）

新增异步模板/单朵小花、定向接收revision、跨sleep/focus滚动配额、持久操作resolution、单次收下和合并中心；PostgreSQL迁移075与独立Repository接入既有四slot根事务。无Push；默认flag关闭，内部受控关系enrollment默认不授予接收许可。公开方法、环境变量及回滚见[README_API](../README_API.md)。真实PostgreSQL并发验证使用隔离测试库，不代表dev/生产已验收。

2026-10-24 补齐留言服务端安全埋点 allow-list（发送构成、显式收下、本人接收变更；公共客户端不能伪造；重试去重），双账号真实 HTTP/PG 服务重启回归、接收关闭与发送两种提交顺序、删除/暂停恢复/重建关系/30日到期回归及 14 日聚合观察校验脚本。预发布账号配置和实际观察数据尚缺，生产 cohort 仍未开启；行数门禁已在本次隔离发布基线修复；真实环境与生产放行仍待验证。

### 2026-10-28 BodyLog retention source completion

The `feature/bodylog-retention-completion` worktree adds persistent encouragement idempotency, invitation preview/revocation and confirmable attribution, growth-evidence qualification, separate promotional/reward ledger, effective quota entitlement, authenticated manually reviewed campaign operations and opt-in retention measurement. Migration `079_bodylog_retention_integrity.sql` adds revocation and scoped retention documents. Canonical app-data deletion clears those documents. OpenAPI and generated public contracts are updated together. PostgreSQL multi-instance/restart/rollback and local HTTP/password-auth journeys are verified separately from production deployment and physical Watch acceptance; this entry makes no production readiness claim.


2026-10-29 BodyLog补充：公共邀请HTML/AASA legacy/短码兜底、会话鉴权的留存运营报表（观察事件与权威账本分口径）、严格预注册配置和跨实验/UTC成熟边界修复；新增只允许loopback的实际UI联调服务、域名核验、dev账号验收与PostgreSQL必跑的发布门禁。未配置Campaign/实验仍关闭，实际域名托管、APNs、Watch、跨日奖励与D7效果保留外部门禁。
### Authentication recovery hardening

Migration `080_auth_credential_version.sql` adds the durable account-wide credential version. Shared password changes use this version to invalidate old cross-app sessions. App logout and deletion remain app-scoped. Redis atomically commits refresh-token replacement and session indexes. Failed new-user registration rolls back its identity and retains the unconsumed code. Email/SMS provider waits run outside the short verification-preparation transaction. Fixed email test codes require an explicit local environment.

## Yaohezi 账号基础接入（默认关闭）

`npm run verify:yaohezi-local` 提供独立本地验收入口：真实 PostgreSQL、独占临时 Redis、loopback HTTP；覆盖验证码登录、产品隔离、刷新竞态、退出与应用实例重开。数据库与日志保留在本机，临时 Redis 自动关闭。短信 transport 和队列使用本地 fixture；该入口不宣称云健康能力或外部供应商验收完成，运行要求见 README_API。

药盒子独立 `YaoheziProfileStore` 内部端口已增加 PostgreSQL 主体、本人声明关联及幂等回执（迁移 081）。只有显式确认的命令可写入；数据库事务/账号与主体锁及唯一约束防止重复、操作 ID 换主体和跨账号领取。subjectId 保留本地稳定 UUID，不存 profileId、姓名、病史或付款关系；`self_asserted` 仅是账号路由声明，始终不建立健康访问权限。登录/me 不调用该端口，不自动上传。当前无公开主体路由、无按姓名/手机号关联、无代建远程授权；可信设备和恢复协议完成前不能开放健康域。关系表的 RESTRICT 约束要求未来删除编排显式处理，不能直接上线产品删除。

新增独立 `yaohezi` 产品注册、member 角色和全关闭的健康功能配置；通过 `YAOHEZI_ENABLED=true` 显式启用 `/api/v1/yaohezi/me`，复用公共身份和活动 membership 校验。默认 seed/其他产品路由行为不变。账号入口不建立健康主体关系、不上传资料，也不授予家人权限。

公共登出合同补齐 App 当前设备 logout 的 refreshToken；所有平台 bearer 文档改为 opaque 凭证，与当前 token 实现一致。合同源、生成类型、外部 README_API 与负向测试同步维护。健康设备会话、密文同步、授权共享、真实对象存储和付费 AI 仍须按后续门禁实现，不能用该 me 接口宣称这些能力已经上线。

2026-10-24 补齐留言服务端安全埋点 allow-list（发送构成、显式收下、本人接收变更；公共客户端不能伪造；重试去重），双账号真实 HTTP/PG 服务重启回归、接收关闭与发送两种提交顺序、删除/暂停恢复/重建关系/30日到期回归及 14 日聚合观察校验脚本。预发布账号配置和实际观察数据尚缺，生产 cohort 仍未开启；全仓行数门禁仍失败，未发布。

2026-10-25 I4: private learning has its own consented projection/command repository (migration078), durable source receipts, per-account binding/member checks, CAS and delete/revoke cleanup. Grow remains the private-state writer; no private notes enter the I3 reading scope.

2026-10-29 I5: opt-in single check practices resolve owned current lesson/record sources, keep minimal source references, and append independent bounded feedback in the existing JSONB action workspace. Source reads revalidate authorization, and stable receipts survive source withdrawal. Record -> action lock ordering and immutable completion mode preserve existing deletion and completion boundaries. No new service, database migration, model call or production enablement.

2026-10-30 LightTick新增本人记录`/records/{id}/history`组合读取，供Grow已关联的统一网页会话消费；使用公共Token鉴权，不改变来源接管／写入归属。

2026-10-30 已实现从选定实践反馈审阅后建立下一次check安排：保留实践／反馈来源ID，核对当前来源和所选上级revision，原事实及上级目标值不变。该能力由独立capability及原写入开关控制，不代表完整Goal Coach或共享预算已完成。

### Yaohezi M2 trusted-device backend（2026-10-31，本地）

本节更新上文“健康设备会话待实现”的历史状态。新增迁移 082、独立 YaoheziHealthStore、默认关闭的设备 API 开关及同账号 self-subject 信任协议。PG 事务保护挑战、不可变设备公钥、资源版本只读授权、健康会话 hash、opaque key capsules、epoch 和最小审计/回执。撤销不依赖普通 access token 到期；恢复整体撤旧设备、清能力包并推进 epoch/verifier，不复活旧授权。M2 受保护操作自行持有账号/主体事务，不使用旧应用全局锁。

Node 参考实现 HPKE 资源版本钥、离线恢复 vault、HTTPS/nonce/30 秒当前信任快照和有根证书链验权。读者不能签发 owner 授权，恢复后只需新恢复根，历史批准设备撤销不误撤合法存活设备。恢复包不是 iOS 可移植备份码，不含 token、SQLCipher key 或 current grants。

本地验证和实现状态见 docs/security/yaohezi-m2-review.md。原生 UI/Keychain、真机互操作、外部密码审计、依赖告警处理仍是发布门槛。密文同步、家庭授权和付费 AI 未完成。接口及配置以 README_API 和 canonical OpenAPI 为准。未推送或部署。

#### LightTick N2 原生手动计划候选（2026-10-31）

新增同 goal/plan/task 域的手动草稿、编辑、双版本原子确认与持久回执；独立本机目标/行动/复盘转属采用稳定源映射和单向归属。未知投入在数据库保留 NULL，未定日期的手动任务不投影 Today。注册账户不需要 Grow / AI。接口、关闭恢复及旧客户端 schema 2 升级边界见 README_API；迁移 081。真实隔离 PostgreSQL专项覆盖并发、回滚、重连和删除；候选不代表生产或双端上线验收已完成。


#### LightTick N3 原生复盘与继续安排（2026-10-31）

原目标/计划/任务域增加指定手写复盘来源、任务版本引用替换和审阅恢复；草稿与复盘保存均不排程，显式确认原子停止选定旧事项并建立新事项，同来源不会因旧计划被取代而再次消费。PUT 复盘按资源 ID/base_version 保留持久回执，来源或任务变化会拒绝确认。

目标 constraints 中保存版本化 confirmed_planning_conditions 审计；持续/临时每日可用分钟按所选窗口解析，更正/撤销保留历史，临时条件不永久化。已有事实不删除，未知投入保持未知；手动确认、旧计划/提案接受和任务强度变更共用容量规则与 owner 锁。私人条件原因/历史不自动进入 AI。生命周期阻止暂停、达成、结束目标的旧任务及定向通知恢复执行，达成与未达成结束分开记录。

接口与关闭恢复见 README_API，固定合同由 api-contracts 生成供双端消费；无新表迁移。真实 PG 专项命令：`LIGHTTICK_TEST_DATABASE_URL=postgresql://... node --experimental-transform-types --test test/integration/lighttick-native-continuation-postgres.test.ts`（仅可丢弃数据库，独立 schema）。双端本机 UI 验证不代表真机、真实通知 provider、dev/online 或商店发布完成。

#### LightTick G3 跨期约定（2026-12-13）

目标 constraints 中新增版本化 `confirmed_coach_agreements` 审计：本人确认的跨期经验条目带来源（下周建议/复盘/条件）、适用窗（持续/临时）、更正链（`corrects_revision`）与撤回（保留原文与窗口，仅影响未来草案，历史可读）。本人逐条确认是否允许未来沿用；AI 解读需单独授权、单独标识，永不进入规划上下文。来源失效（复盘被删改、条件被失效）在读取时判 `source_revoked` 并停止沿用。规划草稿生成自动继承合格约定（`carried_agreements`），支持 `excluded_agreement_ids` 逐条勾除与 `agreement_refs` 版本钉住——被更正/撤回/过期/来源失效的引用显式 409/422，不静默绕过。已确认预算仍走条件命令，通用目标 PATCH 不得伪造或删除该审计域。合同与 README_API 同步，无新表迁移；`test/unit/lighttick-goal-agreements.test.ts` 覆盖跨两业务周继承、临时到期、撤回历史可读、来源撤权、目标隔离与幂等重放。

#### LightTick G7 提案撤销与 G8 必要事件（2026-12-13）

`POST /api/v1/lighttick/change-proposals/{id}/undo` 落地提案撤销：v1 仅对排期调整（`defer_task`）类、带接受快照的 `accepted` 提案开放，24 小时窗口、受影响任务均未开始、规划条件未变化、生效计划仍是接受时生成的计划——任一不满足返回带中文原因与反向提案出路的 `409`，缺快照的历史提案同样明确拒绝；`base_version` 版本校验、`Idempotency-Key` 同键重放复用结果不二次撤销。撤销按快照原子回退受影响任务 status/scheduledFor/title/estimatedMinutes，提案状态机新增终态 `undone`（`accepted → undone`），计划谱系与账本全保留。快照存于接受时创建计划行的 `proposal.application` jsonb（before 快照＋applied_at＋conditions_fingerprint），无新表迁移。G8 事件账本补齐提案闭环四类足迹事件（payload 带 `event`/`actor`）：`proposal_generated`（ai）、`proposal_confirmed`（user，accepted|rejected）、`proposal_applied`（user）、`proposal_undone`（user，proposal 级＋task 级），时间线读取时经 `LightTickTimelineItem.event/actor` 暴露。`test/unit/lighttick-proposal-undo.test.ts`＋`lighttick-proposal-undo.api.test.ts` 覆盖恢复回退、白名单、超窗、任务已开始、条件变化、计划被 supersede、缺快照、合同形状与幂等重放。

#### 原生可选规划增强 N4
PlanningSession 新增同一 AI 草案逐项编辑（PATCH draft），保留会话/计划版本、已确认总投入与当前每日容量校验；显式确认再校验持久提案。开关关闭仍支持已有会话读取和已接受请求回执恢复，不重新调度生成。原生手动链与网页 C05 可选增强独立，网页复用 canonical manual-plans，不新增第二份计划主数据。工程回归不代替真实 provider 或上线外部门禁。
### 药盒子原生 M2 本地退出补充（2026-10-31）

新增 `health/close-sessions` 和迁移 083，使用本设备签名关闭持久化创建 UUID；支持创建前取消及响应丢失后的撤销，已撤设备仍可关闭自己的会话。会话/关闭同账号→主体事务锁串行化，普通账号 Bearer 和不可变公钥绑定仍必需。协议变更详见 README_API；不新增医疗内容同步。iOS 已用原生 CryptoKit、Keychain 和真实本地 HTTP 联调，不等同于真机或发布批准。

BodyLog group admission follow-up: deterministic stale-pending interleavings now recover the same-account membership after a peer reaches capacity/quota. The release gate invokes the isolated group PostgreSQL runner as its own step (requires initdb/pg_ctl/createdb), rather than passing the retention database connection into that suite.


2026-11-04 LightTick U3 候选增量：正式课程路线/阶段/不可变发布版本与课次映射已新增；旧进度可从原生显式完成事实投影。学习 AI/授权文本文件/HTTPS 资料在现有 LightTick worker 和共享队列内执行，持久预算/租约/fencing/取消/重启扫描；AI 产物须显式采用/发布。此处为工程实现，联合客户端、浏览器及原任务表验收独立记录，不表示 U4/U5 或真实迁移/生产发布完成。

U5 后续研究档案切片：新增 owner＋instrument 研究档案、明确长字段与资料/观察证据、不可变行情来源版本/摘要；无需资产账本，可选账户引用。独立 CAS/原请求、历史分页、归档/恢复与本人导出；095 纳入平台共用删除，不扩展旧 task sync。React 与真实 PG/Chrome 验收单独留证，完整规则/筛选/预测/监控/回测和迁移/性能门禁仍未完成。

2026-11-06 个人模型设置切片已通过本地验收：普通用户的配置/原请求回执、服务端独立私有 KV 主密钥＋AES-GCM 账号加密、先测未保存输入/测试已保存配置、持久连接测试与取消及 React 三步设置页已接入。课程和规划任务冻结模型选择并通过同一 dispatcher；没有静默换源/模板兜底。真实 PG/Redis、Chrome、进程重启与旧功能回归见[个人模型验收](verification/grow-react-u1-20261103/personal-model.md)。研究三类 AI 闭环见后续增量证据，其余通用 AI 调用、完整旧设置/GitHub 存储仍待迁移，不能代签全部 U5；21/27、无真实数据切换或发布。

个人 GitHub 仓库设置已新增账号加密、仓库/分支只读检查、CAS/原请求和持久测试/取消，复用 LightTick worker；default 明确对应 Zook 原生内容。旧课程的 GitHub 内容读写、发布和来源映射尚未接入，本切片不能关闭全部存储等价门禁。OpenAPI 与 README_API 同轮维护；只使用合成仓库/Token 验证，不读取真实历史或调用真实 GitHub 仓库。PG/Redis、Chrome/重启和风险基线证据见[GitHub 设置与基线验收](verification/grow-react-u1-20261103/github-and-risk-baseline.md)，完整任务仍为 21/27。

研究 AI、资料导读、研究报告已新增独立持久任务、冻结研究/标的/行情/模型及场景版本、既有 worker 和个人模型 dispatcher 接线，生成后待审、明确采用为独立分析成果，不写入交易或覆盖原事实。React 页面、真实 PG/Chrome 和联合回归已通过本地验收，见[研究 AI 证据](verification/grow-react-u1-20261103/research-ai.md)；外部真实模型质量、其余投资专题与完整 U5 保持待执行。

2026-11-07 独立研究资料切片：新增 owner 资料 ID/不可变历史/内容摘要、领域 CAS 和持久原请求、分页读取及归档恢复；研究可固定跨标的复用的资料版本，旧客户端省略引用字段保留原引用。研究 AI 冻结原文/版本，授权导出和共用删除覆盖新资料表（099）。React、真实 PG/Chrome 与旧十三组验收通过，四项子任务已关闭；资料/范围/切号恢复和保留风险见[资料验收](verification/grow-react-u1-20261103/materials.md)。完整 U0/U5 仍未代签，21/27。

2026-11-07 预测/反馈/日线监控工程接线：新增 observations 合同和101迁移；不可变预测与原始基准/来源版本、1/3/5/10后续交易日的持久核对、公司行动未确认时不计命中、版本化复盘和只读概率校准。日线监控复用现有worker恢复扫描、明确供应商/唯一来源、冷却/去重/站内事件已读/停止屏障，无资产账户也可使用；不执行任意代码或自动交易。长任务有预算/取消/租约/恢复，导出与共用删除覆盖。React/PG/Chrome最终验收已通过（后端2517/PG联合22/Grow35，三组新Chrome及旧13组等回归、同库重启/产物校验），见[预测监控证据](verification/grow-react-u1-20261103/prediction-monitor.md)，不代表私人HTTPS实时报价/成本偏离、全账户简报、策略回测或完整迁移已完成；主任务21/27不变。

2026-11-07 策略/持久回测工程接线：strategies合同与102迁移，完整受控参数CAS/不可变版本、同输入比较与最多16组合，现有worker受限计算线程/取消/租约恢复，报告与冻结事实分页。原始日线缺少历史执行条件时明确incomplete，不自动补正常。React和最终联合验收已通过，见[策略验收](verification/grow-react-u1-20261103/strategies.md)：后端2525/1既有跳过、PG23、Grow39及Chrome三组/旧13组通过，同库重启摘要一致。仅关闭有界策略4/4，不代签完整U5、估值/纠错、迁移或发布；主任务21/27不变。

2026-11-08追加式账本纠错切片3/3验收通过：103幂等迁移、不可变目标/摘要及补偿链、同账户FK/NUMERIC列、原key/body/CAS与既有worker。schema2显式协商完整历史，同日替换沿用原目标核算顺序；React位于plan/LightTick-Web。后端2532/1既有跳过、PG/Redis25、风险181、Web48与最终Chrome通过，17资源/同库重启摘要一致，见[Plan验收](../../plan/docs/04-planning/grow-lighttick-remaining-2026-11-08/ledger-corrections-verification.md)。只为9条旧操作补部分证据；估值/绩效、期初等旧功能、逐操作等价/全域迁移/原生兼容/混合P95及真实专项发布仍未完成，不关闭21/27剩余门禁。


2026-11-08 G2.2估值/绩效有界切片4/4验收：portfolio合同/104幂等迁移、基金净值/账实通知CAS历史、期初预览及显式采用、不可变估值和当前过期判断、扣净入金绩效/有界回撤接既有worker固定计算线程及plan/LightTick-Web。v2冻结实际交易日历/算法与精确输入，历史v1兼容保留；未决通知触发旧schema升级提示。后端2548通过/1既有跳过、PG/Redis26、风险197、Web51、Chrome两专项及旧13故事通过，17实际资源/同库重启摘要一致。专用领域/Web类型通过，扩展应用132条既有错误无新增，不能称全应用类型通过。见[Plan证据](../../plan/docs/04-planning/grow-lighttick-remaining-2026-11-08/portfolio-verification.md)。13条旧操作仅追加部分证据，516逐行为/全域迁移/原生兼容/其他App混合P95及真实专项发布仍待办，主进度21/27不变。未迁移真实数据或发布。

2026-11-08 增量：LightTick `form-records` 为原局部表单独立存储，承接统计分类与旧表单副本范围；整份 CAS、原请求回执、授权导出、范围清空与账号删除复用既有 owner 事务。迁移105仅新建隔离表；不修改独立记录/学习/行动事实。旧表单其余页面编辑、历史全域导入、三端和真实专项仍独立验收，不能据此关闭21/27余下六门。

2026-11-08 后续增量：LightTick局部表单支持七类按栏PATCH（手工补记、自定义字段与记录、决策、预测、四步复盘、洞见、历史待办）。整份owner版本CAS避免数组下标误投；正文等待锁前冻结，原回执与撤权语义保留。只更新选定栏，复盘文字和历史待办勾选不写原生任务/复盘/学习事实；无新增数据库迁移。旧源码字段黄金样本与真实PG并发/回滚/迟到写覆盖同步纳入有界G1风险集。

### Feishu gateway and LLM balances (local verified, not deployed)

Fixed-owner bot messages and fixed-ledger read/create endpoints now use dedicated scoped integration keys, persistent write receipts and app-token reacquisition. The existing Worker samples supported OpenRouter account credits and B.AI native Credits through the configured transparent proxy. The independent Admin billing-account page shares cached results and versioned config; account-owned query credentials are encrypted separately. Deployment and per-account credentials are still required for remote operation; local code/CLI success does not imply production readiness.

Billing account follow-up (2026-11-15): independent `/balance-accounts` Admin page and `/api/v1/admin/billing-accounts` APIs replace the initial LLM tab. Account credentials are encrypted independently; OR/B.AI migration and automatic cloud cash adapters are implemented. Manual plan/GeYan sources are excluded from Worker; GeYan now queries APP/H5 remaining via same-origin page JavaScript using the authenticated browser session, with a real-account result verified. Token Plan/Agent Plan real result-reading remains pending verification. Manual login now has a dedicated progress/official-preview page and bounded client requests. Cloud live authentication is not yet verified. See `docs/admin-api-spec.md`.

Manual billing follow-up: Zook-hosted isolated login windows, operator verification input, encrypted browser-state reuse and explicit product-scoped balance reading are implemented. These sources remain excluded from scheduled sampling/alerts. GeYan real-account reading is verified; Token Plan / Agent Plan still require real-account acceptance. See Admin API documentation; fixture tests do not establish real-world quota access.

2026-11-16 Web 核心补齐：独立学习笔记 PostgreSQL CRUD（读取/新增/修订）与分页搜索、CAS 和持久原请求回执已接入，笔记纳入账号删除；学习接续避开课程路由拦截，选取已发布且未完成课节；反思辅助使用账号模型选择，失败不产生模板成功结果。合同与 README_API 同轮更新。真实浏览器和模型证据见 plan/docs/04-planning/lighttick-web-core-acceptance-2026-11-16。存储切换、付费订阅和完整迁移发布不由本切片代签。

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

### 2026-11-18 Web首次使用补齐

profile PATCH支持base_version=0首次建立账号时区偏好，要求显式IANA时区，不隐式运行AI入门。planning-sessions创建支持互斥的goal_id或goal_title；新目标/会话原子保存，确认前无执行任务。规划写入口与public/config使用相同运营/运行时能力约束，已接受回执可恢复。合同和README_API同步，空白账号端到端验收另存plan规划文档。

同轮复盘修复：用户补充判断以user_notes随复盘持久化和返回，AI结果保留原有用户判断；不混入facts，不自动派生行动。无需新增表或平行存储。

本轮汇报AI反馈以服务端原稿片段编号进行内部引用选择，防止模型将非连续句子用省略号拼成引用。最终原文引用校验仍保留，公开API及历史产物形态不变；prompt 1.9.2，引用段最大301个UTF-16单位，原稿全部字符保留，检查上下文预算32k以容纳原稿分段标识。
AINovel private web search: independent encrypted endpoint, fixed DeepSeek Search adapter, per-user Redis CAS daily/concurrency admission, query/result moderation, bounded projections/cancellation, version/capability visibility, and Admin config/test/revision/recent operational records. Disabled by default; operational enablement and Password reference are required. No separate user charging.

### LightTick 投资工作台

Zook 提供所有者隔离的关注、版本化决策、复盘、冻结证据、标的时间线和最新已保存估值摘要。日志持久化在 `zook_lighttick_investment_journal`，纳入授权导出与删除。写入沿用投资领域幂等和 `full` 运行时权限，读取在 `core` 模式可用。

历史决策列表从同一日志读取。按标的、关键词、日期、决策和复盘条件分页，详情沿用原决策、关联成交与复盘版本。见 [投资工作台 API](../README_API.md#lighttick-个人投资工作台)。

LightTick 投资分盘在账户内按精确份额保存不可变修订，同笔提交可跨实盘调整。实际仓位取已有确认估值和有效账本持仓，缺价、过期及份额冲突可追溯。观察盘保留独立标的及假设，写入继承投资领域 `full` 权限。

### AINovel search credits (2026-11-19)

Independent search charges a versioned fixed price (default 2 points) only for nonempty moderated results. It reuses the existing account transaction, debit pools, environment isolation and reporting. Durable per-user tool receipts make retries charge once; retained results avoid repeated supplier calls. No fake model tokens, second balance or separate membership gate is introduced. Empty/blocked/failed searches cost no points; insufficient credit or settlement failure withholds results. Admin tests are exempt. Auto chat promotions remain scoped to model chat.

### LightTick work-report practice

The learning worker supports private, consented work-report reviews anchored to an immutable lesson publication. Feedback uses an explicit rubric and server-verified source quotations. Each revision has its own durable record. Follow-up scheduling uses the existing planning-session and task commands.

### LightTick goal results

The goal workspace persists owner-scoped milestone definitions in the existing goal aggregate and returns the resulting progress. Metric changes and the corresponding execution event and sync change commit in one version-checked write.

The course library reads owner modules and filters collections and lessons before pagination. Study notes use the existing PostgreSQL table with owner-scoped search, versioned updates and durable receipts. Owner deletion includes modules, study notes and AI evidence.

### LightTick 家庭理财

家用 CNY 台账以本人工作区保存账户、历史观测、目标预留、待收付、内部划转及月报。证券账户通过已保存估值引用原投资领域。单标的情景按本人输入计算仓位、现金底线及到账影响，确认的决定写入原投资日志。AI 可对匿名计算发现排序，规则结果支持独立读取。写入使用 `full` 范围和所有者事务，读取与导出按当前本人身份授权。详见 [家庭理财 API](../README_API.md#lighttick-家庭理财)。

### OrangeWrite invitation codes

Friend and promotion codes share one namespace per billing environment and one redemption endpoint. The database enforces the 168-hour friend window. Promotions use a unique account redemption and a conditional counter update in the same transaction as the pending credit grant. Revocation only closes remaining uses. Promotion grants do not earn inviter tasks. See [Admin API](admin-api-spec.md#orangewrite-invitation-management).

### LightTick 专注会话

账户专注与休息复用 owner 事务和操作收据。PostgreSQL 部分唯一索引约束单个活动会话。保存的有效专注时长和休息历史分别统计，账户注销清理会话和偏好。

### LightTick 独立阅读

独立阅读使用按账户隔离的原文版本、私有状态、词汇和工作表。既有文章库的来源、正文和翻译继续使用现有表和接口。独立阅读支持来源采集、每日推荐、精读与翻译、冻结的分片备份和带回执的永久删除。模型与来源获取在账号事务外执行。共享 worker 通过进程会话限制并发，数据库保留工作版本和租约。

### LightTick 账户备份与恢复

账户备份冻结本人业务数据及已验证的学习来源文字，包含独立阅读与专注历史。恢复在同一 PostgreSQL 账号事务内重新验证预检后数据，替换业务记录，保存回滚副本和幂等收据。账户套餐、订单、凭证和共享发布配置继续由各自的服务维护。

### AINovel cloud storage reporting

Migration 181 adds two reporting tables. The Redis worker starts the independent collector after 30 seconds and schedules another pass one hour after success or five minutes after deferral. The API serves precomputed Admin reports only. Both worker and API use their own single-connection pool per process, a 100 ms lock timeout and a two-second statement timeout. No triggers or extra analytics writes on the sync path. Service health counters are bounded in memory. Inspect sync.storage.start, published, deferred and skipped events, report age and skipped accounts. A slow account retains its previous totals until a later successful pass. See docs/admin-api-spec.md for scope and limitations.

AINovel 创作统计保留 30 天 days，并新增最近 365 天 history、今日逐小时字数与 Token、按对话和向量化区分用量，以及快照中的前四本作品字数。升级需先运行迁移 183，既有 Token 仅保留原总数，无来源或小时明细时不推断。

LightTick 平台模型调用沿用 `usageOwner.appId = "lighttick"`；LLM 观测与日 Token 统计按应用归属落库，`GET /api/v1/admin/apps/common/llm-service/metrics` 支持 `appId` 筛选并在管理后台 LLM 监控页按应用查看，不改变 AINovel 的点数定价与统计口径。

OrangeWrite serves localized story cards from the public story-ideas endpoint using the same versioned delivery config as Admin. Only older clients receive prompt lists in public config. The client version affects response size only, never access control.

## 公共 HTTP 诊断上下文

第一方入口在 body/guard 前解析白名单请求头；保留唯一 server requestId 和可选 clientRequestId，不把无效头用作权限。实际 response finish/close 单次终态日志覆盖认证失败、入口拒绝及 SSE 中断；正常 OPTIONS 明确跳过，健康成功日志节流。记录真实可得 DID、认证 UID、客户端 UID 提示及匹配状态、平台版本和安全错误码。登录/刷新用非凭证的内部 refresh record ID 派生别名，前驱/后继可串联轮转；attempt 只记录派生标识，不记录原值。诊断字段仅用于受保护内部运维。

业务协议内的显式失败（AINovel 加密响应、SSE error/确定的配额终止、LightTick discovery NDJSON error）在协议生成处通过安全原因码标记，终态显示 `business_error`，不读取/解密/记录正文，也不改变 HTTP 200 的既有 wire 合同。遥测代理只记录可得设备元数据；客户端批次提示 UID 不代表认证，诊断头不向 GA4/Sentry 上游转发。
