# Zook Backup

独立工具，代码与 Zook 共仓。业务镜像、npm、Worker、发布脚本均不调用本工具。两端使用同一 Git 版本，Python 3.9+ 标准库。使用独立运行账号。运行配置、主机指纹、密钥、备份、解密文件和日志不得提交。先在隔离环境按本文演练，再批准上线。

## 运行计划（北京时间）

Mac mini 配置中的 physical 有三种模式。在 03 点窗口外不补跑生产全量。服务端 systemd 负责生成物理备份，Mac mini 每 5 分钟检查一次并串行补传，不重复生成。

| 模式 | 全量 | 增量 |
| --- | --- | --- |
| off（默认） | 每天 03:00 逻辑导出 | 不拉取 |
| trial | 每天 03:00 物理全量，05:00 保留原逻辑导出兜底 | 其余整点收集 WAL 和变更文件 |
| active | 每天 03:00 物理全量，周日 05:00 逻辑归档 | 同上 |

切换 physical 只控制接收端和逻辑导出。安装 WAL 服务后，即使接收端离线，服务器仍独立采集。业务部署不操作备份。

1. 执行 ./deploy.sh wal 前确认宿主机 PG14、16 MiB WAL、无外置表空间、local peer、无其他复制槽、无同步备库、配置文件无未加载修改。新建专用无 shell 本地复制角色 zookwal，使用 pg_receivewal 经本机 socket 异步接收。仅在未设置复制槽保留上限时新增 1 GiB 限制并 reload，不重启。限制在检查点生效，超过限制可能断链。安装失败尝试停用本次新增服务、移除新槽并安全撤销新增配置。账号、授权和安装文件需单独复核。
2. 物理全量覆盖整个集群，包括全部角色和密码摘要。pg_basebackup 使用分散检查点，数据复制限速 8 MiB/s，pg_verifybackup 通过后打包。小时任务切换 WAL，仅收齐连续完整段才发布。appRunData 扫描 SHA-256，增量仅复制变动文件，清单记录删除。共享文件与数据库并非原子快照。文件不稳定重试三次后仍保存数据库，标记 filesIncomplete 告警。无首个基线前不切 WAL。
3. 打包进程限一个逻辑核、低调度优先级、空闲 I/O，使用 gzip -6、age。限额不含 PostgreSQL 自己的进程。密文按 16 MiB 分卷传输，无需重复落盘。每卷独立 SSH、SHA-256 校验，整包再次校验。128 KiB/s 单路限速，38 分钟后在卷边界暂停，下次从已写入位置继续。旧逻辑导出保持流式协议，超过 44 分钟会中断，需关注容量。脚本不保留解密私钥。
4. u43 暂存最近两代密文，预算 2 GiB，紧张时优先清理旧代。WAL 暂存到 2 GiB 或磁盘剩余不足 6 GiB 暂停接收，低于 8 GiB 停止采集。遇磁盘或复制槽告警及时检查，缺段不得跳过，修复后重新建立全量。客户端 physical/ 下按代保留最近 7 代（prune 开启时），KEEP 保护整代。先收最新代，再补旧代。
5. ./deploy.sh client 和 ./deploy.sh monitor 更新接收程序和监控。确认接收正常后启用 trial，至少观察 24 小时，在隔离环境实际回放 PG14 并核对订单、权益和附件后才切 active。无自动切换。回退时先恢复 off，再禁用采集定时器并等运行结束，停止接收器，确认仅删除本工具的非活动槽 zook_backup。不可遗留闲置复制槽。卸载程序前撤销授权与专用配置，保留备份。
6. 在离线隔离环境用匹配主版本及支持 tarfile 数据过滤器的 Python 执行下方命令。target 为一批已经完成的 UTC 时间戳。命令验证完整链和基线，生成只用 Unix socket 的演练配置。READY 仅表示已解包，FILES_INCOMPLETE 表示文件快照不完整。启动隔离实例后必须等待 pg_is_in_recovery() 为 false，再验证业务数据和目标时刻，不能只凭可连接判定成功。禁止对生产实例执行恢复。

```bash
PYTHONPATH=. python3 client/recover.py "$physical" "$target" "$identity" "$new_directory"
```

## 逻辑导出数据边界

