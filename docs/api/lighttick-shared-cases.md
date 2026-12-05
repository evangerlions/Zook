# LightTick 共享案例

业务合同位于 `api-contracts/openapi/lighttick/api.yaml`。读取、生成和写入需要注册的 LightTick 成员和完整产品范围。案例 API 返回 `Cache-Control: no-store`。写入使用 `Idempotency-Key`，同一键的输入须相同。

## 试点配置

使用 Admin 的 LightTick 版本化配置，在 `admin.delivery_config.settings.casePilotAuthors` 写入获准作者的用户 ID。配置完整范围和至少一名试点作者后，公开配置只返回布尔值 `features.case_catalog`。普通注册成员可以使用审核通过的案例。发布需管理员进入 LightTick Operations 的共享案例审核，通过 `lighttick.cases.moderate` 二次授权，检查完整快照后批准、退回或下架。未设置名单时案例入口默认关闭。

## 版本与权限

- 保存为案例只创建私有草稿。草稿引用原始版本。只有拥有者能读取来源和预览，用户选择共享的方法经过单独编辑和审核。读者只能读取批准的版本。
- 预览摘要和草稿修订号必须共同匹配。批准、退回和下架也绑定精确版本。关闭或撤回会撤销原课文权限；报名者的个人笔记、答案及完成记录留在自己的账户。
- 采用规划只创建待审阅草稿。读者确认后，行动由本人保存到现有计划与「今日」。直接采用最多复制 31 天的日期相对安排，长周期阶段或打卡规则可以查看，并可通过主动引用案例重新生成。
- 规划草案和课程大纲可主动传入 `source_case`。后台重新核对精确版本，只给模型已批准的方法和限定的结构信息。原始提示词、条件记录及生成产物仍保有原有权限，课文与身份不进入参考材料。撤回后的未确认结果会回到待重新选择的状态。带案例的生成在服务端完成。
- 作者填写单独的推荐许可。取得配对评估与实际使用证据前，生成流程通过成员主动选用案例工作。

## 本地验收

`test/integration/lighttick-case-catalog-postgres.test.ts` 使用一次性数据库验证快照权限、同键重放、确认边界、课程进度和两类生成。运行时传入 `LIGHTTICK_TEST_DATABASE_URL`。浏览器双账号验收使用 `scripts/lighttick-rolling-planning-acceptance.ts`，启动时额外传入 `LIGHTTICK_CASE_ACCEPTANCE=1`，对应客户端脚本为 `LightTick-Web/tests/shared-cases.browser.mjs`。
