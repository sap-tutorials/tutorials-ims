<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { applyVideoFilter } from '../homepage-personalizer/video-filter';

interface VideoItem {
  videoId: string;
  title: string;
  thumbnail?: string;
  publishedAt?: string;
  tags?: string[];
  kind?: 'anchor' | 'popular';
}

interface VideosResponse {
  featured?: VideoItem;
  recent?: VideoItem[];
}

const featured = ref<VideoItem | null>(null);
const recent = ref<VideoItem[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);

// YouTube thumbnail sizes:
// - maxresdefault = 1280x720 (clean 16:9 HD, when uploaded at >=720p)
// - sddefault     = 640x480  (standard definition fallback)
// - hqdefault     = 480x360  (4:3, letterboxed)
// - mqdefault     = 320x180  (clean 16:9, right-sized for 96x54 recent tiles; #1779)
//
// Legacy ext.Videos rows in HANA stored hqdefault.jpg unconditionally, so for
// the ~720px-wide featured slot (#3394) we upgrade standard i.ytimg.com URLs
// to maxresdefault and step down maxresdefault -> sddefault -> hqdefault if
// YouTube returns 404 / its 120x90 placeholder JPEG. If the server already
// resolved sddefault (because maxres was absent in the YouTube API response),
// start at sddefault to avoid an extra 404 hop. Non-YouTube URLs pass through.
const FEATURED_QUALITY_CHAIN = ['maxresdefault', 'sddefault', 'hqdefault'] as const;
const YT_THUMB_RE = /^https:\/\/i\.ytimg\.com\/vi\/[^/]+\/([a-z0-9]+)\.jpg(?:[?#].*)?$/i;

const featuredTierIndex = ref(0);

function initFeaturedTier(item: VideoItem | null) {
  const m = item?.thumbnail?.match(YT_THUMB_RE);
  if (m && m[1].toLowerCase() === 'sddefault') {
    featuredTierIndex.value = 1;
  } else {
    featuredTierIndex.value = 0;
  }
}

function featuredThumbUrl(item: VideoItem): string {
  if (item.thumbnail && !YT_THUMB_RE.test(item.thumbnail)) {
    return item.thumbnail;
  }
  const quality = FEATURED_QUALITY_CHAIN[featuredTierIndex.value] ?? 'hqdefault';
  return `https://i.ytimg.com/vi/${item.videoId}/${quality}.jpg`;
}

function stepDownFeaturedThumb() {
  if (featuredTierIndex.value < FEATURED_QUALITY_CHAIN.length - 1) {
    featuredTierIndex.value++;
  }
}

function onFeaturedThumbError() {
  stepDownFeaturedThumb();
}

function onFeaturedThumbLoad(ev: Event) {
  const img = ev.target as HTMLImageElement | null;
  // When a requested tier (e.g. maxresdefault.jpg) does not exist, YouTube's
  // CDN returns HTTP 404 with a valid 120x90 grey placeholder JPEG. Browsers
  // that decode the body on 404 fire `load` instead of `error`, so detect the
  // 120px placeholder and step down the quality chain.
  if (img && img.naturalWidth > 0 && img.naturalWidth <= 120) {
    stepDownFeaturedThumb();
  }
}

function recentThumbUrl(item: VideoItem): string {
  if (item.thumbnail && !YT_THUMB_RE.test(item.thumbnail)) {
    return item.thumbnail;
  }
  return `https://i.ytimg.com/vi/${item.videoId}/mqdefault.jpg`;
}

function watchUrl(videoId: string): string {
  return `https://youtube.com/watch?v=${videoId}`;
}

function readVideoTags(): string[] {
  try {
    const raw = sessionStorage.getItem('sap-devs-homepage-personalized');
    if (!raw) return [];
    const row = JSON.parse(raw) as { payload?: { videoFilterTags?: string[] } };
    return row?.payload?.videoFilterTags ?? [];
  } catch { return []; }
}

onMounted(async () => {
  try {
    const res = await fetch('/homepage/videos');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body: VideosResponse = await res.json();
    const tags = readVideoTags();
    // (#1007) Preserve body.recent independently of body.featured. The previous
    // dispatch treated a null/missing featured as "no data at all" and wiped
    // recent even when the srv returned three videos — exactly the failure
    // mode that shipped to DEV once the DEV playlistId broke. The
    // Array.isArray branch is kept for backwards-compat with a hand-rolled
    // flat-array response shape (no such caller today).
    if (Array.isArray(body)) {
      const arr = body as VideoItem[];
      featured.value = arr[0] ?? null;
      initFeaturedTier(featured.value);
      recent.value = applyVideoFilter(arr.slice(1), tags);
    } else {
      featured.value = body.featured ?? null;
      initFeaturedTier(featured.value);
      recent.value = applyVideoFilter(body.recent ?? [], tags);
    }
  } catch (e: any) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="hb-video-band">
    <!-- Loading -->
    <div v-if="loading" class="hb-video-band__layout" aria-hidden="true">
      <div class="hb-video-band__featured-skel hb-video-band__skel"></div>
      <div class="hb-video-band__stack">
        <div v-for="i in 3" :key="i" class="hb-video-band__recent-skel hb-video-band__skel"></div>
      </div>
    </div>

    <!-- Error state -->
    <div v-else-if="error" class="hb-video-band__error">
      <a
        href="https://youtube.com/@sapdevs"
        target="_blank"
        rel="noopener noreferrer"
        class="hb-video-band__error-card"
      >
        <div class="hb-video-band__error-icon">&#9654;</div>
        <div class="hb-video-band__error-text">
          <strong>Watch on @sapdevs</strong>
          <span>youtube.com/@sapdevs</span>
        </div>
      </a>
    </div>

    <!-- Content -->
    <div v-else class="hb-video-band__layout">
      <!-- Featured (left column) -->
      <div class="hb-video-band__featured">
        <template v-if="featured">
          <a
            :href="watchUrl(featured.videoId)"
            target="_blank"
            rel="noopener noreferrer"
            class="hb-video-band__featured-link"
            :aria-label="'Watch: ' + featured.title"
          >
            <div class="hb-video-band__thumb-wrap">
              <!-- alt="" — decorative. The link carries aria-label "Watch: {title}"
                   and the visible title below; a titled alt here is redundant (axe
                   image-redundant-alt). -->
              <img
                :src="featuredThumbUrl(featured)"
                alt=""
                class="hb-video-band__thumb"
                width="480"
                height="270"
                loading="lazy"
                decoding="async"
                @error="onFeaturedThumbError"
                @load="onFeaturedThumbLoad"
              />
              <div class="hb-video-band__play-overlay" aria-hidden="true">&#9654;</div>
            </div>
            <div class="hb-video-band__featured-info">
              <p class="hb-video-band__featured-title">{{ featured.title }}</p>
              <span class="hb-video-band__cta">Watch on YouTube &rarr;</span>
            </div>
          </a>
        </template>
        <a
          v-else
          href="https://youtube.com/@sapdevs"
          target="_blank"
          rel="noopener noreferrer"
          class="hb-video-band__error-card"
        >
          <strong>Watch on @sapdevs</strong>
        </a>
      </div>

      <!-- Recent stack (right column) — anchors + rotation, up to N tiles -->
      <div v-if="recent.length" class="hb-video-band__stack">
        <a
          v-for="(vid, idx) in recent"
          :key="idx"
          :href="watchUrl(vid.videoId)"
          target="_blank"
          rel="noopener noreferrer"
          class="hb-video-band__recent-card"
          :aria-label="'Watch: ' + vid.title"
        >
          <span
            v-if="vid.kind === 'popular'"
            class="hb-video-band__chip"
            aria-label="Popular video"
          >Popular</span>
          <img
            :src="recentThumbUrl(vid)"
            alt=""
            class="hb-video-band__recent-thumb"
            width="96"
            height="54"
            loading="lazy"
            decoding="async"
          />
          <p class="hb-video-band__recent-title">{{ vid.title }}</p>
        </a>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hb-video-band {
  width: 100%;
}

.hb-video-band__layout {
  display: grid;
  grid-template-columns: 3fr 2fr;
  gap: var(--sapContent_Gap, 1rem);
  align-items: start;
}

@media (max-width: 768px) {
  .hb-video-band__layout {
    grid-template-columns: 1fr;
  }
}

/* Skeletons */
.hb-video-band__skel {
  border-radius: 8px;
  background: linear-gradient(90deg, #f1f4f9 0%, #e6effa 50%, #f1f4f9 100%);
  background-size: 200% 100%;
  animation: hb-vid-shimmer 1.4s linear infinite;
}

.hb-video-band__featured-skel {
  aspect-ratio: 16 / 9;
}

.hb-video-band__stack {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.hb-video-band__recent-skel {
  height: 72px;
}

@keyframes hb-vid-shimmer {
  0%   { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

@media (prefers-reduced-motion: reduce) {
  .hb-video-band__skel { animation: none; }
}

/* Featured card */
.hb-video-band__featured-link {
  display: block;
  text-decoration: none;
  color: inherit;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--sapContent_ForegroundBorderColor, #e4e7ed);
}

.hb-video-band__thumb-wrap {
  position: relative;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: #000;
}

.hb-video-band__thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: opacity 0.2s;
}

.hb-video-band__featured-link:hover .hb-video-band__thumb {
  opacity: 0.85;
}

.hb-video-band__play-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 3rem;
  color: rgba(255, 255, 255, 0.85);
  pointer-events: none;
}

.hb-video-band__featured-info {
  padding: 0.75rem 1rem;
  background: var(--sapBaseColor, #fff);
}

.hb-video-band__featured-title {
  margin: 0 0 0.4rem;
  font-size: 1rem;
  font-weight: 600;
  color: var(--sapTextColor, #32363a);
  line-height: 1.35;
}

.hb-video-band__cta {
  font-size: 0.85rem;
  color: var(--sapLinkColor, #0070f2);
  font-weight: 600;
}

/* Recent stack */
.hb-video-band__recent-card {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  text-decoration: none;
  color: inherit;
  padding: 0.5rem;
  border-radius: 6px;
  border: 1px solid var(--sapContent_ForegroundBorderColor, #e4e7ed);
  background: var(--sapBaseColor, #fff);
  transition: background 0.15s;
}

.hb-video-band__recent-card:hover {
  background: var(--sapHoverColor, #f5f8ff);
}

.hb-video-band__recent-thumb {
  width: 96px;
  height: 54px;
  object-fit: cover;
  border-radius: 4px;
  flex-shrink: 0;
}

.hb-video-band__recent-title {
  margin: 0;
  font-size: 0.875rem;
  color: var(--sapTextColor, #32363a);
  line-height: 1.35;
  font-weight: 500;
}

.hb-video-band__chip {
  position: absolute;
  top: 4px;
  left: 4px;
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 3px;
  background: var(--sapInformativeBackground, #e8f2ff);
  color: var(--sapInformativeTextColor, #0064d9);
  font-weight: 600;
  z-index: 1;
  line-height: 1.2;
}

/* Error card */
.hb-video-band__error {
  display: flex;
  justify-content: center;
  padding: 2rem 1rem;
}

.hb-video-band__error-card {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 1.25rem 2rem;
  border-radius: 8px;
  border: 1px solid var(--sapContent_ForegroundBorderColor, #e4e7ed);
  background: var(--sapBaseColor, #fff);
  text-decoration: none;
  color: inherit;
  min-width: 240px;
}

.hb-video-band__error-icon {
  font-size: 2.5rem;
  color: var(--sapLinkColor, #0070f2);
}

.hb-video-band__error-text {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.9rem;
  color: var(--sapContent_LabelColor, #6a6d70);
}

.hb-video-band__error-text strong {
  font-size: 1rem;
  color: var(--sapTextColor, #32363a);
}
</style>
