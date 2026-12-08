// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import TutorialFeedbackForm from './TutorialFeedbackForm.vue'

describe('TutorialFeedbackForm (#3149)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
    document.documentElement.dataset.pageSlug = 'abap-create-project'
    document.documentElement.dataset.pageTitle = 'Create an ABAP Project'
  })

  it('clarifies that comments are anonymous and shows the question nudge when a blocker/question is typed', async () => {
    const wrapper = mount(TutorialFeedbackForm, {
      props: { slug: 'abap-create-project', onClose: () => {} },
    })
    expect(wrapper.text()).toContain('Additional comments (anonymous — authors cannot reply)')
    expect(wrapper.find('[data-testid="question-nudge"]').exists()).toBe(false)

    await wrapper.find('textarea').setValue('I am stuck on step 3 and getting an error connecting to ADT')
    const nudge = wrapper.find('[data-testid="question-nudge"]')
    expect(nudge.exists()).toBe(true)

    const ghLink = nudge.find('a')
    expect(ghLink.attributes('href')).toContain('https://github.com/sap-tutorials/Tutorials/issues/new')
    const body = new URL(ghLink.attributes('href')!).searchParams.get('body') || ''
    expect(body).toContain('I am stuck on step 3 and getting an error connecting to ADT')
  })

  it('shows the blind-reply opt-in checkbox when authenticated and comment is non-empty (#3149 Phase 2)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
    const wrapper = mount(TutorialFeedbackForm, {
      props: { slug: 'abap-create-project', onClose: () => {} },
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(wrapper.find('[data-testid="allow-author-reply"]').exists()).toBe(false)
    await wrapper.find('textarea').setValue('Helpful walkthrough!')
    expect(wrapper.find('[data-testid="allow-author-reply"]').exists()).toBe(true)
  })
})
