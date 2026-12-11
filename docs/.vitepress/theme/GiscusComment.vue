<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useData, useRoute } from 'vitepress'

const route = useRoute()
const { isDark, frontmatter } = useData()
const container = ref<HTMLElement | null>(null)

const shouldShow = computed(() => {
  if (frontmatter.value.comment === false) return false
  const p = route.path
  return p.startsWith('/posts/') && p !== '/posts/' && p !== '/posts/index.html'
})

function loadGiscus() {
  if (!container.value) return
  container.value.innerHTML = ''
  if (!shouldShow.value) return

  const script = document.createElement('script')
  script.src = 'https://giscus.app/client.js'
  script.async = true
  script.crossOrigin = 'anonymous'
  script.setAttribute('data-repo', 'liufumingbaba/my-blog')
  script.setAttribute('data-repo-id', 'R_kgDOWMrP1w')
  script.setAttribute('data-category', 'Announcements')
  script.setAttribute('data-category-id', 'DIC_kwDOWMrP184DNL7K')
  script.setAttribute('data-mapping', 'pathname')
  script.setAttribute('data-strict', '0')
  script.setAttribute('data-reactions-enabled', '1')
  script.setAttribute('data-emit-metadata', '0')
  script.setAttribute('data-input-position', 'bottom')
  script.setAttribute('data-theme', isDark.value ? 'dark' : 'light')
  script.setAttribute('data-lang', 'zh-CN')
  script.setAttribute('data-loading', 'lazy')

  container.value.appendChild(script)
}

onMounted(() => {
  loadGiscus()
})

watch(
  () => route.path,
  () => {
    nextTick(() => loadGiscus())
  }
)

watch(isDark, (dark) => {
  const iframe = container.value?.querySelector<HTMLIFrameElement>('iframe.giscus-frame')
  if (iframe?.contentWindow) {
    iframe.contentWindow.postMessage(
      { giscus: { setConfig: { theme: dark ? 'dark' : 'light' } } },
      'https://giscus.app'
    )
  }
})
</script>

<template>
  <div v-if="shouldShow" ref="container" class="giscus-wrapper" />
</template>

<style scoped>
.giscus-wrapper {
  margin-top: 48px;
  padding-top: 24px;
  border-top: 1px solid var(--vp-c-divider);
}
</style>
