import { defineConfig } from 'vitepress'
import fs from 'node:fs'
import path from 'node:path'

interface PostMeta {
  text: string
  link: string
  date: string
}

function getPostSidebarItems(): PostMeta[] {
  const postsDir = path.resolve(__dirname, '../posts')
  if (!fs.existsSync(postsDir)) return []

  const files = fs
    .readdirSync(postsDir)
    .filter((file) => file.endsWith('.md') && file !== 'index.md')

  const posts: PostMeta[] = files.map((file) => {
    const fullPath = path.join(postsDir, file)
    const content = fs.readFileSync(fullPath, 'utf-8')
    const slug = file.replace(/\.md$/, '')

    // Extract title from frontmatter -> first H1 -> filename
    const fmTitleMatch = content.match(/^---[\s\S]*?^title:\s*['"]?(.+?)['"]?\s*$/m)
    const h1Match = content.match(/^#\s+(.+)$/m)
    const title = fmTitleMatch?.[1]?.trim() || h1Match?.[1]?.trim() || slug

    // Extract date from frontmatter for sorting
    const fmDateMatch = content.match(/^---[\s\S]*?^date:\s*['"]?(.+?)['"]?\s*$/m)
    const date = fmDateMatch?.[1]?.trim() || ''

    return {
      text: title,
      link: `/posts/${slug}`,
      date,
    }
  })

  posts.sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  return posts
}

export default defineConfig({
  lang: 'zh-CN',
  title: "Wanderer's Blog",
  description: '技术笔记、运维实战与折腾记录',
  cleanUrls: true,
  lastUpdated: true,

  head: [
    ['meta', { name: 'theme-color', content: '#3eaf7c' }],
  ],

  themeConfig: {
    siteTitle: "Wanderer's Blog",

    nav: [
      { text: '首页', link: '/' },
      { text: '全部文章', link: '/posts/' },
      { text: '关于', link: '/about' },
    ],

    sidebar: {
      '/posts/': [
        {
          text: '文章列表',
          items: getPostSidebarItems().map(({ text, link }) => ({ text, link })),
        },
      ],
    },

    outline: {
      level: [2, 3],
      label: '本页目录',
    },

    docFooter: {
      prev: '上一篇',
      next: '下一篇',
    },

    lastUpdated: {
      text: '最后更新于',
      formatOptions: {
        dateStyle: 'short',
        timeStyle: 'short',
      },
    },

    darkModeSwitchLabel: '外观',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式',
    sidebarMenuLabel: '文章目录',
    returnToTopLabel: '返回顶部',

    search: {
      provider: 'local',
      options: {
        translations: {
          button: {
            buttonText: '搜索文章',
            buttonAriaLabel: '搜索文章',
          },
          modal: {
            noResultsText: '没有找到相关内容',
            resetButtonTitle: '清除查询条件',
            footer: {
              selectText: '选择',
              navigateText: '切换',
              closeText: '关闭',
            },
          },
        },
      },
    },

    footer: {
      message: 'Powered by VitePress & Cloudflare Pages',
      copyright: 'Copyright © 2026 wandereryjh.top',
    },
  },
})
