---
title: Cloudflare R2 + PicList + Typora 免费图床搭建指南
date: 2026-12-08
description: 一套稳定、低维护、零月费的个人 Markdown 图床方案：使用 Cloudflare R2 存储图片，绑定自有域名并配合 Cloudflare CDN 缓存加速，通过 PicList 与 Typora 实现写作后一键批量上传。
tags:
  - Cloudflare
  - R2
  - 图床
  - Typora
---

# Cloudflare R2 + PicList + Typora 免费图床搭建指南

> 一套稳定、低维护、零月费的个人 Markdown 图床方案：使用 **Cloudflare R2** 存储图片，绑定自有域名并配合 **Cloudflare CDN 缓存**加速，通过 **PicList** 与 **Typora** 实现写作后一键批量上传。

---

## 一、方案亮点与免费额度

- **免费额度（Cloudflare R2 Free Tier）**：
  - 存储空间：**10 GB / 月**
  - 出站流量（Egress）：**完全免费、无上限**
  - Class A 操作（上传、列出等）：**100 万次 / 月**
  - Class B 操作（读取、访问等）：**1,000 万次 / 月**
- **核心优势**：
  - 数据和域名完全掌握在自己手里，不怕第三方图床（如 SM.MS 等）突然收费或失效。
  - PicList 原生支持 S3 协议与云端相册管理，无需折腾过时的第三方插件。
  - Typora 原生支持 PicList，可按个人习惯写作时用本地图片、定稿后一键批量上传。

---

## 二、开通 Cloudflare R2 并创建存储桶

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，在左侧进入 **R2 对象存储**，按提示开通 R2 订阅（`$0 / 月`，需绑定支持外币的信用卡或 PayPal 做账户验证）。
   > **避坑提示**：填写账单地址（Billing Address）时，姓名和地址请全部使用**英文/拼音**（与信用卡信息一致），账户类型选择 **Personal**，否则中文姓名（尤其是单字姓氏）容易触发红色校验报错。
2. 开通后点击 **创建存储桶（Create bucket）**：
   - **存储桶名称**：自定义，例如 `my-img`
   - **位置**：`自动`（可勾选亚太地区 `APAC` 位置提示）
   - **默认存储类**：`Standard`（标准）

---

## 三、域名接入 Cloudflare 并绑定 R2 自定义域

### 1. 将域名 DNS 托管至 Cloudflare（免费）

1. 在 Cloudflare 左侧进入 **域名 -> 概览 -> 添加域名**，输入你的域名并选择 **Free（免费）** 计划。
   > **避坑提示**：切勿从 **域名 -> 转移** 入口操作，那是付费的域名注册商转入流程；我们只需要托管 DNS。
2. 清理扫描出来的无用旧 DNS 记录（如已废弃的旧服务器 A 记录）。
3. 前往你的原域名注册商（如阿里云），将域名的 **DNS 服务器（NS 记录）** 修改为 Cloudflare 分配的两条地址，等待几分钟至生效。

### 2. 为 R2 存储桶绑定自定义域名

1. 进入刚才创建的 R2 存储桶 -> **设置（Settings）** -> **公开访问（Public Access）** -> **自定义域（Custom Domains）**。
2. 点击 **添加**，输入用于图床的子域名（例如 `img.yourdomain.com`）。
3. **最低 TLS 版本** 保持默认的 `1.2`，确认绑定。Cloudflare 会自动添加 DNS 解析并签发 SSL 证书，等待状态变为 **Active / 已启用**。

---

## 四、创建 R2 API 令牌（Token）

1. 回到 R2 概览页，点击右侧 **管理 R2 API 令牌** -> **创建账户 API 令牌**。
2. 按最小权限原则配置：
   - **令牌名称**：自定义（如 `R2-PicList-Token`）
   - **权限**：`对象读和写（Object Read & Write）`
   - **指定存储桶**：仅应用于你的图床桶（如 `my-img`）
   - **TTL**：`永久`
   - **客户端 IP 地址筛选**：留空（个人电脑 IP 会变动）
