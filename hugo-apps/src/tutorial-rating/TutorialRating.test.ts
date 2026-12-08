// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import TutorialRating from './TutorialRating.vue'

const stubs = {
  'ui5-rating-indicator': { template: '<div />' },
  'ui5-button': { template: '<button><slot /></button>' },
}

describe('TutorialRating (#3149)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
    localStorage.clear()
    document.documentElement.dataset.pageSlug = 'cap-service-deploy'
    document.documentElement.dataset.pageTitle = 'Deploy a CAP Business Service'
    document.body.innerHTML = '<div id="tutorial-pip-launcher" data-active-step="2"></div>'
  })

  it('explains that ratings are anonymous and one-way', () => {
    const wrapper = mount(TutorialRating, {
      props: { slug: 'cap-service-deploy' },
      global: { stubs },
    })
    expect(wrapper.text()).toContain('Anonymous, one-way feedback for the author (no replies)')
    expect(wrapper.find('[data-testid="question-nudge"]').exists()).toBe(false)
  })

  it('shows the question-detection nudge with pre-filled GitHub and Community links when user types a question', async () => {
    const wrapper = mount(TutorialRating, {
      props: { slug: 'cap-service-deploy' },
      global: { stubs },
    })
    const textarea = wrapper.find('textarea.tr__comment')
    await textarea.setValue('Why does cf push fail on step 2 with a missing service binding?')

    const nudge = wrapper.find('[data-testid="question-nudge"]')
    expect(nudge.exists()).toBe(true)

    const links = nudge.findAll('a')
    expect(links.length).toBe(2)

    const ghHref = links[0].attributes('href') || ''
    expect(ghHref).toContain('https://github.com/sap-tutorials/Tutorials/issues/new')
    const ghParams = new URL(ghHref).searchParams
    expect(ghParams.get('title')).toBe('[Tutorial]: Deploy a CAP Business Service')
    expect(ghParams.get('body')).toContain('**Step:** Step 2')
    expect(ghParams.get('body')).toContain('Why does cf push fail on step 2 with a missing service binding?')

    const commHref = links[1].attributes('href') || ''
    expect(commHref).toContain('https://community.sap.com/t5/forums/searchpage/tab/message')
    expect(new URL(commHref).searchParams.get('q')).toBe('Deploy a CAP Business Service')
  })

  it('shows the blind-reply opt-in checkbox only when authenticated and comment is non-empty (#3149 Phase 2)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
    const wrapper = mount(TutorialRating, {
      props: { slug: 'cap-service-deploy' },
      global: { stubs },
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(wrapper.find('[data-testid="allow-author-reply"]').exists()).toBe(false)
    await wrapper.find('textarea.tr__comment').setValue('Step 3 worked well!')
    const optin = wrapper.find('[data-testid="allow-author-reply"]')
    expect(optin.exists()).toBe(true)
    expect(optin.text()).toContain('your name and email stay hidden from the author')
  })
})
