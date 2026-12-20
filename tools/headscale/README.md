# 两台 Mac 的屏幕共享

u43 只运行 Headscale 协调服务。两台 Mac 运行 Tailscale，互相发现后尝试直连。查看端用普通 SSH 把本机临时端口转到 Mac mini 的本机 5900。这个工具独立安装，不随 Zook 发布。

## 哪些限制会生效

| 对象 | 限制 |
| --- | --- |
| Headscale 容器 CPU | 每个调度周期只给半个核的时间，允许周期内短暂突发 |
| 内存 | 192 MiB 硬上限，Swap 为 0，到上限可能被系统终止 |
| 持久数据 | /var/lib/zookhs.ext4 固定占 256 MiB，包含 SQLite 和密钥，扣除文件系统开销后可用量较少 |
| 容器日志 | Docker local 轮转，每份 5 MiB，最多 3 份，约 15 MiB |
| 网络 | 只绑定宿主机 127.0.0.1:18088，关闭内置 DERP 中继。独立域名模式可另配 Caddy |
| 设备访问 | 只允许 tag:viewer 发起到 tag:mini 的 TCP 22 连接，仍需 SSH 密钥 |

镜像、系统日志和 Caddy 的开销另计。没有给整台主机或网卡设限。磁盘满时数据库写入会失败，定期看 `verify.sh` 的剩余空间。

