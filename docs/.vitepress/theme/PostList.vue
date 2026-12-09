<script setup lang="ts">
import { computed } from 'vue'
import { data as posts } from '../posts.data.mts'

const props = defineProps<{
  limit?: number
}>()

const displayedPosts = computed(() => {
  if (props.limit && props.limit > 0) {
    return posts.slice(0, props.limit)
  }
  return posts
})
</script>

<template>
  <div class="post-list">
    <a
      v-for="post in displayedPosts"
      :key="post.url"
      :href="post.url"
      class="post-card"
    >
      <div class="post-card-header">
        <h3 class="post-title">{{ post.title }}</h3>
        <span v-if="post.date" class="post-date">{{ post.date }}</span>
      </div>
      <p v-if="post.description" class="post-desc">{{ post.description }}</p>
      <div v-if="post.tags.length" class="post-tags">
        <span v-for="tag in post.tags" :key="tag" class="post-tag">
          # {{ tag }}
        </span>
      </div>
    </a>
    <p v-if="displayedPosts.length === 0" class="post-empty">
      还没有文章，快在 <code>docs/posts/</code> 目录里写下你的第一篇 Markdown 吧！
    </p>
  </div>
</template>

<style scoped>
.post-list {
  display: grid;
  gap: 16px;
  margin-top: 20px;
}

.post-card {
  display: block;
  padding: 20px 24px;
  border-radius: 12px;
  border: 1px solid var(--vp-c-divider);
  background-color: var(--vp-c-bg-soft);
  text-decoration: none !important;
  transition: border-color 0.2s ease, transform 0.2s ease, box-shadow 0.2s ease;
}

.post-card:hover {
  border-color: var(--vp-c-brand-1);
  transform: translateY(-2px);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.06);
}

.post-card-header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}

.post-title {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 1.15rem;
  font-weight: 600;
  color: var(--vp-c-text-1);
}

.post-card:hover .post-title {
  color: var(--vp-c-brand-1);
}

.post-date {
  font-size: 0.85rem;
  color: var(--vp-c-text-3);
  white-space: nowrap;
}

.post-desc {
  margin: 10px 0 0 !important;
  font-size: 0.95rem;
  line-height: 1.6;
  color: var(--vp-c-text-2);
}

.post-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.post-tag {
  font-size: 0.78rem;
  padding: 2px 10px;
  border-radius: 999px;
  background-color: var(--vp-c-default-soft);
  color: var(--vp-c-text-2);
}

.post-empty {
  color: var(--vp-c-text-2);
}
</style>
