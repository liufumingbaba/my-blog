# Wanderer's Blog

基于 **VitePress + Cloudflare Pages** 搭建的个人博客（`https://blog.wandereryjh.top`）。

## 日常写文章流程

1. 在 `docs/posts/` 目录下新建一个 `.md` 文件（英文短名，如 `my-new-post.md`），用 **Typora** 打开写作。
2. 推荐在文章最开头加上简单的 Frontmatter（不加也能正常识别标题）：

```yaml
---
title: 文章标题
date: 2026-12-09
description: 一句话简介（可选）
tags:
  - 标签1
  - 标签2
---
```

3. 写完后，在 Typora 点击 **格式 -> 图像 -> 上传所有本地图片**（上传到 Cloudflare R2）。
4. 双击根目录的 `发布博客.bat`，30 秒后 `blog.wandereryjh.top` 自动更新！

## 本地预览命令

```bash
npm run dev
```
