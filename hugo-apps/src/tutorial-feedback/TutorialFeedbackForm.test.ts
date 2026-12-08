// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import TutorialFeedbackForm from './TutorialFeedbackForm.vue'

describe('TutorialFeedbackForm (#3149)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
    delete document.documentElement.dataset.authenticated
    document.documentElement.dataset.pageSlug = 'abap-create-project'
    document.documentElement.dataset.pageTitle = 'Create an ABAP Project'
  })

  it('clarifies that comments keep identity hidden and shows the question nudge when a blocker/question is typed', async () => {
    const wrapper = mount(TutorialFeedbackForm, {
      props: { slug: 'abap-create-project', onClose: () => {} },
    })
    expect(wrapper.text()).toContain('Additional comments (private to author — your identity stays hidden)')
    expect(wrapper.find('[data-testid="signin-reply-hint"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="question-nudge"]').exists()).toBe(false)

    await wrapper.find('textarea').setValue('I am stuck on step 3 and getting an error connecting to ADT')
    const nudge = wrapper.find('[data-testid="question-nudge"]')
    expect(nudge.exists()).toBe(true)

    const ghLink = nudge.find('a')
    expect(ghLink.attributes('href')).toContain('https://github.com/sap-tutorials/Tutorials/issues/new')
    const body = new URL(ghLink.attributes('href')!).searchParams.get('body') || ''
    expect(body).toContain('I am stuck on step 3 and getting an error connecting to ADT')
  })

  it('shows the blind-reply opt-in checkbox immediately when authenticated (#3149 Phase 2)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
    const wrapper = mount(TutorialFeedbackForm, {
      props: { slug: 'abap-create-project', onClose: () => {} },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="allow-author-reply"]').exists()).toBe(true)
  })
})
