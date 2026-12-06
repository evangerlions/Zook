## Zook 运维 CLI

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/ops/sessions` | 使用管理会话创建 operator 或 monitor 登录凭证 |
| `POST` | `/api/v1/ops/sessions/refresh` | 轮换访问和刷新令牌 |
| `DELETE` | `/api/v1/ops/sessions/current` | 撤销当前 CLI 会话 |
| `DELETE` | `/api/v1/ops/sessions/{sessionId}` | 管理员撤销自己的 CLI 会话 |
| `GET` | `/api/v1/ops/sql` | 数据库连接池连通性及阻塞计数，包括不可用时的 503 |
| `GET` | `/api/v1/ops/feedback` | OrangeWrite 待回复条数及最旧待回复时间 |
| `GET` | `/api/v1/ops/llm` | 最近 15 分钟业务模型和审核模型的调用结果 |

运维接口使用 `Authorization: Bearer <accessToken>`。创建会话使用现有管理员 Cookie。刷新令牌只可使用一次；监控角色只能读取三个运维端点或撤销自己的会话。运维管理员调用原有后台接口时，仍按原接口要求完成二级验证。
