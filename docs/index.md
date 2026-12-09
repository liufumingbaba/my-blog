---
layout: home

hero:
  name: "Wanderer's Blog"
  text: "技术笔记与折腾记录"
  tagline: "Typora + Cloudflare R2 + Cloudflare Pages，零成本永久在线。"
  actions:
    - theme: brand
      text: 浏览全部文章
      link: /posts/
    - theme: alt
      text: 关于本站
      link: /about

features:
  - icon: ✍️
    title: Markdown 极简写作
    details: 本地用 Typora 专注写作，文件放入 docs/posts/ 目录即可自动收录进文章列表。
  - icon: 🖼️
    title: R2 免费高速图床
    details: 图片统一托管在 Cloudflare R2 并开启全球 CDN 缓存，永不担心第三方图床失效。
  - icon: ⚡
    title: Pages 自动部署
    details: 推送代码到 GitHub 后自动构建上线，无需购买服务器、无需维护数据库。
---

<div style="max-width: 1152px; margin: 48px auto 0; padding: 0 24px;">
  <h2 style="font-size: 1.5rem; font-weight: 700; margin-bottom: 8px;">最新文章</h2>
  <PostList :limit="6" />
</div>