1. u43 的 PostgreSQL 使用宿主机 Unix socket。按 layout.py 固定顺序运行 pg_dump 自定义格式，覆盖 zook_online、qudaka_online、zanalytics、zook_dev、qudaka_dev，另导出不含密码的角色定义。锁等待 3 秒。新增库和迁移需要复核清单与权限。各库快照独立。
2. 各库导出前后各采一次共享目录中的 feedback，其他 appRunData 文件（含隐藏文件）另存 runtime.tar.gz。缺失 feedback 目录视为异常。运行日志变化可能导致 tar 返回失败，此时保留成功部分并告警。两个时间点不能保证文件和数据库完全一致。禁止向开发环境整包恢复。
3. 每件经 age 公钥流式加密，SSH 输出带长度的密文块及 SHA-256、导出结果。单次约 128 KiB/s 上限。客户端固定接收者指纹，校验状态、退出码、密文落盘摘要后原子改名。部分成功单列 .partial，不刷新整批成功时间。清单明文仅含文件种类、时间、指纹、大小、校验值。哈希用于检错，无法防范攻击者同时篡改文件和清单。
4. 本阶段未覆盖 Redis、数据库外凭据、表空间定义、PITR、异地不可变存储及跨渠道支付补偿。逐项确认恢复依赖。小时备份仍可能丢失两次快照之间的注册与付款关联。

## u43 管理员一次性准备

- Linux 安装匹配服务端的 PostgreSQL 工具、GNU tar、age、Python 到 /usr/bin。以管理员运行 ./install.sh server。只复制程序，不改数据库或系统用户。安装路径及其父目录只允许 root 写入。
- 单独创建系统用户 zookbackup，不授予 sudo。使用本地 peer 认证和同名 PostgreSQL 登录角色，仅授目标库 CONNECT、所需 schema/表/序列/大对象读取及未来新表的默认读取权限。核对 RLS 和角色导出权限。授予 appRunData 全目录只读和遍历权限（含新增文件），验证日志轮转后仍可读取。禁止用业务管理员密钥。
- 在独立加密恢复环境生成 age 身份，离线保管私钥并备份。仅将单行 age 公钥置于 /etc/zook-backup/recipient，root 所有，导出用户只读。接收者指纹取公钥文本去除首尾空白后无换行的 SHA-256 小写十六进制，独立交付给 Mac mini。轮换前保留旧私钥和已演练批次。
- 将 Mac mini 专用 SSH 公钥放在该账号的受管 authorized_keys，限定为以下前缀。禁用该账号其余登录方式，确保公钥文件不可由导出用户修改。服务端固定命令不接受库名、路径、SQL 或接收者参数。

```text
restrict,command="/usr/bin/timeout -k 10s 44m /usr/bin/python3 -Es /opt/zook-backup/export.py" ssh-ed25519 <公钥>
```

## Mac mini

1. ./install.sh client 安装到 ~/.zook/backup。此步不启动任务。安装时使用 Xcode 命令行工具构建独立签名的 ~/Applications/Zook Backup.app。首次启用时在 Mac mini 上允许该应用访问可移动宗卷。用 LaunchAgent 的实际写入验证权限，SSH 手工执行成功不足以证明定时任务可写。卸载后可单独移除这个启动器。准备仅本用户可读的 id_ed25519、通过独立渠道核实的 known_hosts 和 config.json，均放在此目录。SSH 不读取用户别名或代理，host 填直接可达的真实主机名或 IPv4，使用 22 端口。
2. config.json 示例（占位符必须替换）。用 diskutil info /Volumes/SSD 核对 Volume UUID。

```json
{"host":"backup.example.invalid","uuid":"卷 UUID","recipientSha256":"替换为64位小写十六进制","prune":false}
```

3. 执行以下命令。批次名为 UTC。先验证实际恢复，确认日志和正文留存周期符合要求后才启用清理和调度。当前同批归档采用同一留存策略，如日志需更短期限应先拆分策略。

```sh
tool="$HOME/.zook/backup/zook-backup"
"$tool" run
"$tool" status
"$tool" list
"$tool" verify 20260101T000000Z
"$tool" restore 20260101T000000Z --dry-run
```

