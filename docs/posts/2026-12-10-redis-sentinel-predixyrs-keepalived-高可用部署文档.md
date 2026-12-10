---
title: Redis-Sentinel-PredixyRS-Keepalived-高可用部署文档
date: 2026-12-10
description: Redis-Sentinel-PredixyRS-Keepalived-高可用部署文档
---
# Redis 7.4.11 + Sentinel + predixy-rs + Keepalived 高可用集群部署手册

&gt; \*\*版本\*\*：2026-12 生产零僵尸终极交付版

&gt; \*\*架构拓扑\*\*：3 节点 Redis 7.4.11 主从 + 3 节点 Sentinel 哨兵 + 2 节点 predixy-rs (Rust 1.0.0) 代理 + 2 节点 Keepalived (VRRP VIP)

&gt; \*\*规划地址（示例内网）\*\*：Redis/Sentinel `192.168.10.11 ~ 13` | 代理/Keepalived `192.168.10.16 ~ 17` | 业务 VIP `192.168.10.15`

&gt; \*\*执行用户\*\*：`root`

---

## 0. 部署前必读：只需替换 3 个占位符

如果现场网络与规划一致，全套配置文件\*\*只需全局替换以下 3 个占位符\*\*即可直接落地：

| 查找占位符 | 替换为 | 格式与安全要求 | 涉及文件 |

| ---------------------------- | ------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |

| `CHANGE_ME_REDIS_PASSWORD` | 后端 Redis 实例密码 | 建议 16 位以上字母+数字组合；\*\*禁止\*\*空格、单/双引号、反斜杠、`#`、`$` | `redis-nodes/*`、`proxy-nodes/predixy/conf/sentinel.conf` |

| `CHANGE_ME_PREDIXY_PASSWORD` | 业务/客户端连接代理密码 | 同上，建议与后端 Redis 密码隔离设置 | `proxy-nodes/predixy/conf/auth.conf`、`proxy-nodes/keepalived/check_predixy.sh` |

| `VRRP1234` | Keepalived VRRP 认证密码 | \*\*必须严格为 8 位\*\*英文字符或数字（Keepalived 协议截断限制） | `proxy-nodes/keepalived/keepalived-master-16.conf`、`keepalived-backup-17.conf` |

### 固定端口与集群标识（非特殊冲突请勿修改）

- \*\*Sentinel 主节点集群名\*\*：`redis-cluster`

- \*\*Redis 数据服务端口\*\*：`16379`

- \*\*Sentinel 哨兵端口\*\*：`26379`

- \*\*predixy-rs 代理端口\*\*：`7617`（业务代码、Navicat 等客户端统一连接 `192.168.10.15:7617`）

- \*\*Keepalived 路由 ID (`virtual_router_id`)\*\*：`51`（同二层网段若存在其他 Keepalived 集群，需改用未占用的 1\~255 整数）

- \*\*业务网卡名称\*\*：`ens18`（部署前请通过 `ip -br a` 核对实际网卡名）

### 交付目录结构一览