[Headscale 使用公共 DERP 列表](https://headscale.net/stable/ref/derp/)。[Tailscale 可能先走公共中继再转为直连](https://tailscale.com/docs/reference/connection-types)，也可能始终无法直连。检测和暂停存在延迟，不能保证公共中继零流量。u43 用于启动和配对，屏幕数据不会回退到原来的 u43 SSH 跳板。

## 日常连接

在查看端的任意终端运行一个命令。

```sh
mini-screen
```

保留这个终端窗口。出现系统登录框时在屏幕共享里登录 Mac mini。关闭窗口后，脚本等 10 秒确认连接结束，再清理两端的临时客户端、端口、节点和一次性配对记录。也可按 Ctrl+C 结束。首次打开后如果一直没有连接，最多等 90 秒。

只想确认链路时运行 `mini-screen --check`。它会真实配对，验证 P2P、SSH 主机密钥和屏幕共享协议握手，随后清理，不打开桌面。

### 安装和更新两台 Mac

在查看端的本目录执行 `./install-mac.sh`。两台 Apple Silicon Mac 需有 /opt/homebrew 下的 Homebrew 和系统 Python 3.9 以上，查看端 PATH 包含 `~/.local/bin`。安装器在两端分别校验 Homebrew 下载包的 SHA-256，把客户端和脚本放入 `~/.local/lib/mini-screen`，只在查看端创建 `~/.local/bin/mini-screen` 链接。日常运行不依赖仓库路径，不切换 Tailscale App 的账号，不修改系统网络设置，不安装后台常驻服务。

两端都需要能以 SSH 密钥连接 `u43`。查看端需要现有的 u43 Docker 管理权限，脚本只操作 Headscale 的本次配对。Mac mini 原有的 SSH 反向隧道需在 u43 本机 2222 端口可达。查看端使用当前用户名和已有的 `[localhost]:2222` 主机公钥记录。保持 Mini 的远程登录和屏幕共享开启。主机指纹不符时先独立核对。

### 每次连接的过程

1. 两台 Mac 分别通过 SSH 本地转发访问 u43 上的 Headscale。两端 127.0.0.1:18088 要空闲。每次生成随机设备名和两个独立的一次性配对密钥，未使用的密钥两分钟失效。密钥经标准输入传递，客户端身份仅保存在内存。
2. 查看端只选择本次名字匹配且带 tag:mini 的设备。确认直连后，通过私有客户端启动 SSH 并检查屏幕共享握手。启动时握手失败可再试一次，连接成功后不自动重复打开窗口。
3. 从桌面握手前开始持续探测直连，约每 0.6 秒检查当前路径。直连丢失时暂停本次桌面 SSH 进程，14 秒内同一设备恢复直连则继续。超时、设备地址变化或隧道已经退出时结束，需重新运行命令。SSH 保活间隔 10 秒，可容忍连续 6 次无响应。
4. 如果终端被强制杀死或网络完全断开，自动清理可能不完整。可在 u43 的 /opt/zook-headscale 运行 `sudo docker compose exec -T control headscale nodes list` 核对设备。清理时按本次随机后缀核对，避免影响其他会话。

## 首次安装服务端

需要 Linux、systemd、cgroup v2、Docker Engine（systemd 驱动）、Compose v2、Python 3、curl、util-linux 和 e2fsprogs。确认 18088 空闲，/var/lib 有超过 1 GiB 空间，服务器能拉取镜像和公共 DERP 列表。旧版 Docker 还需从外部核对 [localhost 端口隔离](https://docs.docker.com/engine/network/port-publishing/)。

只把本目录复制到服务器临时目录，在该目录选择以下一种方式安装。不要重复安装。安装器只格式化新建的普通文件，遇到已有的部署文件或容器时拒绝覆盖。systemd 负责先挂载再启动，启动或验证失败会尝试停掉新服务并保留数据。不要绕过 systemd 手动启动容器。

### 仅宿主机

```sh
sudo ./install.sh --local-only
curl -fsS http://127.0.0.1:18088/health
sudo /opt/zook-headscale/verify.sh
```

此模式将服务器地址设成回环地址，跳过 Caddy 片段和设备配对。上面的 mini-screen 通过 SSH 访问该回环地址，不需要公网域名、证书或额外公网端口。

验证脚本会检查挂载来源、内核配额、日志配置、策略、健康接口和中继端点。部分 Docker 版本的容器级 Swap 限制在 systemd 重新加载时会丢失。专用的 `zookhs.slice` 将所有子进程的 Swap 总量限制为 0。验证时同时检查容器归属、上级限额和实际使用量。

### 通过独立 HTTPS 域名接入

1. 选独立的 HTTPS 域名。DNS 直指 u43 会公开源站 IP。先确认可接受这一点或使用支持协议升级的入口，普通 CDN 可能不支持 Tailscale 的握手。参见[反向代理说明](https://headscale.net/stable/ref/integration/reverse-proxy/)。
2. 确认 Caddy 在宿主机运行，把示例域名换成实际域名。

```sh
sudo ./install.sh control.example.com
sudo /opt/zook-headscale/verify.sh
```

3. 脚本只生成 `/opt/zook-headscale/Caddyfile.fragment`。备份现有 Caddy 配置，确认域名未被占用，按现有方式引入这个片段，验证完整配置后再平滑加载。确认原有业务正常，新域名的 `/key?v=113` 返回 200，`/derp`、`/api/v1/node` 和 `/metrics` 均返回 404。不要把整个管理接口开放到公网。

## 可选的独立域名手工配对（mini-screen 不需要）

在服务器上创建一次用户。

```sh
cd /opt/zook-headscale
sudo docker compose exec -T control headscale users create owner
```

按 [macOS 客户端说明](https://headscale.net/stable/usage/connect/apple/)在各自的 Tailscale 客户端添加上面的自定义服务器。一次只处理一台，核对自己设备上出现的注册请求。在服务器上输入该次页面给出的认证 ID，完成后核对名称和设备编号。只批准自己发起的请求。

```sh
read -r AUTH_ID
sudo docker compose exec -T control headscale auth register --auth-id "$AUTH_ID" --user owner
unset AUTH_ID
sudo docker compose exec -T control headscale nodes list
```

两台都完成后，按列表填入查看端和 Mac mini 的编号。只给一台设备分配 `tag:mini`。注册 ID、私钥、数据库都不要放进 Git。

```sh
read -r VIEWER_ID
read -r MINI_ID
sudo docker compose exec -T control headscale nodes tag -i "$VIEWER_ID" -t tag:viewer
sudo docker compose exec -T control headscale nodes tag -i "$MINI_ID" -t tag:mini
sudo docker compose exec -T control headscale nodes list
```

## 停用与本地检查

仅在使用独立域名时，先移除 Caddy 片段引用，验证并平滑加载。关闭服务端时再执行以下命令。保留数据文件，重新启用可用 `sudo systemctl enable --now zook-headscale.service` 并重新验证。

```sh
sudo systemctl disable --now zook-headscale.service
sudo systemctl stop var-lib-zookhs.mount
```

开发机静态检查和启动器测试无需接入生产网络。

```sh
bash -n install.sh && bash -n verify.sh
shellcheck install.sh verify.sh install-mac.sh
docker compose config -q
sed 's/__DOMAIN__/control.example.com/g' Caddyfile.in | caddy validate --adapter caddyfile --config -
python3 -B -m unittest -v test_screen
```
