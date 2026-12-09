---
title: 使用 Docker 部署 MySQL 8.4 InnoDB Cluster 高可用方案（带双 Router 与持久化）
date: 2026-12-09
description: 三节点 MySQL 8.4.11 InnoDB Cluster + 双 MySQL Router 8.4.10 高可用生产实践，涵盖宿主机持久化、容器内置 mysqlsh 建群、故障切换验证、完整宕机恢复与现场踩坑复盘。
tags:
  - MySQL
  - Docker
  - InnoDB Cluster
  - 高可用
  - 运维实战
---

# MySQL 8.4.11 InnoDB Cluster + 双 MySQL Router

三台 MySQL、单主 Group Replication、双 Router、宿主机持久化。按 192.168.10.11–13 的实际环境完整走通，拿到现场只需改 IP、`server_id`、密码和内存。

> `MySQL 8.4.11 LTS` · `Router 8.4.10` · `lower_case_table_names=1` · `容器内置 mysqlsh / mysql`

## 目录

- [0. 这套配置的实测结论](#0-这套配置的实测结论)
- [1. 换一套环境时，只改这几处](#1-换一套环境时只改这几处)
- [2. 部署前准备](#2-部署前准备)
- [3. 三台 MySQL：完整文件，分别照抄](#3-三台-mysql完整文件分别照抄)
- [4. 使用容器内置 MySQL Shell 建立集群](#4-使用容器内置-mysql-shell-建立集群)
- [5. 创建业务库和最小权限账户](#5-创建业务库和最小权限账户)
- [6. 在 10.11、10.12 部署双 MySQL Router](#6-在-10111012-部署双-mysql-router)
- [7. 上线前完整测试，一项都不要省](#7-上线前完整测试一项都不要省)
- [8. 日常运维命令](#8-日常运维命令)
- [9. 现场最容易踩的坑](#9-现场最容易踩的坑)
- [10. 配置参数说明速查](#10-配置参数说明速查)
- [11. 官方参考](#11-官方参考)

---

## 0. 这套配置的实测结论

> [!TIP]
> **已经在三台服务器完整重建并验证：** 三节点均为 MySQL 8.4.11、ONLINE；10.11 为 PRIMARY，10.12/10.13 为 SECONDARY；Router A（10.11）和 Router B（10.12）均 healthy。停止 10.11 主库后 10.13 自动接管，两个 Router 的 6446 都继续写入；10.11 恢复后自动重新加入。停止 Router A 时 Router B 继续写入。

> [!WARNING]
> **2026-09-11 故障复盘：** 本方案的 MySQL、Group Replication 和 Router 基础参数没有发现导致故障的配置错误。实际故障由业务库状态不一致触发：两个 SECONDARY 缺少 PRIMARY 上已有的业务表，应用复制事务时报 `1146 Table ... doesn't exist` 并同时退出复制组；完整宕机恢复时，又发现 10 张业务表没有主键或“全部列非空的唯一键”，被 AdminAPI 拒绝启动。Router 显示“等待 3 个成员”是集群故障后的启动门槛提示，不是网络根因。

| 验证项 | 实际结果 |
| --- | --- |
| 表名大小写 | 三台 `lower_case_table_names=1`，即数据库名、表名查询不区分大小写。 |
| 生产持久性 | `innodb_flush_log_at_trx_commit=1`、`sync_binlog=1`。 |
| 集群 | 本部署模板统一使用集群名 `Cluster`，MYSQL 通信栈，TLS REQUIRED，Single-Primary，状态 OK，可容忍 1 个节点故障。 |
| MySQL Shell / 客户端 | 宿主机无需安装 `mysql-shell` 或 `mysql-client`，统一通过 `docker exec` 调用 MySQL 容器内自带的 `mysqlsh` 与 `mysql`。JavaScript 的 `checkInstanceConfiguration/getCluster` 和 Python 的 `check_instance_configuration/get_cluster` 均已实测可用；按本文全新创建后返回内容应包含 `ok / Cluster / 192.168.10.11:3006 / OK`。 |
| 路由 | 6446 写到 PRIMARY；6447 读到 SECONDARY；向 6447 写入返回只读错误，符合预期。 |
| Router 账户 | Router A/B 的 metadata cache 均为 `user=root`，实际匹配 `root@'%'`；数据库中已删除旧的 `mysql_router*` 自动账户。 |
| TLS | 经两台 Router 的读写连接均协商到 `TLS_AES_256_GCM_SHA384`。 |
| 资源 | MySQL 容器限制 4GiB，现场稳定后单节点约 0.85–0.93GiB；Router 限制 512MiB。 |

> [!WARNING]
> **本次是干净重建。** 加入 10.12/10.13 使用 `recoveryMethod:'clone'`，它会覆盖加入节点原有数据。只适合新节点、空节点或明确允许覆盖的节点；已有业务数据不能照抄清目录和 clone。

---

## 1. 换一套环境时，只改这几处

| 项目 | 本示例 | 怎么改 |
| --- | --- | --- |
| 三个节点 IP | 10.11 / 10.12 / 10.13 | 在三份 `my.cnf`、建群脚本和两份 Router Compose 中全局替换。 |
| `server_id` | 1 / 2 / 3 | 每台唯一，不能重复。 |
| `report_host` | 各自节点 IP | 必须填其他节点能访问到的真实 IP。 |
| 容器名 | `mysql-master` / `mysql-node1` / `mysql-node2` | 可不改；如果改，后续命令一起改。 |
| 密码与账户来源 | root 使用 `%`；示例业务账户使用 `192.168.10.%` | root 的 `%` 适配多网卡和 NAT；业务账户来源可按项目网段修改。密码变更时同步改 Compose、脚本和健康检查。 |
| 内存 | 容器 4G；缓冲池 2G | 本机 16G 且还有其他服务。一般让缓冲池约占 MySQL 容器上限的 50%–60%，不能只看宿主机总内存。 |

> [!TIP]
> **关于大小写参数：** `lower_case_table_names=0` 是 Linux 默认值，表示区分大小写；`1` 才是不区分大小写，并会把库名、表名按小写保存。它必须在空数据目录首次初始化前确定，初始化完成后禁止直接切换。本方案三台全部固定为 `1`。

---

## 2. 部署前准备

### 2.1 节点与端口

| 主机 | MySQL | Router | 用途 |
| --- | --- | --- | --- |
| 192.168.10.11 | 3006 / 33060 | 6446–6450、8443 | 初始 PRIMARY + Router A |
| 192.168.10.12 | 3006 / 33060 | 6446–6450、8443 | SECONDARY + Router B |
| 192.168.10.13 | 3006 / 33060 | 无 | SECONDARY |

节点间放通 TCP 3006、33060；应用到两个 Router 放通 6446（读写）、6447（只读），需要读写分离再放 6450。使用 MYSQL 通信栈后，不需要手工配置示例里的 33061/XCOM seeds。

### 2.2 三台都执行

```bash
docker version
docker-compose version
uname -m
docker image inspect mysql:8.4.11 --format '{{.RepoTags}} {{.Architecture}}'

mkdir -p /usr/local/mysql/data
chown 999:999 /usr/local/mysql/data
chmod 750 /usr/local/mysql/data
```

> [!CAUTION]
> **只有全新部署才允许空目录初始化。** 如果 `/usr/local/mysql/data` 已有文件，先停下确认是不是业务数据。环境变量 `MYSQL_ROOT_PASSWORD`、`MYSQL_ROOT_HOST` 也只在空目录第一次初始化时生效。

---

## 3. 三台 MySQL：完整文件，分别照抄

> [!WARNING]
> **为什么静态文件写 OFF：** 官方镜像第一次初始化会先启动临时 mysqld。如果此时 Group Replication 自动启动，另外两台还没准备好，实例可能进入 `super_read_only`，导致镜像初始化 root 密码失败。这里先写 `loose-group_replication_start_on_boot=OFF`；第 4 章建群时 MySQL Shell 会把运行持久值写成 ON。建群后不需要再改静态文件。

### 3.1 192.168.10.11：`/usr/local/mysql/my.cnf`

```ini
[mysqld]
# 当前节点身份：三台只需改这两项
server_id=1
report_host=192.168.10.11

# 首次初始化必须 OFF；建群后 MySQL Shell 会持久化为 ON
loose-group_replication_start_on_boot=OFF
# 只加载插件；UUID、成员地址、种子、TLS、单主模式由 MySQL Shell 管理
plugin_load_add=group_replication.so

# GTID、二进制日志和并行复制
gtid_mode=ON
enforce_gtid_consistency=ON
log-bin=mysql-bin
log_replica_updates=ON
relay_log_recovery=ON
replica_parallel_workers=8
replica_preserve_commit_order=ON
binlog_expire_logs_seconds=864000

# 端口、目录、名称解析和强制 TLS
port=3006
mysqlx_port=33060
datadir=/var/lib/mysql
log-error=/var/lib/mysql/error.log
lower_case_table_names=1
skip_name_resolve=ON
require_secure_transport=ON

# 字符集、SQL 模式、连接数和慢查询
character-set-server=utf8mb4
collation-server=utf8mb4_0900_ai_ci
default-storage-engine=INNODB
sql_mode='ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ZERO_DATE,NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'
max_allowed_packet=128M
max_connections=200
max_connect_errors=100
slow_query_log=ON
slow_query_log_file=/var/lib/mysql/slow.log
long_query_time=2

# 本机 16GB 且有其他业务；MySQL 容器 4GB，缓冲池 2GB
innodb_buffer_pool_size=2G
innodb_file_per_table=ON
innodb_strict_mode=ON
innodb_read_io_threads=8
innodb_write_io_threads=8
# 生产数据安全：事务日志和 binlog 每次提交都刷盘
innodb_flush_log_at_trx_commit=1
sync_binlog=1
```

### 3.2 192.168.10.12：`/usr/local/mysql/my.cnf`

```ini
[mysqld]
# 当前节点身份：三台只需改这两项
server_id=2
report_host=192.168.10.12

# 首次初始化必须 OFF；建群后 MySQL Shell 会持久化为 ON
loose-group_replication_start_on_boot=OFF
# 只加载插件；UUID、成员地址、种子、TLS、单主模式由 MySQL Shell 管理
plugin_load_add=group_replication.so

# GTID、二进制日志和并行复制
gtid_mode=ON
enforce_gtid_consistency=ON
log-bin=mysql-bin
log_replica_updates=ON
relay_log_recovery=ON
replica_parallel_workers=8
replica_preserve_commit_order=ON
binlog_expire_logs_seconds=864000

# 端口、目录、名称解析和强制 TLS
port=3006
mysqlx_port=33060
datadir=/var/lib/mysql
log-error=/var/lib/mysql/error.log
lower_case_table_names=1
skip_name_resolve=ON
require_secure_transport=ON

# 字符集、SQL 模式、连接数和慢查询
character-set-server=utf8mb4
collation-server=utf8mb4_0900_ai_ci
default-storage-engine=INNODB
sql_mode='ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ZERO_DATE,NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'
max_allowed_packet=128M
max_connections=200
max_connect_errors=100
slow_query_log=ON
slow_query_log_file=/var/lib/mysql/slow.log
long_query_time=2

# 本机 16GB 且有其他业务；MySQL 容器 4GB，缓冲池 2GB
innodb_buffer_pool_size=2G
innodb_file_per_table=ON
innodb_strict_mode=ON
innodb_read_io_threads=8
innodb_write_io_threads=8
# 生产数据安全：事务日志和 binlog 每次提交都刷盘
innodb_flush_log_at_trx_commit=1
sync_binlog=1
```

### 3.3 192.168.10.13：`/usr/local/mysql/my.cnf`

```ini
[mysqld]
# 当前节点身份：三台只需改这两项
server_id=3
report_host=192.168.10.13

# 首次初始化必须 OFF；建群后 MySQL Shell 会持久化为 ON
loose-group_replication_start_on_boot=OFF
# 只加载插件；UUID、成员地址、种子、TLS、单主模式由 MySQL Shell 管理
plugin_load_add=group_replication.so

# GTID、二进制日志和并行复制
gtid_mode=ON
enforce_gtid_consistency=ON
log-bin=mysql-bin
log_replica_updates=ON
relay_log_recovery=ON
replica_parallel_workers=8
replica_preserve_commit_order=ON
binlog_expire_logs_seconds=864000

# 端口、目录、名称解析和强制 TLS
port=3006
mysqlx_port=33060
datadir=/var/lib/mysql
log-error=/var/lib/mysql/error.log
lower_case_table_names=1
skip_name_resolve=ON
require_secure_transport=ON

# 字符集、SQL 模式、连接数和慢查询
character-set-server=utf8mb4
collation-server=utf8mb4_0900_ai_ci
default-storage-engine=INNODB
sql_mode='ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ZERO_DATE,NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'
max_allowed_packet=128M
max_connections=200
max_connect_errors=100
slow_query_log=ON
slow_query_log_file=/var/lib/mysql/slow.log
long_query_time=2

# 本机 16GB 且有其他业务；MySQL 容器 4GB，缓冲池 2GB
innodb_buffer_pool_size=2G
innodb_file_per_table=ON
innodb_strict_mode=ON
innodb_read_io_threads=8
innodb_write_io_threads=8
# 生产数据安全：事务日志和 binlog 每次提交都刷盘
innodb_flush_log_at_trx_commit=1
sync_binlog=1
```

### 3.4 配置文件权限

```bash
# 三台都执行。my.cnf 必须让容器内 uid 999 能读到。
chmod 644 /usr/local/mysql/my.cnf

# 先验证镜像确实能读取配置；三台分别应看到 1 / 2 / 3 和 lower_case=1
docker run --rm \
  -v /usr/local/mysql/my.cnf:/etc/mysql/my.cnf:ro \
  mysql:8.4.11 mysqld --verbose --help 2>/dev/null \
  | grep -E '^(port|server-id|lower-case-table-names)[[:space:]]'
```

### 3.5 10.11：`/usr/local/mysql/mysql-dockercompose.yml`

```yaml
services:
  mysql:
    image: mysql:8.4.11
    container_name: mysql-master
    environment:
      TZ: Asia/Shanghai
      MYSQL_ROOT_PASSWORD: "<YOUR_ROOT_PASSWORD>"
      MYSQL_ROOT_HOST: "%"
    volumes:
      - /usr/local/mysql/my.cnf:/etc/mysql/my.cnf:ro
      - /usr/local/mysql/data:/var/lib/mysql
      - /etc/localtime:/etc/localtime:ro
    network_mode: host
    mem_limit: 4g
    restart: always
    stop_grace_period: 2m
    healthcheck:
      test:
        - CMD-SHELL
        - 'MYSQL_PWD="$${MYSQL_ROOT_PASSWORD}" mysql --protocol=socket -uroot -Nse "SELECT @@port" | grep -qx 3006'
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 90s
```

### 3.6 10.12：`/usr/local/mysql/mysql-dockercompose.yml`

```yaml
services:
  mysql:
    image: mysql:8.4.11
    container_name: mysql-node1
    environment:
      TZ: Asia/Shanghai
      MYSQL_ROOT_PASSWORD: "<YOUR_ROOT_PASSWORD>"
      MYSQL_ROOT_HOST: "%"
    volumes:
      - /usr/local/mysql/my.cnf:/etc/mysql/my.cnf:ro
      - /usr/local/mysql/data:/var/lib/mysql
      - /etc/localtime:/etc/localtime:ro
    network_mode: host
    mem_limit: 4g
    restart: always
    stop_grace_period: 2m
    healthcheck:
      test:
        - CMD-SHELL
        - 'MYSQL_PWD="$${MYSQL_ROOT_PASSWORD}" mysql --protocol=socket -uroot -Nse "SELECT @@port" | grep -qx 3006'
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 90s
```

### 3.7 10.13：`/usr/local/mysql/mysql-dockercompose.yml`

```yaml
services:
  mysql:
    image: mysql:8.4.11
    container_name: mysql-node2
    environment:
      TZ: Asia/Shanghai
      MYSQL_ROOT_PASSWORD: "<YOUR_ROOT_PASSWORD>"
      MYSQL_ROOT_HOST: "%"
    volumes:
      - /usr/local/mysql/my.cnf:/etc/mysql/my.cnf:ro
      - /usr/local/mysql/data:/var/lib/mysql
      - /etc/localtime:/etc/localtime:ro
    network_mode: host
    mem_limit: 4g
    restart: always
    stop_grace_period: 2m
    healthcheck:
      test:
        - CMD-SHELL
        - 'MYSQL_PWD="$${MYSQL_ROOT_PASSWORD}" mysql --protocol=socket -uroot -Nse "SELECT @@port" | grep -qx 3006'
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 90s
```

### 3.8 启动和首次初始化验收

```bash
# 三台都执行
chmod 600 /usr/local/mysql/mysql-dockercompose.yml
cd /usr/local/mysql
docker-compose -f mysql-dockercompose.yml config
docker-compose -f mysql-dockercompose.yml up -d

# 等待 healthy；第一次初始化通常比普通重启慢
watch -n 2 "docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}'"

# 按各自容器名看初始化日志
docker logs --tail 200 mysql-master
# 10.12 用 mysql-node1；10.13 用 mysql-node2
```

正常初始化日志必须出现 `MySQL init process done. Ready for start up.`，容器必须是 `healthy`。健康检查不仅验证密码，还检查实际端口必须是 3006，可防止 `my.cnf` 没加载时默认 3306 也被误判健康。

```bash
# 三台分别替换容器名执行
docker exec -e MYSQL_PWD='<YOUR_ROOT_PASSWORD>' mysql-master \
  mysql -uroot -Nse "
SELECT @@version,@@port,@@server_id,@@report_host,
       @@lower_case_table_names,@@require_secure_transport,
       @@innodb_flush_log_at_trx_commit,@@sync_binlog;"

# 10.11 预期：
# 8.4.11  3006  1  192.168.10.11  1  1  1  1
```

---

## 4. 使用容器内置 MySQL Shell 建立集群

### 4.1 检查容器内自带的 MySQL Shell

```bash
# 无需在宿主机 apt 安装，直接调用 10.11 上 MySQL 容器自带的 mysqlsh
docker exec mysql-master mysqlsh --version
```

当前 MySQL 容器镜像已自带 `mysqlsh` 与 `mysql` 客户端，无需在宿主机配置 APT 源或离线安装 `mysql-shell` / `mysql-client`；下文所有 `mysqlsh` 与 `mysql` 命令均在宿主机通过 `docker exec` 直接调用容器内工具执行。

### 4.2 JavaScript 模式：推荐，直接指定，不依赖默认模式

在 10.11 通过容器进入 MySQL Shell 时直接加 `--js`，这样一定进入 JavaScript 模式，不会因为 MySQL Shell 记住了上次的 SQL 模式而误导现场操作。密码提示出现时输入 `<YOUR_ROOT_PASSWORD>`。

```bash
docker exec -it mysql-master mysqlsh --uri root@192.168.10.11:3006 -p --js
```

登录后提示符中应明确显示 `JS >`，例如：

```text
MySQL  192.168.10.11:3006 ssl  JS >
```

> [!NOTE]
> **退出 MySQL Shell：** 输入单个反斜杠开头的 `\quit`（或简写 `\q`），不要加分号；也可以按 `Ctrl+D`。如果提示符变成 `->`，先按 `Ctrl+C` 取消未完成的输入，再执行 `\quit`。

### 4.3 JavaScript：照顺序一条条执行

```javascript
// 1）检查三台节点；每条如果提示密码，就输入 root 密码
dba.checkInstanceConfiguration('root@192.168.10.11:3006')
dba.checkInstanceConfiguration('root@192.168.10.12:3006')
dba.checkInstanceConfiguration('root@192.168.10.13:3006')

// 2）只在第一次部署时创建集群，只填名称就够了
cluster = dba.createCluster('Cluster')

// 3）把两个新节点加入集群；新空节点固定使用 clone
cluster.addInstance('root@192.168.10.12:3006', {recoveryMethod: 'clone'})
cluster.addInstance('root@192.168.10.13:3006', {recoveryMethod: 'clone'})

// 4）查看最终状态
cluster.status({extended: 1})
```

### 4.4 JavaScript 正常输出示例

检查节点正常时，重点看最后两行：

```text
Validating local MySQL instance listening at port 3006...
Checking instance configuration...
Instance configuration is compatible with InnoDB cluster

The instance '192.168.10.11:3006' is valid for InnoDB Cluster usage.

{
    "status": "ok"
}
```

创建集群成功会看到：

```text
A new InnoDB Cluster will be created on instance
'192.168.10.11:3006'.

Cluster successfully created.
Use Cluster.addInstance() to add MySQL instances.
```

> [!TIP]
> **为什么只填名称就够：** MySQL 8.4 新集群默认使用 MYSQL 通信栈，故障切换一致性默认 `BEFORE_ON_PRIMARY_FAILOVER`，退出动作默认 `OFFLINE_MODE`，自动重新加入默认 3 次。SSL 默认自动判断；本方案三台都启用了 TLS 和 `require_secure_transport=ON`，实际集群状态为 `ssl: REQUIRED`。这些默认值已经符合本方案，不需要重复写一大串参数。

添加节点时会看到 clone、重启和恢复进度。10.12 完成后再执行 10.13：

```text
NOTE: 192.168.10.12:3006 will be cloned from a compatible donor.
Monitoring recovery process of the new cluster member...
Clone based recovery finished.
The instance '192.168.10.12:3006' was successfully added to the cluster.
```

最终状态至少要出现下面这些内容：

```json
{
  "clusterName": "Cluster",
  "defaultReplicaSet": {
    "primary": "192.168.10.11:3006",
    "status": "OK",
    "statusText": "Cluster is ONLINE and can tolerate up to ONE failure.",
    "topology": {
      "192.168.10.11:3006": { "memberRole": "PRIMARY",   "status": "ONLINE" },
      "192.168.10.12:3006": { "memberRole": "SECONDARY", "status": "ONLINE" },
      "192.168.10.13:3006": { "memberRole": "SECONDARY", "status": "ONLINE" }
    }
  }
}
```

> [!CAUTION]
> **clone 会清空并覆盖 10.12、10.13 的原数据。** 这套命令用于全新空节点。三个节点各自初始化后可能带有不同 GTID，所以这里不要改成 incremental。添加 10.12 完成并 ONLINE 后，再添加 10.13。

### 4.5 JavaScript：中断后重新进入，不要再次 createCluster

```bash
docker exec -it mysql-master mysqlsh --uri root@192.168.10.11:3006 -p --js
```

```javascript
// 取得已经存在的集群
cluster = dba.getCluster('Cluster')

// 查看当前做到哪一步
cluster.status({extended: 1})

// 缺哪个节点，只补执行对应的一条
cluster.addInstance('root@192.168.10.12:3006', {recoveryMethod: 'clone'})
cluster.addInstance('root@192.168.10.13:3006', {recoveryMethod: 'clone'})
```

> [!WARNING]
> 如果状态里已经存在 10.12 或 193，就不要重复执行对应的 `addInstance`。如果三台都 ONLINE，只执行 `cluster.status()` 查看即可。

### 4.6 Python 模式：同一套操作的简单写法

Python 模式与 JavaScript 做的是同一件事，只是方法名改成下划线形式：`create_cluster`、`add_instance`、`get_cluster`。实际环境已验证这些方法可用。

```bash
docker exec -it mysql-master mysqlsh --py --uri root@192.168.10.11:3006 -p
```

```python
# 进入后提示符类似：
# MySQL  192.168.10.11:3006 ssl  Py >

# 1）检查三台
dba.check_instance_configuration('root@192.168.10.11:3006')
dba.check_instance_configuration('root@192.168.10.12:3006')
dba.check_instance_configuration('root@192.168.10.13:3006')

# 2）第一次创建集群，只填名称
cluster = dba.create_cluster('Cluster')

# 3）添加两个新空节点
cluster.add_instance('root@192.168.10.12:3006', {'recoveryMethod': 'clone'})
cluster.add_instance('root@192.168.10.13:3006', {'recoveryMethod': 'clone'})

# 4）查看状态
cluster.status({'extended': 1})
```

Python 模式快速查看现有集群：

```bash
docker exec -it mysql-master mysqlsh --py --uri root@192.168.10.11:3006 -p
```

```python
cluster = dba.get_cluster('Cluster')
s = cluster.status()
print(s['clusterName'])
print(s['defaultReplicaSet']['primary'])
print(s['defaultReplicaSet']['status'])
```

```text
Cluster
192.168.10.11:3006
OK
```

### 4.7 退出 MySQL Shell

```text
\quit

# 也可以使用：
\exit
```

> [!NOTE]
> **不需要手写 UUID、seeds、local_address、33061：** MySQL Shell 会自动生成并持久化 group UUID、成员地址、seeds、TLS 和单主模式。本方案使用 MYSQL 通信栈，由 AdminAPI 管理这些内部参数。

### 4.8 验证自动启动持久化

```bash
# 三台分别替换容器名
docker exec -e MYSQL_PWD='<YOUR_ROOT_PASSWORD>' mysql-master \
  mysql -uroot -Nse "
SELECT @@group_replication_start_on_boot,
       @@group_replication_communication_stack,
       @@group_replication_ssl_mode,
       @@group_replication_consistency;"

# 预期：1  MYSQL  REQUIRED  BEFORE_ON_PRIMARY_FAILOVER
```

静态 `my.cnf` 仍显示 OFF 是正常的；Shell 已把 ON 写入数据目录的 `mysqld-auto.cnf`，持久化值后加载并生效。不要手工编辑这个 JSON 文件。

### 4.9 接入已有业务库：导入前后都必须检查

> [!CAUTION]
> **本章前面的步骤只证明“空集群”可用，不等于已有业务库可直接进入 Group Replication。** 所有需要在组内复制的 InnoDB 表都必须有 PRIMARY KEY，或者有一个所有列均为 NOT NULL 的 UNIQUE KEY；普通的可空唯一索引不满足要求。即使当前是空表或暂时只读，也应在进集群前完成整改，否则 AdminAPI 检查或完整宕机恢复仍可能被阻塞。`dba.checkInstanceConfiguration()` 必须在业务结构和数据导入后再执行一次。

#### 4.9.1 推荐的首次迁移顺序

1. 只在计划作为种子的第一台实例上导入完整业务结构和数据，暂不创建集群。
2. 扫描并修复无主键、非 InnoDB、重复键、空键等不符合 Group Replication 要求的表。
3. 对种子实例重新执行 `dba.checkInstanceConfiguration()`，必须得到 `status: ok`。
4. 在种子实例创建集群，再用 `recoveryMethod:'clone'` 依次加入另外两台。这样 Clone 会把已经验收过的完整数据复制过去。
5. 三台 ONLINE 后再部署 Router、开放业务流量，并完成第 7 章测试。

#### 4.9.2 扫描没有主键等价物的 InnoDB 表

```sql
SELECT t.table_schema, t.table_name
FROM information_schema.tables AS t
LEFT JOIN (
  SELECT table_schema, table_name, index_name
  FROM information_schema.statistics
  WHERE non_unique = 0
  GROUP BY table_schema, table_name, index_name
  HAVING SUM(nullable = 'YES') = 0
) AS k
  ON k.table_schema = t.table_schema
 AND k.table_name = t.table_name
WHERE t.table_type = 'BASE TABLE'
  AND t.engine = 'InnoDB'
  AND t.table_schema NOT IN (
    'information_schema', 'mysql', 'performance_schema', 'sys',
    'mysql_innodb_cluster_metadata'
  )
  AND k.index_name IS NULL
ORDER BY t.table_schema, t.table_name;
```

查询结果必须为空。若业务模型已有明确的 ID，应优先把该列设为主键；纯关联表可按项目规范增加独立自增 ID，是否额外保留业务唯一键由业务语义决定。修改前先检查 NULL、重复值和表大小并备份。

#### 4.9.3 集群建好后再导入时的额外约束

```bash
# 导入前检查 SQL 文件；发现 sql_log_bin=0 时不能直接灌入在线集群
grep -nEi 'sql_log_bin|GTID_PURGED' /path/to/business.sql
```

```sql
-- 导入会话必须确认二进制日志开启
SELECT @@session.sql_log_bin;
```

```javascript
// 导入结束后重新检查 PRIMARY
dba.checkInstanceConfiguration('root@192.168.10.11:3006')
```

> [!WARNING]
> **不要只把文件或数据目录放到 PRIMARY。** 如果导入会话设置了 `sql_log_bin=0`、工具使用了 `skipBinlog`，或者绕过 SQL 直接复制文件，DDL 和数据不会通过 Group Replication 到达 SECONDARY。对首次迁移，优先使用“先导入种子、校验、再建群并 Clone”的顺序；如果已经发生成员缺表，不要反复尝试 incremental，应选定数据最完整的实例后重新 Clone 其他成员。

---

## 5. 创建业务库和最小权限账户

本章业务账户是给应用程序使用的可选示例，不是 Router 账户。按当前要求，Router 引导、运行和健康检查全部使用 root；是否创建 `app_rw` / `app_ro` 不影响 Router 启动。

### 5.1 `/usr/local/mysql/create-users.sql`

```sql
CREATE DATABASE IF NOT EXISTS app_db
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE USER IF NOT EXISTS 'app_rw'@'192.168.10.%'
  IDENTIFIED WITH caching_sha2_password BY '<YOUR_APP_RW_PASSWORD>'
  REQUIRE SSL;
ALTER USER 'app_rw'@'192.168.10.%'
  IDENTIFIED WITH caching_sha2_password BY '<YOUR_APP_RW_PASSWORD>'
  REQUIRE SSL;
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX,
      CREATE VIEW, SHOW VIEW, TRIGGER, EXECUTE
  ON app_db.* TO 'app_rw'@'192.168.10.%';

CREATE USER IF NOT EXISTS 'app_ro'@'192.168.10.%'
  IDENTIFIED WITH caching_sha2_password BY '<YOUR_APP_RO_PASSWORD>'
  REQUIRE SSL;
ALTER USER 'app_ro'@'192.168.10.%'
  IDENTIFIED WITH caching_sha2_password BY '<YOUR_APP_RO_PASSWORD>'
  REQUIRE SSL;
GRANT SELECT, SHOW VIEW, EXECUTE
  ON app_db.* TO 'app_ro'@'192.168.10.%';

CREATE TABLE IF NOT EXISTS app_db.cluster_smoke (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  note VARCHAR(200) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB;
FLUSH PRIVILEGES;
```

```bash
# 在 10.11 执行
docker exec -i -e MYSQL_PWD='<YOUR_ROOT_PASSWORD>' mysql-master \
  mysql -uroot < /usr/local/mysql/create-users.sql
```

---

## 6. 在 10.11、10.12 部署双 MySQL Router

> [!NOTE]
> **镜像选择：** 使用实际验证过的固定版本 `container-registry.oracle.com/mysql/community-router:8.4.10`，不使用 `latest`，避免现场镜像漂移。当前三台主机为 x86_64，镜像架构为 amd64。若现场是 ARM，先用 `docker manifest inspect` 确认 arm64 清单；没有时不能强行套用本包。

### 6.1 两台都准备宿主机目录

```bash
mkdir -p /usr/local/mysqlrouter/data
chown 999:999 /usr/local/mysqlrouter/data
chmod 700 /usr/local/mysqlrouter/data
```

Router 生成的 `mysqlrouter.conf`、keyring、`state.json`、证书和运行目录都持久化到宿主机，排查时直接查看，不使用匿名 Volume。10.11 和 10.12 必须各自生成，不能互相复制 keyring。

### 6.2 Router A（10.11）：`/usr/local/mysqlrouter/compose.yaml`

```yaml
services:
  mysql-router:
    image: container-registry.oracle.com/mysql/community-router:8.4.10
    container_name: mysql-router
    user: root
    environment:
      MYSQL_HOST: "192.168.10.11"
      MYSQL_PORT: "3006"
      MYSQL_USER: "root"
      MYSQL_PASSWORD: "<YOUR_ROOT_PASSWORD>"
      MYSQL_INNODB_CLUSTER_MEMBERS: "3"
      # 0 = 引导和运行都复用 root，不创建 mysql_router* 内部账户
      MYSQL_CREATE_ROUTER_USER: "0"
      MYSQL_ROUTER_BOOTSTRAP_EXTRA_OPTIONS: "--conf-use-gr-notifications"
    volumes:
      - /usr/local/mysqlrouter/data:/tmp/mysqlrouter
      - /etc/localtime:/etc/localtime:ro
    network_mode: host
    mem_limit: 512m
    restart: always
    healthcheck:
      test:
        - CMD-SHELL
        - 'MYSQL_PWD="<YOUR_ROOT_PASSWORD>" mysql --connect-timeout=3 --ssl-mode=REQUIRED -h127.0.0.1 -P6446 -uroot -Nse "SELECT 1" | grep -qx 1'
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 60s
```

### 6.3 Router B（10.12）：`/usr/local/mysqlrouter/compose.yaml`

```yaml
services:
  mysql-router:
    image: container-registry.oracle.com/mysql/community-router:8.4.10
    container_name: mysql-router
    user: root
    environment:
      MYSQL_HOST: "192.168.10.12"
      MYSQL_PORT: "3006"
      MYSQL_USER: "root"
      MYSQL_PASSWORD: "<YOUR_ROOT_PASSWORD>"
      MYSQL_INNODB_CLUSTER_MEMBERS: "3"
      # 0 = 引导和运行都复用 root，不创建 mysql_router* 内部账户
      MYSQL_CREATE_ROUTER_USER: "0"
      MYSQL_ROUTER_BOOTSTRAP_EXTRA_OPTIONS: "--conf-use-gr-notifications"
    volumes:
      - /usr/local/mysqlrouter/data:/tmp/mysqlrouter
      - /etc/localtime:/etc/localtime:ro
    network_mode: host
    mem_limit: 512m
    restart: always
    healthcheck:
      test:
        - CMD-SHELL
        - 'MYSQL_PWD="<YOUR_ROOT_PASSWORD>" mysql --connect-timeout=3 --ssl-mode=REQUIRED -h127.0.0.1 -P6446 -uroot -Nse "SELECT 1" | grep -qx 1'
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 60s
```

### 6.4 两台分别启动

```bash
chmod 600 /usr/local/mysqlrouter/compose.yaml
cd /usr/local/mysqlrouter
docker-compose -f compose.yaml config
docker-compose -f compose.yaml up -d
docker ps --filter name='^/mysql-router$'
docker logs --tail 200 mysql-router
ss -lntp | grep -E ':(6446|6447|6448|6449|6450|8443)\b'
```

| 端口 | 用途 |
| --- | --- |
| 6446 | Classic 读写，始终路由到当前 PRIMARY。 |
| 6447 | Classic 只读，路由到 SECONDARY。 |
| 6448 / 6449 | X Protocol 读写 / 只读。 |
| 6450 | Classic 读写分离端口。 |
| 8443 | Router REST 管理端口；没有接入监控时不要向业务网开放。 |

> [!WARNING]
> **`MYSQL_INNODB_CLUSTER_MEMBERS=3` 是 Router 容器启动/引导门槛，不是 Group Replication 的仲裁参数。** 只要设置了 3，Router 容器每次走镜像入口脚本时都会等待 3 个集群成员在线；即使目标 MySQL 的 3006 端口可达，成员不足时也会反复显示 `Waiting for 3 cluster instances`。遇到该提示先检查和恢复集群，不要按网络不通处理。若业务要求 Router 在降级为 1–2 个成员时也能重新启动，应把“首次 bootstrap”和“使用已持久化配置运行”拆成独立流程，并单独验证后再上线。

> [!WARNING]
> **Router 按要求全程使用 root：** `MYSQL_CREATE_ROUTER_USER=0` 会让镜像以 root 完成引导，并把 root 作为 metadata cache 的运行账户，不再自动创建 `mysql_router*`。密码直接写进 Compose，因此文件必须保持 `600 root:root`；这种方式简单，但 Router 长期持有数据库最高权限。

---

## 7. 上线前完整测试，一项都不要省

本章所有测试命令均通过 `docker exec` 调用 MySQL 容器内自带的 `mysqlsh` / `mysql`，宿主机无需额外安装客户端。

### 7.1 查看集群

```bash
# 在 10.11 执行
docker exec -it mysql-master mysqlsh --js --uri root@192.168.10.11:3006 -p \
  -e "var c=dba.getCluster('Cluster'); print(JSON.stringify(c.status({extended:1}),null,2));"
```

必须是三台 ONLINE、状态 OK、Single-Primary。不能在 `RECOVERING` 或缺节点时宣告完成。

### 7.2 两个 Router 的读写和 TLS

```bash
# 在 10.11 执行：Router A 写入
docker exec -e MYSQL_PWD='<YOUR_APP_RW_PASSWORD>' mysql-master \
  mysql --ssl-mode=REQUIRED -h192.168.10.11 -P6446 -uapp_rw \
  -e "INSERT INTO app_db.cluster_smoke(note) VALUES('router-a-write');
      SELECT @@hostname,@@read_only;
      SHOW STATUS LIKE 'Ssl_cipher';"

# 在 10.11 执行：Router B 写入
docker exec -e MYSQL_PWD='<YOUR_APP_RW_PASSWORD>' mysql-master \
  mysql --ssl-mode=REQUIRED -h192.168.10.12 -P6446 -uapp_rw \
  -e "INSERT INTO app_db.cluster_smoke(note) VALUES('router-b-write');
      SELECT @@hostname,@@read_only;
      SHOW STATUS LIKE 'Ssl_cipher';"

# 在 10.11 执行：两个只读入口查询
docker exec -e MYSQL_PWD='<YOUR_APP_RO_PASSWORD>' mysql-master \
  mysql --ssl-mode=REQUIRED -h192.168.10.11 -P6447 -uapp_ro \
  -e "SELECT @@hostname,@@read_only; SELECT * FROM app_db.cluster_smoke;"
docker exec -e MYSQL_PWD='<YOUR_APP_RO_PASSWORD>' mysql-master \
  mysql --ssl-mode=REQUIRED -h192.168.10.12 -P6447 -uapp_ro \
  -e "SELECT @@hostname,@@read_only; SELECT * FROM app_db.cluster_smoke;"
```

6446 返回的 `@@read_only` 必须是 0；6447 必须是 1。两个 Router 都应能查询到相同数据。

### 7.3 证明只读端口不能写

```bash
# 在 10.11 执行
docker exec -e MYSQL_PWD='<YOUR_APP_RW_PASSWORD>' mysql-master \
  mysql --ssl-mode=REQUIRED -h192.168.10.11 -P6447 -uapp_rw \
  -e "INSERT INTO app_db.cluster_smoke(note) VALUES('must-fail');"

# 预期：ERROR 1290，server is running with --read-only
```

### 7.4 主库故障自动切换

```bash
# 1）在 10.11 停初始主库
docker stop -t 120 mysql-master

# 2）在 10.12 通过容器内 mysqlsh 查看，新 PRIMARY 应在 10.12 或 193
docker exec -it mysql-node1 mysqlsh --js --uri root@192.168.10.12:3006 -p \
  -e "var c=dba.getCluster('Cluster'); print(JSON.stringify(c.status(),null,2));"

# 3）在 10.12 通过容器内 mysql 客户端验证：两个 Router 都必须还能写
docker exec -e MYSQL_PWD='<YOUR_APP_RW_PASSWORD>' mysql-node1 \
  mysql --ssl-mode=REQUIRED -h192.168.10.11 -P6446 -uapp_rw \
  -e "INSERT INTO app_db.cluster_smoke(note) VALUES('write-after-primary-down');
      SELECT @@hostname,@@read_only;"
docker exec -e MYSQL_PWD='<YOUR_APP_RW_PASSWORD>' mysql-node1 \
  mysql --ssl-mode=REQUIRED -h192.168.10.12 -P6446 -uapp_rw \
  -e "INSERT INTO app_db.cluster_smoke(note) VALUES('write-via-router-b');
      SELECT @@hostname,@@read_only;"

# 4）在 10.11 恢复主库，等待它自动回到 ONLINE
docker start mysql-master

# 5）如需把 10.11 切回 PRIMARY（在 10.12 执行，或 10.11 恢复后在 10.11 用 mysql-master 执行）
docker exec -it mysql-node1 mysqlsh --js --uri root@192.168.10.12:3006 -p \
  -e "var c=dba.getCluster('Cluster'); c.setPrimaryInstance('192.168.10.11:3006');"
```

### 7.5 Router 自身故障

```bash
# 10.11 停 Router A
docker stop -t 15 mysql-router

# 在 10.11 通过容器内 mysql 客户端改连 Router B，仍需成功
docker exec -e MYSQL_PWD='<YOUR_APP_RW_PASSWORD>' mysql-master \
  mysql --ssl-mode=REQUIRED -h192.168.10.12 -P6446 -uapp_rw \
  -e "INSERT INTO app_db.cluster_smoke(note) VALUES('router-a-down');"

# 恢复 Router A
docker start mysql-router
docker ps --filter name='^/mysql-router$'
```

> [!TIP]
> **本环境的实际结果：** 10.11 主库停止后 10.13 自动成为 PRIMARY，Router A/B 都继续写到 10.13；10.11 启动后自动 ONLINE。Router A 单独停止期间，Router B 写入成功。最后已把 10.11 切回 PRIMARY。

---

## 8. 日常运维命令

- **容器状态**

```bash
docker ps
docker stats --no-stream
```

- **MySQL 日志**

```bash
tail -f /usr/local/mysql/data/error.log
tail -f /usr/local/mysql/data/slow.log
```

- **Router 日志**

```bash
docker logs -f mysql-router
ls -la /usr/local/mysqlrouter/data
```

- **集群状态**

```bash
docker exec -it mysql-master mysqlsh --js \
  --uri root@192.168.10.11:3006 -p \
  -e "dba.getCluster().status()"
```

### 8.1 滚动重启顺序

1. 先确认三台 ONLINE、集群 OK。
2. 先重启一个 SECONDARY，等它重新 ONLINE。
3. 再重启另一个 SECONDARY，等它重新 ONLINE。
4. 最后重启 PRIMARY；期间会自动选新 PRIMARY。
5. 每一步只操作一台，未恢复 ONLINE 不进入下一步。

> [!CAUTION]
> **只剩 1 个 ONLINE 成员时，不得重建或重启最后一个成员。** `docker-compose up -d` 在 Compose 内容、容器参数或镜像发生变化时可能显示 `Recreate`，它不是无影响的“刷新配置”。每次操作前先看 `cluster.status()`，确认本次停止一个节点后仍有多数派。

### 8.2 完整宕机恢复与不一致成员重建

```bash
docker exec -it mysql-master mysqlsh --uri root@192.168.10.11:3006 -p --js
```

```javascript
// 1）只验证，不做修改；三台 MySQL 进程应先处于可连接状态
dba.rebootClusterFromCompleteOutage('Cluster', {dryRun: true})

// 2）dryRun 确认 GTID、成员可达性和候选种子没有问题后再执行
var cluster = dba.rebootClusterFromCompleteOutage('Cluster')
cluster.status({extended: 1})
```

> [!WARNING]
> **不得默认使用 `force:true`。** 它可能忽略不可达成员或较新的 GTID，造成事务丢失。若恢复时提示业务表无主键，先备份并修复表结构，再重新执行检查；`dba.configureInstance()` 不会替业务表自动设计主键。

如果 PRIMARY 已 ONLINE，而旧 SECONDARY 因缺表或数据不一致无法增量加入，先留存日志，再逐台移除并用 Clone 重建；不得两台同时操作：

```javascript
// 示例：先重建 10.12，确认 ONLINE 后再重建 10.13
cluster.removeInstance('root@192.168.10.12:3006', {force: true})
cluster.addInstance('root@192.168.10.12:3006', {
  recoveryMethod: 'clone', recoveryProgress: 2
})
cluster.status({extended: 1})
```

> [!WARNING]
> **Clone 前若报 `1290 --super-read-only`：** 说明旧成员还保留了只读保护，AdminAPI 无法重建恢复账户。必须先确认该节点已经从集群移除、业务不会直连它，再直连该节点执行 `SET GLOBAL super_read_only=OFF;`，随后立即重新执行 `addInstance(...,{recoveryMethod:'clone'})`。不要在仍属于集群且可能对外服务的 SECONDARY 上为图省事关闭该保护。

Clone 会完全覆盖接收节点的数据。正常输出应包含 `DROP DATA: Completed`、传输 100%、`Stage RESTART: Completed` 和成功加入；如果容器未自动回来，在对应宿主机检查容器状态并手工 `docker start`，然后继续等待。

### 8.3 应用连接示例

```text
# JDBC 读写：驱动自行在两个 Router 之间 failover
jdbc:mysql://192.168.10.11:6446,192.168.10.12:6446/app_db?sslMode=REQUIRED&failOverReadOnly=false

# JDBC 只读
jdbc:mysql://192.168.10.11:6447,192.168.10.12:6447/app_db?sslMode=REQUIRED
```

连接池必须把两个 Router 都写进去，或在两个 Router 前放 VIP/LB。只部署双 Router、但业务只配置 10.11 一个地址，10.11 整机故障时仍然无法自动切到 10.12。

### 8.4 Navicat 连接 Router 与 SSL/TLS

| 用途 | 主机 | 端口 | 账户 |
| --- | --- | --- | --- |
| 读写入口 | 192.168.10.11 或 192.168.10.12 | 6446 | `root` / `<YOUR_ROOT_PASSWORD>` |
| 只读入口 | 192.168.10.11 或 192.168.10.12 | 6447 | `root` / `<YOUR_ROOT_PASSWORD>` |

> [!TIP]
> **Navicat 不勾 SSL 也能连接属于正常现象：** MySQL Router 8.4 引导后的默认值是 `client_ssl_mode=PREFERRED` 和 `server_ssl_mode=AS_CLIENT`。`PREFERRED` 表示客户端愿意使用 TLS 时就加密，同时也允许客户端不切换到 TLS；`AS_CLIENT` 表示 Router 到 MySQL Server 的连接跟随客户端连接是否加密。因此，连接成功与否、是否显式勾选 Navicat 的 SSL 选项，不能单独用来判断这条连接是否使用了 TLS。

较新的 MySQL 客户端或 Navicat 驱动即使没有手工填写 CA、客户端证书，也可能按默认的 `PREFERRED` 自动协商 TLS；旧版本 Router 在 8.0.23 之前默认使用 `PASSTHROUGH`，再叠加旧客户端行为，就可能出现“不勾 SSL 无法连接”的情况。这是版本和 TLS 协商方式的差异，不影响 Router 的读写路由或主库自动切换。

> [!WARNING]
> **生产建议不变：** 命令行继续显式使用 `--ssl-mode=REQUIRED`，JDBC 继续使用 `sslMode=REQUIRED`。Navicat 能正常连接即可；跨不可信网络时应在 Navicat 中明确启用 SSL/TLS，并进一步配置可信 CA。Router 8.4 TLS 默认行为详见 [MySQL Router 8.4 官方文档](https://dev.mysql.com/doc/mysql-router/8.4/en/mysql-router-configuration-tls.html)。

---

## 9. 现场最容易踩的坑

| 现象 | 真正原因 | 处理 |
| --- | --- | --- |
| 第一次启动 root 密码设置失败、出现 `super_read_only` | 初始化期间就让 Group Replication 自动启动 | 空目录初始化时静态 `start_on_boot=OFF`；建群交给 Shell 持久化 ON。 |
| 容器 healthy，但实际端口是 3306、大小写为 0 | `my.cnf` 权限过严，uid 999 读不到；旧健康检查没检查端口 | `chmod 644 my.cnf`；使用本文同时验证密码和 `@@port=3006` 的健康检查。 |
| 改成 `lower_case_table_names=1` 后启动报错 | 数据目录最初按 0 初始化 | 有数据先做迁移方案；只有确认空节点才清空重新初始化。不能直接切参数。 |
| `MYSQL_ROOT_HOST` 改了仍不能远程 root | 环境变量只在空数据目录首次初始化执行 | 查询 `mysql.user`；已有实例用 SQL 创建/修改账户。 |
| `addInstance` 报 errant GTIDs / incremental 不兼容 | 三个新节点各自初始化产生了不同 GTID | 确认加入节点可覆盖后使用 `recoveryMethod:'clone'`。 |
| `my.cnf` 写 OFF，运行查询却是 ON | AdminAPI 在 `mysqld-auto.cnf` 中持久化了 ON | 这是正确状态；不要手改 JSON。以运行值和集群状态为准。 |
| SECONDARY 的 applier 报 1146、业务表不存在并退出复制组 | 业务结构或数据只进入了 PRIMARY，导入时关闭 binlog，或绕过 SQL 复制了文件；这不是 Router 故障 | 停止反复 incremental；确认数据最完整的实例，恢复 PRIMARY 后逐台使用 Clone 覆盖并重新加入。 |
| `rebootClusterFromCompleteOutage()` 报业务表没有 Primary Key | 建空集群时检查通过，但后来导入的业务表不满足 Group Replication 要求 | 备份后为每张表补明确主键或全列 NOT NULL 的唯一键，再执行 `dba.checkInstanceConfiguration()` 和 reboot。 |
| `dba.getCluster()` 返回 MYSQLSH 51314 | metadata 存在，但当前连接实例的 Group Replication 没有运行，可能是完整宕机 | 先确保所有 MySQL 实例可连接，再执行 `rebootClusterFromCompleteOutage(...,{dryRun:true})`，不要直接删 metadata。 |
| Clone/rejoin 重建恢复账户时报 `1290 --super-read-only` | 异常退出的旧 SECONDARY 仍保留只读保护，AdminAPI 无法执行账户 DDL | 先把它从集群移除并隔离业务直连，再在该目标节点临时关闭 `super_read_only`，立即用 Clone 重新加入。 |
| Router 能连 3006，但反复显示 `Waiting for 3 cluster instances` | `MYSQL_INNODB_CLUSTER_MEMBERS=3` 要求引导时三名成员均在线 | 先恢复 Group Replication；不要把该日志误判为 Router 到 MySQL 的网络故障。 |
| Router 端口开了但 unhealthy | root 密码/来源范围不匹配、后端没有可写 PRIMARY，或健康检查失败 | 先看 `cluster.status()`，再核对账户、TLS 和 `docker logs mysql-router`。 |
| Router 报 keyring/state 权限错误 | 宿主机持久目录不可写 | `chown 999:999 /usr/local/mysqlrouter/data`，目录 700。 |
| 认证日志反复出现旧地址如 192.168.10.99 | 旧 Router/客户端仍在连接新集群，或仍使用旧认证插件 | 先按来源 IP 找到旧服务并更新连接配置；不要在 10.11–10.13 上盲目改认证策略。 |

### 9.1 一次性采集排错信息

```bash
docker ps -a
docker inspect --format '{{json .State.Health}}' mysql-master
docker logs --tail 300 mysql-master
tail -n 300 /usr/local/mysql/data/error.log
stat -c '%a %u:%g %n' \
  /usr/local/mysql/my.cnf \
  /usr/local/mysql/mysql-dockercompose.yml \
  /usr/local/mysql/data
ss -lntp | grep -E ':(3006|33060|6446|6447|6450)\b'
```

---

## 10. 配置参数说明速查

| 参数 | 本方案值 | 说明 |
| --- | --- | --- |
| `lower_case_table_names` | 1 | 库名、表名不区分大小写；只可在初始化前确定。 |
| `MYSQL_ROOT_HOST` | `%` | 官方镜像首次初始化时创建 `root@'%'`，允许 root 从任意来源 IP 匹配，适配多网卡/NAT；它不等于监听地址，访问范围由防火墙控制。 |
| `require_secure_transport` | ON | TCP 客户端必须使用 TLS；本机 Unix Socket 连接不受影响。两个 Router 已通过 TLS 实测。 |
| `skip_name_resolve` | ON | 登录鉴权不做 DNS 反查，只按 IP、IP 通配符或 `%` 匹配账户，避免 DNS 故障导致连接变慢；不要创建只靠主机名匹配的账户。 |
| `replica_parallel_workers` | 8 | 8 个并行应用线程；本环境 12 核，不盲目开 16。 |
| `innodb_buffer_pool_size` | 2G | 为 4G 容器留出连接、排序、日志、性能库和系统开销。 |
| `max_connections` | 200 | 生产连接数要按连接池总量核算；1000 会放大内存风险。 |
| `flush/sync_binlog` | 1 / 1 | 按提交刷盘，优先数据安全；不采用可能丢失约 1 秒事务的 2 / 0。 |
| `consistency` | `BEFORE_ON_PRIMARY_FAILOVER` | 主库切换后，先应用旧主已提交事务再放行新主读写。 |
| `exitStateAction` | `OFFLINE_MODE` | 节点异常退出复制组后进入离线模式，避免继续对外提供错误角色服务。 |

---

## 11. 官方参考

- [MySQL 8.4 lower_case_table_names 系统变量](https://dev.mysql.com/doc/refman/8.4/en/server-system-variables.html)
- [MySQL Shell 8.4 创建 InnoDB Cluster](https://dev.mysql.com/doc/mysql-shell/8.4/en/create-cluster.html)
- [使用 MySQL Clone 加入节点](https://dev.mysql.com/doc/mysql-shell/8.4/en/mysql-innodb-cluster-working-with-clone.html)
- [由 AdminAPI 管理 groupName 和 localAddress](https://dev.mysql.com/doc/mysql-shell/8.4/en/customize-your-cluster.html)
- [Docker 部署 MySQL Router](https://dev.mysql.com/doc/mysql-router/8.4/en/mysql-router-installation-docker.html)
- [Group Replication 对表和主键的要求](https://dev.mysql.com/doc/refman/8.4/en/group-replication-requirements.html)
- [sql_log_bin 与导入复制行为](https://dev.mysql.com/doc/refman/8.4/en/set-sql-log-bin.html)
- [完整宕机恢复与 dryRun](https://dev.mysql.com/doc/mysql-shell/26.7/en/reboot-outage.html)
- [使用 Clone 重建不一致成员](https://dev.mysql.com/doc/mysql-shell/26.7/en/mysql-innodb-cluster-clone-deployment.html)

---

*MySQL Server 8.4.11 + MySQL Router 8.4.10 · 三节点双入口生产简化版 · 2026-09-11 补充业务库接入与故障恢复复盘*
