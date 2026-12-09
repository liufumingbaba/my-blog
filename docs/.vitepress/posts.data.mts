import { createContentLoader } from 'vitepress'

export interface PostItem {
  title: string
  url: string
  date: string
  description: string
  tags: string[]
}

declare const data: PostItem[]
export { data }

export default createContentLoader('posts/*.md', {
  includeSrc: true,
  transform(raw): PostItem[] {
    return raw
      .filter((page) => page.url !== '/posts/' && page.url !== '/posts/index')
      .map((page) => {
        const src = page.src || ''
        const fm = page.frontmatter || {}

        // Title fallback: frontmatter.title -> first H1 -> url slug
        const h1Match = src.match(/^#\s+(.+)$/m)
        const slug = page.url.replace(/^\/posts\//, '').replace(/\/$/, '')
        const title = String(fm.title || h1Match?.[1]?.trim() || slug)

        // Format date safely
        let date = ''
        if (fm.date) {
          const d = new Date(fm.date)
          if (!Number.isNaN(d.getTime())) {
            date = d.toISOString().slice(0, 10)
          } else {
            date = String(fm.date)
          }
        }

        // Description fallback: frontmatter.description -> first non-empty body line
        let description = String(fm.description || '').trim()
        if (!description) {
          const body = src.replace(/^---[\s\S]*?---\s*/, '')
          const lines = body
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('#') && !l.startsWith('![') && !l.startsWith('---'))
          if (lines.length > 0) {
            description = lines[0].replace(/^>\s*/, '').replace(/\*\*/g, '').slice(0, 140)
          }
        }

        const tags = Array.isArray(fm.tags) ? fm.tags.map(String) : []

        return {
          title,
          url: page.url,
          date,
          description,
          tags,
        }
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  },
})
