// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest'
import { createApp, nextTick } from 'vue'
import ChannelDetailPanel from '../components/ChannelDetailPanel.vue'
import type { AtlasNode } from '../types.js'

function makeNode(url: string): AtlasNode {
  return {
    id: 'ch-test',
    name: 'Test Channel',
    url,
    purpose: 'Testing URL scheme guard',
    ownerType: 'Community_Member',
    subscribers: 100,
    githubStars: null,
    focusAreas: ['CAP'],
    topicTags: [],
    size: 8,
    color: '#0070f2',
  }
}

describe('ChannelDetailPanel URL allowlist (#3613)', () => {
  afterEach(() => {
    while (document.body.firstChild) document.body.firstChild.remove()
  })

  it('renders external link for valid https:// URL', async () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const app = createApp(ChannelDetailPanel, {
      selectedNode: makeNode('https://developers.sap.com/channels'),
    })
    app.mount(root)
    await nextTick()
    const link = root.querySelector('a.channel-panel__link')
    expect(link).toBeTruthy()
    expect(link?.getAttribute('href')).toBe('https://developers.sap.com/channels')
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer')
    app.unmount()
  })

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    '//evil.example/phish',
    'https://user:pass@evil.example',
  ])('omits external link for unsafe URL: %s', async (badUrl) => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const app = createApp(ChannelDetailPanel, {
      selectedNode: makeNode(badUrl),
    })
    app.mount(root)
    await nextTick()
    expect(root.querySelector('a.channel-panel__link')).toBeNull()
    expect(root.textContent).toContain('Test Channel')
    app.unmount()
  })
})