\`\`\`text

├── [Redis-Sentinel-PredixyRS-Keepalived-高可用部署文档.md](http://Redis-Sentinel-PredixyRS-Keepalived-高可用部署文档.md)

├── redis-nodes/

│   ├── redis-sentinel-dockercompose.yml   # 10.11/10.12/10.13 合并版 Redis + Sentinel Compose

│   ├── sentinel.conf                      # Sentinel 哨兵配置（需 999:999 可写，运行期会回写）

│   ├── env-master-11.example              # 10.11 初始主节点 .env 模板

│   └── env-slave-12-13.example            # 10.12/10.13 从节点 .env 模板

└── proxy-nodes/

    ├── predixy/

    │   ├── predixy-dockercompose.yml

    │   └── conf/

    │       ├── predixy.conf

    │       ├── auth.conf

    │       ├── sentinel.conf

    │       └── latency.conf

    └── keepalived/

        ├── keepalived-dockercompose.yml

        ├── keepalived-master-16.conf

        ├── keepalived-backup-17.conf

        └── check\_[predixy.sh](http://predixy.sh)

\`\`\`

---

## 1. 总体架构设计与核心原理

### 1.1 高可用拓扑图

\`\`\`text

                  ┌─────────────────────────────────────────┐

                  │      业务应用 / Navicat / 运维客户端      │

                  │       统一连接 VIP: 192.168.10.15:7617   │

                  └────────────────────┬────────────────────┘

                                       │

          ┌────────────────────────────┴────────────────────────────┐

          │                Keepalived (VRRP 单播模式)                │

          │    网卡: ens18 | VRID: 51 | 端到端读写探针: check\_predixy │

          ▼                                                         ▼

┌─────────────────────────────────┐               ┌─────────────────────────────────┐

│    代理主节点: 192.168.10.16     │               │    代理备节点: 192.168.10.17     │

│  Keepalived: BACKUP / 优先级 100 │               │  Keepalived: BACKUP / 优先级 90  │

│  preempt\_delay 60 (防抖动延迟抢占)│               │  nopreempt (故障接管后不主动让出) │

│     predixy-rs:1.0.0 (:7617)    │               │     predixy-rs:1.0.0 (:7617)    │

└────────────────┬────────────────┘               └────────────────┬────────────────┘

                 │                                                 │

                 └────────────────────────┬────────────────────────┘

                                          │ 实时订阅 + 1s 轮询 Sentinel

           ┌──────────────────────────────┼──────────────────────────────┐

           ▼                              ▼                              ▼

┌───────────────────────────┐  ┌───────────────────────────┐  ┌───────────────────────────┐

│   存储节点 1: 192.168.10.11│  │   存储节点 2: 192.168.10.12│  │   存储节点 3: 192.168.10.13│

│ Redis 7.4.11 (:16379) \[主\] │  │ Redis 7.4.11 (:16379) \[从\] │  │ Redis 7.4.11 (:16379) \[从\] │

│ Sentinel 7.4.11 (:26379)  │  │ Sentinel 7.4.11 (:26379)  │  │ Sentinel 7.4.11 (:26379)  │

└───────────────────────────┘  └───────────────────────────┘  └───────────────────────────┘

\`\`\`

### 1.2 架构关键决策说明

1\. \*\*为什么部署 3 个 Sentinel（`quorum = 2`）而非 2 个？\*\*

   - Sentinel 故障转移遵循多数派仲裁原则（`floor(N/2) + 1`）。若只部署 2 个 Sentinel，任意 1 台宕机后仅剩 1 票，无法达到法定仲裁票数（`quorum=2`），会导致自动故障转移彻底失效；若将 `quorum` 降为 1，网络分区时极易引发“双主脑裂”。

   - 部署 \*\*3 个 Sentinel + `quorum 2`\*\*，允许任意 1 台物理机/容器完全宕机，剩余 2 个节点依然能达成多数派共识并秒级完成主从切换。

2\. \*\*为什么采用 `predixy-rs:1.0.0` 全量 Rust 重写版代理？\*\*

   - \*\*内存安全与零僵尸进程\*\*：彻底消除 C++ 遗产代码的内存越界隐患；内置 `--healthcheck` 与 `--check-config` 子命令，容器内无需 shell 或外部探活进程，杜绝僵尸进程堆积。

   - \*\*完整兼容 Redis 7（RESP2 &amp; RESP3）\*\*：穿透识别后端真实版本号（Navicat/RedisInsight 连接代理可直接显示真实版本 `7.4.11`），支持非 0 逻辑库（DB 0 \~ DB 15）及独立 DB 0 故障毫秒级自动恢复。

   - \*\*人类可读中文分类运维日志\*\*：原生输出 `[配置]`、`[哨兵]`、`[后端连接]`、`[启动]`、`[运行状态]`、`[后端故障]`、`[后端恢复]`、`[哨兵切换]` 分类日志，配合 `ProbeSilent true` 屏蔽高频探活刷屏。

3\. \*\*Keepalived 零僵尸硬性架构规范（2026-11-30 故障复盘固化）\*\*

   - \*\*严禁嵌套 `/usr/bin/timeout`\*\*：在精简容器环境（如 BusyBox/Alpine/Slim）中，外层 `/usr/bin/timeout` 被杀死或超时退出时，极易导致子进程失去父进程收割而产生大量 `<defunct>` 僵尸进程（Zombie），最终耗尽容器 `pids_limit` 引发健康检查假死与 VIP 震荡。

   - \*\*双层原生超时隔离\*\*：

     - Keepalived 内部探针：直接配置 `script "/usr/local/bin/check_predixy.sh"` 配合 Keepalived C 语言原生 `timeout 2` 参数；

     - Docker 健康检查：使用 `pidof keepalived >/dev/null && exec /usr/local/bin/check_predixy.sh`（通过 `exec` 替换当前 shell 进程，不派生多余子进程），超时由 Docker 引擎原生 `timeout: 3s` 接管，同时容器内存上限放宽至 `mem_limit: 256m`。

### 1.3 技术栈版本清单

| 组件 | 镜像版本 | 运行用户 | 网络模式 | 核心端口 |

| -------------- | -------------------------------------------- | ------------------------------ | -------- | ------------------------- |

| Redis Server | `redis:7.4.11-alpine` | `999:999` (redis) | `host` | `16379` |

| Redis Sentinel | `redis:7.4.11-alpine` | `999:999` (redis) | `host` | `26379` |

| Predixy 代理 | `predixy-rs:1.0.0-amd64` (ARM64 用 `-arm64`) | `65532:65532` (非 root) | `host` | `7617` (可选指标 `9121`) |

| Keepalived | `osixia/keepalived:2.3.4` | `root` (`NET_ADMIN`/`NET_RAW`) | `host` | VRRP 协议 (IP 协议号 112) |

---

## 2. 系统环境准备与内核调优（5 台节点均需执行）

### 2.1 节点规划与 `/etc/hosts` 配置

建议在 5 台服务器的 `/etc/hosts` 中追加以下解析记录（消除 DNS 依赖，方便日志阅读）：

\`\`\`bash

cat &gt;&gt; /etc/hosts &lt;&lt;'EOF'

192.168.10.11 redis-node-1

192.168.10.12 redis-node-2

192.168.10.13 redis-node-3

192.168.10.15 redis-vip

192.168.10.16 redis-proxy-1

192.168.10.17 redis-proxy-2

EOF

\`\`\`

### 2.2 Linux 内核参数优化

在 \*\*5 台节点\*\*上执行以下配置（解决 Redis RDB/AOF 后台 Fork 内存分配失败、高并发连接队列溢出及网络延迟问题）：

\`\`\`bash

cat &gt; /etc/sysctl.d/99-redis-ha.conf &lt;&lt;'EOF'

# 允许内存过量分配，防止 Redis 执行 BGSAVE / BGREWRITEAOF 时 fork() 失败

vm.overcommit\_memory = 1

# 降低 swap 使用倾向，避免 Redis 内存页被换出导致毫秒级毛刺

vm.swappiness = 1

# 增大全连接队列上限（需大于 Redis tcp-backlog）

net.core.somaxconn = 65535

net.ipv4.tcp\_max\_syn\_backlog = 65535

# 优化 TCP 连接复用与保活探测

net.ipv4.tcp\_tw\_reuse = 1

net.ipv4.tcp\_fin\_timeout = 15

net.ipv4.tcp\_keepalive\_time = 60

net.ipv4.tcp\_keepalive\_intvl = 10

net.ipv4.tcp\_keepalive\_probes = 3

EOF

sysctl --system

\`\`\`

### 2.3 禁用透明大页（THP，仅 10.11\~10.13 Redis 节点执行）

透明大页会导致 Redis 写时复制（COW）产生显著延迟抖动，建议在 `10.11`、`10.12`、`10.13` 禁用：

\`\`\`bash

echo never &gt; /sys/kernel/mm/transparent\_hugepage/enabled || true

echo never &gt; /sys/kernel/mm/transparent\_hugepage/defrag || true

# 写入 rc.local 保证重启生效（若系统无 rc.local 可改用 systemd service）

if \[ -f /etc/rc.local \]; then

  grep -q 'transparent\_hugepage' /etc/rc.local || sed -i '/^exit 0/i echo never &gt; /sys/kernel/mm/transparent\_hugepage/enabled\\necho never &gt; /sys/kernel/mm/transparent\_hugepage/defrag' /etc/rc.local

  chmod +x /etc/rc.local

fi

\`\`\`

### 2.4 检查 Docker 镜像与防火墙放行

确认 5 台节点已导入对应离线镜像：

\`\`\`bash

docker images | grep -E 'redis|predixy-rs|keepalived'

\`\`\`

若宿主机开启了防火墙（`ufw` / `firewalld` / `iptables`）：

- \*\*`10.11 ~ 10.13`\*\*：相互放行 TCP `16379`、`26379`，并对 `10.16`、`10.17` 放行 TCP `16379`、`26379`。

- \*\*`10.16 ~ 10.17`\*\*：对业务网段放行 TCP `7617`；`10.16` 与 `10.17` 之间放行 \*\*VRRP 协议（IP Protocol 112）\*\*。

---

## 3. 存储层部署：合并版 Redis 7.4.11 + Sentinel（10.11 / 10.12 / 10.13）

&gt; \*\*重要权限说明\*\*：`redis-sentinel-dockercompose.yml` 将宿主机 `/usr/local/redis/sentinel` 挂载为 `/etc/redis`（读写）。Sentinel 在运行过程中会自动重写 `sentinel.conf` 以记录发现的从节点与主从切换纪元，因此 `/usr/local/redis/sentinel` 目录及 `sentinel.conf` \*\*必须归属 `999:999` 且保持可写\*\*。

### 3.1 创建目录与下发合并配置（10.11、10.12、10.13 均执行）

将 `redis-nodes/` 中的文件上传至 3 台节点的 `/usr/local/redis/`，并按以下路径放置与授权：

\`\`\`bash

install -d -m 0750 /usr/local/redis

install -d -o 999 -g 999 -m 0750 /usr/local/redis/data

install -d -o 999 -g 999 -m 0750 /usr/local/redis/sentinel

install -d -o 999 -g 999 -m 0750 /usr/local/redis/sentinel-data

# 确认以下文件已就位：

# - /usr/local/redis/redis-sentinel-dockercompose.yml

# - /usr/local/redis/sentinel/sentinel.conf

chown -R 999:999 /usr/local/redis/data /usr/local/redis/sentinel /usr/local/redis/sentinel-data

chmod 0750 /usr/local/redis/sentinel

chmod 0600 /usr/local/redis/sentinel/sentinel.conf

\`\`\`

### 3.2 配置节点角色 `.env` 并启动合并服务（先 10.11 主，后 10.12 / 10.13 从）

`redis-sentinel-dockercompose.yml` 中 `redis-sentinel` 已配置 `depends_on: redis: condition: service_healthy`，每台节点只需放入对应的 `.env` 后执行一条 `docker-compose -f redis-sentinel-dockercompose.yml up -d` 即可按顺序拉起本机 `redis` 和 `redis-sentinel`：

1\. \*\*先在初始主节点 `192.168.10.11` 执行\*\*：

\`\`\`bash

cp /usr/local/redis/env-master-11.example /usr/local/redis/.env

chmod 0600 /usr/local/redis/.env

cd /usr/local/redis

docker-compose -f redis-sentinel-dockercompose.yml config -q

docker-compose -f redis-sentinel-dockercompose.yml up -d

\`\`\`

确认 `10.11` 的 `redis` 与 `redis-sentinel` 均转为 `healthy` 后，再启动从节点。

2\. \*\*再分别在从节点 `192.168.10.12` 和 `192.168.10.13` 执行\*\*：

\`\`\`bash

cp /usr/local/redis/env-slave-12-13.example /usr/local/redis/.env

chmod 0600 /usr/local/redis/.env

cd /usr/local/redis

docker-compose -f redis-sentinel-dockercompose.yml config -q

docker-compose -f redis-sentinel-dockercompose.yml up -d

\`\`\`

### 3.3 验证主从复制与 Sentinel 仲裁状态

在 `10.11` 上验证主从连接数：

\`\`\`bash

docker exec redis redis-cli --no-auth-warning -a 'CHANGE\_ME\_REDIS\_PASSWORD' -p 16379 INFO replication | grep -E 'role|connected\_slaves|slave\[0-9\]'

# 预期输出：role:master 且 connected\_slaves:2

\`\`\`

在任意一台存储节点验证 Sentinel 仲裁与主节点识别：

\`\`\`bash

docker exec redis-sentinel redis-cli -p 26379 SENTINEL get-master-addr-by-name redis-cluster

# 预期输出：192.168.10.11 与 16379

docker exec redis-sentinel redis-cli -p 26379 SENTINEL ckquorum redis-cluster

# 预期输出：OK 3 usable Sentinels. Quorum and failover authorization can be reached

\`\`\`

---

## 4. 代理层部署：predixy-rs:1.0.0（10.16 / 10.17）

`predixy-rs` 容器以非 root 用户 `65532:65532` 运行，且开启了 `read_only: true` 与 `cap_drop: ALL`。宿主机配置目录必须授权给组 `65532` 读取。

### 4.1 创建目录、放置配置并设置权限（10.16、10.17 均执行）

\`\`\`bash

install -d -m 0750 /usr/local/predixy/conf

# 将 proxy-nodes/predixy/ 下的文件放入对应路径：

# - /usr/local/predixy/predixy-dockercompose.yml

# - /usr/local/predixy/conf/predixy.conf

# - /usr/local/predixy/conf/auth.conf

# - /usr/local/predixy/conf/sentinel.conf

# - /usr/local/predixy/conf/latency.conf

chgrp -R 65532 /usr/local/predixy/conf

chmod 0750 /usr/local/predixy/conf

chmod 0640 /usr/local/predixy/conf/\*.conf

\`\`\`

### 4.2 离线配置文件预检（`--check-config`）与启动

在启动服务前，利用 `predixy-rs` 内置的配置校验器进行语法与连通性静态检查（可提前拦截 `BufSize` 单位错误、密码遗漏、缩进语法错误）：

\`\`\`bash

docker run --rm \\

  --user 65532:65532 \\

  -v /usr/local/predixy/conf:/etc/predixy:ro \\

  predixy-rs:1.0.0-amd64 \\

  /usr/local/bin/predixy-rs --check-config /etc/predixy/predixy.conf

\`\`\`

看到配置校验通过后，正式启动代理容器：

\`\`\`bash

cd /usr/local/predixy

docker-compose -f predixy-dockercompose.yml config -q

docker-compose -f predixy-dockercompose.yml up -d

\`\`\`

查看中文分类启动日志，确认已成功发现后端主从节点：

\`\`\`bash

docker logs --tail 50 predixy

# 应看到 \[配置\]、\[哨兵\]、\[后端连接\]、\[启动\] 等中文状态日志，且无异常报错

\`\`\`

---

## 5. 接入高可用部署：Keepalived 零僵尸版（10.16 / 10.17）

### 5.1 下发通用 Compose 与端到端探针脚本（10.16、10.17 均执行）

\`\`\`bash

install -d -m 0700 /usr/local/keepalived

# 将以下文件放入 /usr/local/keepalived/：

# - keepalived-dockercompose.yml

# - check\_[predixy.sh](http://predixy.sh)

# 强制转换为 Linux LF 换行符，防止 Windows 编辑引入 \\r 导致脚本报错

sed -i 's/\\r$//' /usr/local/keepalived/check\_[predixy.sh](http://predixy.sh)

chmod 0700 /usr/local/keepalived/check\_[predixy.sh](http://predixy.sh)

\`\`\`

### 5.2 下发各自角色的 `keepalived.conf`

- \*\*仅在 `192.168.10.16`（主用节点，优先级 100，`preempt_delay 60`）执行\*\*：

\`\`\`bash

cp /usr/local/keepalived/keepalived-master-16.conf /usr/local/keepalived/keepalived.conf

chmod 0600 /usr/local/keepalived/keepalived.conf

\`\`\`

- \*\*仅在 `192.168.10.17`（备用节点，优先级 90，`nopreempt`）执行\*\*：

\`\`\`bash

cp /usr/local/keepalived/keepalived-backup-17.conf /usr/local/keepalived/keepalived.conf

chmod 0600 /usr/local/keepalived/keepalived.conf

\`\`\`

### 5.3 启动 Keepalived（建议先启 10.17 备节点，再启 10.16 主节点）

1\. \*\*在 `10.17` 启动并确认健康\*\*：

\`\`\`bash

cd /usr/local/keepalived

docker-compose -f keepalived-dockercompose.yml config -q

docker-compose -f keepalived-dockercompose.yml up -d

\`\`\`

2\. \*\*在 `10.16` 启动并确认健康\*\*：

\`\`\`bash

cd /usr/local/keepalived

docker-compose -f keepalived-dockercompose.yml config -q

docker-compose -f keepalived-dockercompose.yml up -d

\`\`\`

约 60 秒（`preempt_delay 60`）后，VIP `192.168.10.15` 将自动漂移并稳定绑定在 `192.168.10.16` 的 `ens18` 网卡上。

---

## 6. 交付验收清单（7 项必测）

| 序号 | 验收项 | 执行位置 | 验证命令 | 预期结果 |

| ---- | -------------------- | ----------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |

| 1 | Redis 集群健康 | `10.11`/`10.12`/`10.13` | `docker ps --filter name=redis` | `redis` 与 `redis-sentinel` 均为 `healthy` |

| 2 | 代理与 VIP 容器健康 | `10.16`/`10.17` | `docker ps --filter name='predixy\|keepalived'` | `predixy` 与 `keepalived` 均为 `healthy` |

| 3 | VIP 唯一性检查 | `10.16` 与 `10.17` | `ip -4 addr show dev ens18 \| grep 192.168.10.15` | \*\*仅 `10.16` 存在\*\* `192.168.10.15/24` |

| 4 | VIP 端到端读写 | 任意客户端 | `redis-cli -h 192.168.10.15 -p 7617 -a 'CHANGE_ME_PREDIXY_PASSWORD' --no-auth-warning -n 6 SET ha:check ok EX 30` | 返回 `OK`，`GET ha:check` 返回 `ok` |

| 5 | Navicat 版本穿透识别 | 运维 PC | 使用 Navicat 连接 `192.168.10.15:7617` 或执行 `INFO server` | `redis_version` 显示真实后端版本 \*\*7.4.11\*\* |

| 6 | \*\*零僵尸进程核查\*\* | `10.16` 与 `10.17` | `docker exec keepalived ps -ef` 与 `docker exec predixy ps -ef` | \*\*无任何 `<defunct>` 或 `Z` 状态进程\*\* |

| 7 | VIP 自动漂移与回切 | `10.16` / `10.17` | 在 `10.16` 执行 `docker stop predixy` 观察 VIP 漂移至 `10.17`；再执行 `docker start predixy` | 约 4\~6 秒内 VIP 切至 `10.17`（业务无感）；恢复后 60 秒自动回切 `10.16` |

---

## 7. 日常运维、故障排查与快速回滚手册

### 7.1 常用运维命令（合并版 Compose）

在 `10.11` / `10.12` / `10.13` 上统一维护 Redis 与 Sentinel：

\`\`\`bash

cd /usr/local/redis

# 查看本机 Redis 与 Sentinel 容器状态

docker-compose -f redis-sentinel-dockercompose.yml ps

# 修改配置或 .env 后平滑重建容器

docker-compose -f redis-sentinel-dockercompose.yml config -q

docker-compose -f redis-sentinel-dockercompose.yml up -d

# 查看两类容器实时日志

docker logs --tail 100 -f redis

docker logs --tail 100 -f redis-sentinel

\`\`\`

在 `10.16` / `10.17` 上统一维护 Predixy 与 Keepalived：

\`\`\`bash

# 查看状态与资源占用

docker ps --filter name='predixy|keepalived'

docker stats --no-stream

# 重载配置

cd /usr/local/predixy &amp;&amp; docker-compose -f predixy-dockercompose.yml config -q &amp;&amp; docker-compose -f predixy-dockercompose.yml up -d

cd /usr/local/keepalived &amp;&amp; docker-compose -f keepalived-dockercompose.yml config -q &amp;&amp; docker-compose -f keepalived-dockercompose.yml up -d

\`\`\`

### 7.2 `predixy-rs` 中文分类日志解读

`predixy-rs` 直接输出结构化中文运维日志（`docker logs -f predixy`）：

| 日志标签 | 含义 | 运维关注点 |

| ------------ | ------------------------------------------------------------ | --------------------------------------------------------- |

| `[配置]` | 启动时加载 `predixy.conf`、`auth.conf`、`sentinel.conf` 的参数摘要 | 核对监听端口、工作线程数、读写优先级是否符合预期 |

| `[哨兵]` | 连接 3 个 Sentinel 节点及拓扑轮询结果 | 若出现单台哨兵断连告警，检查对应节点 `26379` 端口与防火墙 |

| `[后端连接]` | 与后端 Redis 建立连接池与版本协商结果 | 确认已识别后端 `7.4.11` 版本并成功认证 |

| `[启动]` | 所有组件就绪、正式对外监听 `7617` | 出现此标签代表代理已具备服务能力 |

| `[运行状态]` | 每 300s（`StatusLogInterval`）打印一次连接数、QPS、后端健康汇总 | 日常巡检核心指标，无需额外工具即可掌握负载 |

| `[后端故障]` | 某台 Redis 连续失败达到 `ServerFailureLimit` 被临时摘除 | 立即检查对应 Redis 节点内存、网络或是否发生主从切换 |

| `[后端恢复]` | 独立 DB 0 探活成功，摘除节点重新加入流量池 | 确认故障节点已自动恢复读写转发 |

| `[哨兵切换]` | 接收到 Sentinel `+switch-master` 广播，实时切换写入主节点 | 业务写入已自动重定向至新主节点，无需重启代理 |

### 7.3 常见故障速查表

| 故障现象 | 排查命令 | 根因与解决措施 |

| ------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |

| \*\*`10.16` 和 `10.17` 均无 VIP\*\* | `docker exec keepalived /usr/local/bin/check_predixy.sh; echo $?` | 返回非 0 说明端到端探针失败。依次排查：① `predixy` 是否 `healthy`；② `check_predixy.sh` 与 `auth.conf` 密码是否一致；③ 后端 Redis/Sentinel 是否正常；④ 网卡名是否为 `ens18` |

| \*\*Keepalived 容器出现僵尸进程或重启\*\* | `docker exec keepalived ps -ef \| grep defunct` | 检查 `keepalived.conf` 与 `keepalived-dockercompose.yml` 是否被人误加了 `/usr/bin/timeout` 包装；确保严格使用原生 `timeout 2` 与 `exec /usr/local/bin/check_predixy.sh` |

| \*\*predixy 启动报错退出\*\* | `docker logs --tail 50 predixy` | 常见原因：① `BufSize` 写了 `8192B` 或 `8k`（`predixy-rs` 要求\*\*纯整数\*\*如 `8192`）；② 宿主机配置目录权限未执行 `chgrp -R 65532` 导致非 root 容器无权读取 |

| \*\*Sentinel 无法选出新主\*\* | `docker exec redis-sentinel redis-cli -p 26379 SENTINEL ckquorum redis-cluster` | 检查是否超过 1 台 Sentinel 宕机，或 `sentinel.conf` 权限不是 `999:999` 导致无法写入纪元状态 |

### 7.4 紧急修改前备份与一键回滚

- \*\*配置快照备份（修改任何配置前必做）\*\*：

\`\`\`bash

TS=$(date +%Y%m%d-%H%M%S)

# 存储节点备份（排除庞大的 data 数据目录）

tar --exclude='data' -czf "/root/backup-redis-${TS}.tar.gz" -C /usr/local redis

# 代理与 Keepalived 节点备份

tar -czf "/root/backup-proxy-${TS}.tar.gz" -C /usr/local predixy keepalived

\`\`\`

- \*\*快速回滚步骤\*\*：

\`\`\`bash

# 1. 存储节点回滚示例（替换 &lt;TIMESTAMP&gt; 为实际备份时间戳）

tar -xzf /root/backup-redis-&lt;TIMESTAMP&gt;.tar.gz -C /usr/local

chown -R 999:999 /usr/local/redis/data /usr/local/redis/sentinel /usr/local/redis/sentinel-data

chmod 0600 /usr/local/redis/sentinel/sentinel.conf

cd /usr/local/redis &amp;&amp; docker-compose -f redis-sentinel-dockercompose.yml up -d --force-recreate

# 2. 代理与 Keepalived 节点回滚示例

tar -xzf /root/backup-proxy-&lt;TIMESTAMP&gt;.tar.gz -C /usr/local

chgrp -R 65532 /usr/local/predixy/conf

chmod 0700 /usr/local/keepalived/check\_[predixy.sh](http://predixy.sh)

cd /usr/local/predixy &amp;&amp; docker-compose -f predixy-dockercompose.yml up -d --force-recreate

cd /usr/local/keepalived &amp;&amp; docker-compose -f keepalived-dockercompose.yml up -d --force-recreate

\`\`\`