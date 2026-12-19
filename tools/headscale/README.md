# 两台 Mac 的屏幕共享

u43 只运行 Headscale 协调服务。两台 Mac 运行 Tailscale，互相发现后尝试直连。查看端用普通 SSH 把本机临时端口转到 Mac mini 的本机 5900。这个工具独立安装，不随 Zook 发布。

## 哪些限制会生效

| 对象 | 限制 |
| --- | --- |
| Headscale 容器 CPU | 每个调度周期只给半个核的时间，允许周期内短暂突发 |
| 内存 | 192 MiB 硬上限，Swap 为 0，到上限可能被系统终止 |
| 持久数据 | /var/lib/zookhs.ext4 固定占 256 MiB，包含 SQLite 和密钥，扣除文件系统开销后可用量较少 |
| 容器日志 | Docker local 轮转，每份 5 MiB，最多 3 份，约 15 MiB |
| 网络 | 仅向宿主机 127.0.0.1:18088 发布 HTTP，由同机 Caddy 提供 HTTPS，关闭内置 DERP 中继 |
| 设备访问 | 只允许 tag:viewer 发起到 tag:mini 的 TCP 22 连接，仍需 SSH 密钥 |

镜像、系统日志和 Caddy 的开销另计。没有给整台主机或网卡设限。磁盘满时数据库写入会失败，定期看 `verify.sh` 的剩余空间。

[Headscale 使用公共 DERP 列表](https://headscale.net/stable/ref/derp/)。[Tailscale 可能先走公共中继再转为直连](https://tailscale.com/docs/reference/connection-types)，也可能始终无法直连。启动器会检查路径，每 3 秒复查一次，发现中继、掉线或检查失败会关闭隧道。检测有延迟，无法保证第三方中继零流量。启动器不会使用原来的 u43 SSH 跳板。手动连接、旧脚本和其他程序不受启动器约束。

## 首次安装

需要 Linux、systemd、cgroup v2、Docker Engine（systemd 驱动）、Compose v2、Python 3、curl、util-linux 和 e2fsprogs。确认 18088 空闲，/var/lib 有超过 1 GiB 空间，服务器能拉取镜像和公共 DERP 列表。旧版 Docker 还需从外部核对 [localhost 端口隔离](https://docs.docker.com/engine/network/port-publishing/)。

只把本目录复制到服务器临时目录，在该目录选择以下一种方式安装。不要重复安装。安装器只格式化新建的普通文件，遇到已有的部署文件或容器时拒绝覆盖。systemd 负责先挂载再启动，启动或验证失败会尝试停掉新服务并保留数据。不要绕过 systemd 手动启动容器。

### 仅宿主机

```sh
sudo ./install.sh --local-only
curl -fsS http://127.0.0.1:18088/health
sudo /opt/zook-headscale/verify.sh
```

此模式将服务器地址设成回环地址，跳过 Caddy 片段和设备配对。没有外部入口，两台 Mac 还不能通过它互相发现。后续要开放访问，先确定入口方案，改已有的服务器地址并重启 Headscale，保留数据卷和设备身份。

验证脚本会检查挂载来源、内核配额、日志配置、策略、健康接口和中继端点。部分 Docker 版本的容器级 Swap 限制在 systemd 重新加载时会丢失。专用的 `zookhs.slice` 将所有子进程的 Swap 总量限制为 0。验证时同时检查容器归属、上级限额和实际使用量。

### 通过独立 HTTPS 域名接入

1. 选独立的 HTTPS 域名。DNS 直指 u43 会公开源站 IP。先确认可接受这一点或使用支持协议升级的入口，普通 CDN 可能不支持 Tailscale 的握手。参见[反向代理说明](https://headscale.net/stable/ref/integration/reverse-proxy/)。
2. 确认 Caddy 在宿主机运行，把示例域名换成实际域名。

```sh
sudo ./install.sh control.example.com
sudo /opt/zook-headscale/verify.sh
```

3. 脚本只生成 `/opt/zook-headscale/Caddyfile.fragment`。备份现有 Caddy 配置，确认域名未被占用，按现有方式引入这个片段，验证完整配置后再平滑加载。确认原有业务正常，新域名的 `/key?v=113` 返回 200，`/derp`、`/api/v1/node` 和 `/metrics` 均返回 404。不要把整个管理接口开放到公网。

## 两台 Mac 配对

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

查看端和 Mini 使用相同的 macOS 用户名。需要默认 SSH 密钥或已加载密钥的 agent。启动器忽略个人 SSH 跳板配置，沿用查看端已经核实过的 `[localhost]:2222` 主机公钥。缺少记录或指纹变化时先在 Mini 本机独立核对，不要关闭校验。保持 Mini 的远程登录和屏幕共享开启，无需另开公网端口。

在查看端本目录执行 `python3 screen.py`。终端保持打开，用 Ctrl+C 结束隧道。验收时让两台 Mac 使用不同网络，查看 `tailscale status` 是否持续显示 direct，并对比 u43 出口带宽。若显示 relay，检查网络能否使用 UDP。未验证前保留原有应急通道。

## 停用与本地检查

移除新增的 Caddy 片段引用，验证并平滑加载，再执行以下命令。保留数据文件，重新启用可用 `sudo systemctl enable --now zook-headscale.service` 并重新验证。

```sh
sudo systemctl disable --now zook-headscale.service
sudo systemctl stop var-lib-zookhs.mount
```

开发机静态检查和启动器测试无需接入生产网络。

```sh
bash -n install.sh && bash -n verify.sh
shellcheck install.sh verify.sh
docker compose config -q
sed 's/__DOMAIN__/control.example.com/g' Caddyfile.in | caddy validate --adapter caddyfile --config -
python3 -B -m unittest -v test_screen
```