4. ./install.sh enable 注册独立登录用户 LaunchAgent。登录后及每 5 分钟检查，按上表调度，逻辑导出每个指定窗口只尝试一次，不并发。每次传输前在已核对 UUID 的目标盘上做 12 秒限时写入、落盘、读回测试。SSH 数据流连续 120 秒无字节时中断；物理批次在下一轮 5 分钟调度中按偏移续传，逻辑导出仍限每个指定窗口一次。保留单次 45 分钟总超时。卷不匹配、空间不足 10% 停止，低于 20% 标记告警。掉盘、强制关机后检查 .incoming-*，确认无运行任务后再处理残留。
5. 数据位于 /Volumes/SSD/Development/Backups/u43。prune 开启后按 UTC 保留最新 48 小时桶、30 日桶、12 周桶和 12 月桶的并集，每桶保留最新完整批次。部分批次单独保留每组件及生产库附件组合最近两份。演练通过的最近两批及排障批次手动在批次内创建 KEEP 防删除。关闭清理时必须关注容量。
6. Monitor 的 config.json 加入 "backup": true 才会读取 ~/.zook/backup/status.json。逻辑日备超 26 小时、增量超 105 分钟（传输中宽限到 160 分钟）、物理基线超 27 小时、接收器异常或附件不完整时，沿用连续采样，通过配置的主渠道和邮件通知。单独升级 Monitor 前先合并 Mac mini 现场差异。本机断电时需另设外部心跳。
7. 更新时等待当前作业结束，remove-client 停止调度并移除客户端程序，再按同一版本重装两端、手动验证并 enable。remove-server 卸载程序。另行撤销授权并关闭 Monitor 对应配置。卸载不删数据或密钥。

## 隔离恢复演练

verify 和 restore --dry-run 只核对密文和列出清单。实际恢复必须在独立加密磁盘上的空白 PostgreSQL 中执行，隔离出网、禁用业务 Worker 和外发。不要使用 Sentry 的 Colima 盘。先核对归档来源和版本，恢复 SQL 可能执行任意代码。仅对可信归档操作。示例使用全新的本地测试库，设置 PGHOST 为隔离实例 socket，batch、identity 和 scratch 指向批次、离线密钥和加密临时目录。

```bash
set -euo pipefail
umask 077
createdb drill
age -d -i "$identity" "$batch/zook_online.dump.age" | pg_restore --exit-on-error --no-owner --no-acl -d drill
psql -X -v ON_ERROR_STOP=1 drill -c 'COPY (SELECT storage_path,size_bytes FROM zook_feedback_attachments) TO STDOUT CSV' > "$scratch/refs.csv"
PYTHONPATH=. python3 client/audit.py "$batch" "$identity" "$scratch/refs.csv"
```

比对两个文件包中的引用路径、大小、同名文件内容冲突。数据库未记录摘要时无法证明单份文件内容正确。另核对订单、用户、会员权益、退款、序列和渠道对账。角色 SQL 需单独审阅，实际接管时恢复权限。禁止直接覆盖线上。记录结果后销毁隔离环境。

## 回归

```sh
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=.:client:server python3 -m unittest discover -s tests
tests/integration.sh
tests/physical.sh
node --test ../zook-monitor/*.test.mjs
```

集成测试需要本机 PostgreSQL 工具（含 initdb）、age、age-keygen，使用一次性 Unix socket、模拟订单及附件，不连接线上。

## 从管理 MacBook 远程部署

执行目录为 tools/zook-backup。deploy.sh 使用本机已校验的 u43 主机别名及通过 u43 的 Mac mini 隧道（主机指纹别名 [localhost]:2222）。只打包明确列举的文件。不要把 ~/.zook/recovery/u43 整个目录传到远端。

- 首次部署先准备 age 和专用密钥。管理机 ~/.zook/recovery/u43/recipient 为单行 age 公钥，ssh.pub 为 Mini 专用 Ed25519 公钥，注释为 zook-backup。只分发这两个公开文件。确保服务器已安装 age，已检查库名、public schema、表所有者、本地 peer 配置和目录读权限。
- ./deploy.sh provision 安装程序并创建受限账号，授权五个目标库及现有 public 表所有者的未来表和序列。此步骤使用 sudo，目标为当前 u43。不会配置其他 schema、RLS 或大对象。不要在普通升级中重复执行。
- ./deploy.sh client 安装接收端。按上文准备独立配置，手动执行首批和恢复演练。通过后 ./deploy.sh enable 开启定时任务，./deploy.sh monitor 增量接入现场 Monitor。该操作会重启用户级 Monitor，不会重启业务。遇未知代码结构停止，变更前在 ~/.zook/ops-monitor/pre-backup-probe-* 留档，探针启动失败恢复原文件。
- 后续在无正在运行的导出时 ./deploy.sh server 或 ./deploy.sh client 更新程序，./deploy.sh all 依次更新两端。不会自动重设权限、替换密钥、激活调度或改动 Monitor。./deploy.sh status 检查部署状态和上次运行结果。
