// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import CommunityDiscussions from './CommunityDiscussions.vue'

describe('CommunityDiscussions (#3149 Phase 3)', () => {
  beforeEach(() => {
    delete (window as unknown as { __tutorialCanonicalCommunityUrl?: string }).__tutorialCanonicalCommunityUrl
    document.documentElement.dataset.pageTitle = 'Deploy a CAP Business Service'
  })

  it('renders canonical thread callout and recent SAP Community threads for a tutorial', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          kind: 'tutorial',
          slug: 'cap-service-deploy',
          title: 'Deploy a CAP Business Service',
          canonicalThreadUrl: 'https://community.sap.com/t5/technology-q-a/cap-deploy-faq/qaq-p/999',
          searchUrl: 'https://community.sap.com/t5/forums/searchpage/tab/message?q=Deploy+a+CAP+Business+Service',
          threads: [
            {
              id: '101',
              subject: 'Trouble binding HANA service in step 3',
              url: 'https://community.sap.com/t5/technology-q-a/trouble-binding-hana/qaq-p/101',
              postedAt: '2026-11-15T10:00:00.000Z',
              authorLogin: 'alice_dev',
              replyCount: 4,
            },
          ],
        }),
      }),
    )

    const wrapper = mount(CommunityDiscussions, {
      props: { slug: 'cap-service-deploy', kind: 'tutorial' },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="canonical-community-thread"]').exists()).toBe(true)
    expect(
      (window as unknown as { __tutorialCanonicalCommunityUrl?: string }).__tutorialCanonicalCommunityUrl,
    ).toBe('https://community.sap.com/t5/technology-q-a/cap-deploy-faq/qaq-p/999')

    const items = wrapper.findAll('[data-testid="community-thread-item"]')
    expect(items).toHaveLength(1)
    expect(items[0].text()).toContain('Trouble binding HANA service in step 3')
    expect(items[0].text()).toContain('by alice_dev')
    expect(items[0].text()).toContain('4 replies')
  })

  it('renders mission-level rollup with per-tutorial attribution chips', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          kind: 'mission',
          slug: 'btp-onboarding',
          title: 'Get Started with SAP BTP',
          canonicalThreadUrl: null,
          tutorialCanonicalThreads: [
            {
              tutorialSlug: 'abap-env-trial',
              tutorialTitle: 'Set Up ABAP Environment Trial',
              url: 'https://community.sap.com/t5/abap-discussions/abap-trial-thread/m-p/500',
            },
          ],
          searchUrl: 'https://community.sap.com/t5/forums/searchpage/tab/message?q=Get+Started+with+SAP+BTP',
          threads: [
            {
              id: '202',
              subject: 'ABAP Trial entitlement missing in subaccount',
              url: 'https://community.sap.com/t5/technology-q-a/abap-entitlement/qaq-p/202',
              postedAt: '2026-11-20T12:00:00.000Z',
              authorLogin: 'bob_abap',
              replyCount: 1,
              tutorialSlug: 'abap-env-trial',
              tutorialTitle: 'Set Up ABAP Environment Trial',
            },
          ],
        }),
      }),
    )

    const wrapper = mount(CommunityDiscussions, {
      props: { slug: 'btp-onboarding', kind: 'mission', title: 'Get Started with SAP BTP' },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="mission-tutorial-canonical-threads"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Active SAP Community Discussions across this Mission')
    const item = wrapper.find('[data-testid="community-thread-item"]')
    expect(item.text()).toContain('ABAP Trial entitlement missing in subaccount')
    expect(item.text()).toContain('Set Up ABAP Environment Trial')
    expect(item.text()).toContain('1 reply')
  })
})
