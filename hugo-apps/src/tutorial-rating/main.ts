import { createApp } from 'vue'
import TutorialRating from './TutorialRating.vue'
import CommunityDiscussions from './CommunityDiscussions.vue'

const el = document.getElementById('tutorial-rating-mount')
if (el) {
  const slug = el.dataset.slug || ''
  if (slug) createApp(TutorialRating, { slug }).mount(el)
}

const communityEl = document.getElementById('tutorial-community-threads-mount')
if (communityEl) {
  const slug = communityEl.dataset.slug || ''
  const kind = (communityEl.dataset.kind as 'tutorial' | 'mission' | undefined) || 'tutorial'
  const title = communityEl.dataset.title || ''
  const initialCanonicalUrl = communityEl.dataset.canonicalUrl || ''
  if (slug) {
    createApp(CommunityDiscussions, {
      slug,
      kind,
      title,
      initialCanonicalUrl,
    }).mount(communityEl)
  }
}
