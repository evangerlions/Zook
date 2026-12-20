## Zook 运维 CLI

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/ops/sessions` | 使用管理会话创建 operator、feedback 或 monitor 登录凭证 |
| `POST` | `/api/v1/ops/sessions/refresh` | 轮换访问和刷新令牌 |
| `DELETE` | `/api/v1/ops/sessions/current` | 撤销当前 CLI 会话 |
| `DELETE` | `/api/v1/ops/sessions/{sessionId}` | 管理员撤销自己的 CLI 会话 |
| `GET` | `/api/v1/ops/sql` | 数据库连接池连通性及阻塞计数，包括不可用时的 503 |
| `GET` | `/api/v1/ops/feedback` | OrangeWrite 待回复条数、最旧待回复时间及分页的对话状态 |
| `GET` | `/api/v1/ops/llm` | 最近 15 分钟业务模型和审核模型的调用结果 |

运维接口使用 `Authorization: Bearer <accessToken>`。创建会话使用现有管理员 Cookie。刷新令牌只可使用一次；监控角色只能读取三个运维端点或撤销自己的会话。运维管理员调用原有后台接口时，仍按原接口要求完成二级验证。

监控会话在签发或上次成功刷新后 30 天到期。每次成功刷新都会从当时重新计算 30 天。operator 和 feedback 会话在签发后 7 天到期。过期或撤销的会话需要重新登录。

### 反馈运维

CLI 的 `--profile ops` 对应服务端 `feedback`，独立保存会话。它继承 monitor 的三个只读接口和撤销自身会话的权限，额外允许 [橘子写作反馈](admin-api-spec.md) 列表、详情、附件 GET、回复 POST 和状态 PATCH。结单提交 `{"status":"done"}`。其他后台操作一律拒绝。运维令牌不能签发新会话。

`GET /api/v1/ops/feedback` 保留全局汇总。每页最多 500 条，按最近活动时间、ID 倒序排列。`items` 仅包含 id、createdAt、updatedAt、status、needsReply、lastUserMessageAt、lastSupportMessageAt。下一页用 URL 编码的 `cursor=nextCursor`，直至 nextCursor 为 null。没有出现在一页中的反馈不能推断为已处理。