3. 点击创建后，**立即妥善保存**以下三项信息（关闭页面后 Secret 无法再次查看，请勿泄露）：
   - `Access Key ID`
   - `Secret Access Key`
   - `为 S3 客户端使用管辖权特定的终结点`（格式：`https://<Account_ID>.r2.cloudflarestorage.com`）

---

## 五、配置 PicList（内置 AWS S3）

> **避坑提示**：如果电脑里之前安装过旧版 PicGo，建议先卸载，避免默认上传端口 `36677` 冲突。

1. 下载并安装最新版 **PicList**。
2. 打开左侧 **图床 -> AWS S3**（直接用内置的 AWS S3 即可，**无需**安装插件商店里过时的第三方 `cloudflare-r2` 插件），按以下参数填写：

| 配置项 | 填写内容 / 选项 | 说明 |
| :--- | :--- | :--- |
| **AccessKeyID** | `<你的 Access Key ID>` | 上一步保存的 Key |
| **SecretAccessKey** | `<你的 Secret Access Key>` | 上一步保存的 Secret |
| **桶名（Bucket）** | `my-img` | 替换为你实际的存储桶名 |
| **设定 Region** | `auto` | **必填**，R2 固定填 `auto` |
| **设定自定义节点** | `https://<Account_ID>.r2.cloudflarestorage.com` | **注意去掉末尾的 `/桶名`** |
| **设定自定义域名** | `https://img.yourdomain.com` | 替换为你的图床自定义域名 |
| **启用 s3ForcePathStyle** | **是（开启）** | 必须开启 |
| **开启 `pathStyleAccess` 时，是否要禁用最终生成 URL 中添加 bucket 前缀** | **是（开启）** | **关键！** 否则外链会多出 `/my-img/` 导致 404 |
| **拒绝无效 TLS 证书连接** | **否（关闭）** | 默认关闭即可 |
| **设定上传资源的访问策略** | `自动（不发送 ACL）` | R2 不使用传统 S3 ACL |

3. 点击 **确认** 并将其设为默认图床。
4. 在 PicList 的 **上传** 页面拖入一张测试图片，确认生成的 `https://img.yourdomain.com/xxx.png` 链接能在浏览器正常打开。

---

## 六、配置 Typora（写作后统一上传）

1. 打开 Typora **偏好设置 -> 图像**：
   - **插入图片时...**：保持 `无特殊操作`（写作时先引用本地图片，避免草稿阶段频繁上传无用图）。
   - **上传服务**：直接选择 Typora 原生支持的 `PicList`。
   - **PicList 路径**：选择本机 `PicList.exe` 的安装路径。
2. 点击 **验证图片上传选项**，看到验证通过提示即可。
3. **日常写作流程**：
   - 写作时正常粘贴/插入本地图片；
   - 文章全部写完定稿后，点击顶部菜单 **格式 -> 图像 -> 上传所有本地图片**，Typora 会自动调用 PicList 批量上传并替换文中的所有图片链接。

---

## 七、配置 Cloudflare 免费缓存规则（推荐）

配置 CDN 缓存可以大幅提升图片加载速度，同时显著减少对 R2 源站的 Class B 读取请求次数。

> **避坑提示**：Cloudflare 里的 **Cache Reserve（缓存储备）** 是**收费**功能，不要开启！我们使用免费计划自带的 **Cache Rules**（Free 计划免费赠送 10 条规则）。

1. 在 Cloudflare 进入你的域名 -> 左侧 **缓存 -> Cache Rules -> 创建规则**。
2. 按以下配置填写：
   - **规则名称**：`R2-Image-Cache`
   - **如果传入请求匹配**：选择 `自定义筛选表达式`
     - 字段：`主机名`
     - 运算符：`等于`
     - 值：`img.yourdomain.com`（替换为你的图床子域名）
     - 生成的表达式应为：`http.host eq "img.yourdomain.com"`
   - **缓存资格**：`符合缓存条件`
   - **边缘 TTL**：选择 `替代源服务器标头，使用此 TTL` -> `1 个月`
   - **浏览器 TTL**：选择 `替代源服务器，使用此 TTL` -> `1 个月`
3. 点击右下角 **部署**，在规则列表中看到状态为 **活动**、显示 **1 个生效** 即配置完成。
