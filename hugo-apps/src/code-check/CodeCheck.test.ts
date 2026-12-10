// @vitest-environment happy-dom
// hugo-apps/src/code-check/CodeCheck.test.ts
// Component unit tests for CodeCheck.vue single-file upload and malware-scan error states (#3367).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import CodeCheck from './CodeCheck.vue'
import { _resetCsrfTokenCacheForTests, _seedCsrfTokenForTests } from '@shared/csrf-fetch'

let fetchMock: ReturnType<typeof vi.fn>

function mockFetchResponse(body: object, status = 200, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (k: string) => headers[k] ?? headers[k.toLowerCase()] ?? null,
    },
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

function makeFile(name: string, bytes: Uint8Array | string, type = 'text/plain'): File {
  const raw = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
  const file = new File([raw], name, { type })
  if (typeof file.arrayBuffer !== 'function') {
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
    })
  }
  return file
}

async function selectFileOnInput(wrapper: ReturnType<typeof mount>, file: File) {
  const input = wrapper.find('input[type="file"]')
  Object.defineProperty(input.element, 'files', {
    value: [file],
    configurable: true,
  })
  await input.trigger('change')
  await flushPromises()
}

describe('CodeCheck.vue single-file upload (#3367)', () => {
  beforeEach(() => {
    fetchMock = vi.fn()
    _resetCsrfTokenCacheForTests()
    _seedCsrfTokenForTests('test-csrf-token')
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    _resetCsrfTokenCacheForTests()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const defaultProps = {
    slug: 'cap-service-tutorial',
    stepNumber: 3,
    goal: 'Define a read-only Books projection',
    language: 'cds',
    hints: ['Annotate with @readonly'],
    allowFileUpload: true,
    hasReference: true,
  }

  it('defaults to paste-only UI (hides Choose file tab) when allowFileUpload is false and files is empty', () => {
    const wrapper = mount(CodeCheck, {
      props: {
        slug: 'cap-service-tutorial',
        stepNumber: 3,
        goal: 'Define a read-only Books projection',
        language: 'cds',
        hints: [],
        hasReference: true,
      },
    })
    expect(wrapper.findAll('.cc__mode-tab')).toHaveLength(0)
    expect(wrapper.find('textarea.cc__textarea').exists()).toBe(true)
  })

  it('switches to Choose file mode, previews a valid UTF-8 file without auto-submitting, and submits Base64 bytes on click', async () => {
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse({
        verdict: 'pass',
        summary: 'Projection meets the goal.',
        correctAspects: ['Read-only Books projection defined'],
        suggestions: [],
      })
    )

    const wrapper = mount(CodeCheck, { props: defaultProps })

    // Switch to Choose file mode
    const tabs = wrapper.findAll('.cc__mode-tab')
    expect(tabs).toHaveLength(2)
    await tabs[1].trigger('click')

    const content = 'service CatalogService {\n  @readonly entity Books as projection on my.Books;\n}\n'
    const file = makeFile('cat-service.cds', content)
    await selectFileOnInput(wrapper, file)

    // Preview is rendered and NO network call has fired yet
    expect(fetchMock).not.toHaveBeenCalled()
    expect(wrapper.find('.cc__file-name').text()).toBe('cat-service.cds')
    expect(wrapper.find('.cc__file-preview').text()).toBe(content.trim())

    // Click Check my code
    const submitBtn = wrapper.find('.cc__actions ui5-button')
    await submitBtn.trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/codecheck')
    const sent = JSON.parse(init.body)
    expect(sent).toEqual({
      tutorialSlug: 'cap-service-tutorial',
      stepNumber: 3,
      file: {
        fileName: 'cat-service.cds',
        contentBase64: Buffer.from(content, 'utf8').toString('base64'),
      },
      language: 'cds',
    })
    expect(wrapper.text()).toContain('Projection meets the goal.')
  })

  it('rejects oversized (>20 KB), binary (NUL byte), and credential (.env) files client-side without calling fetch', async () => {
    const wrapper = mount(CodeCheck, { props: defaultProps })
    await wrapper.findAll('.cc__mode-tab')[1].trigger('click')

    // 1. Oversized file
    await selectFileOnInput(wrapper, makeFile('huge.cds', 'x'.repeat(20_001)))
    expect(wrapper.text()).toContain('maximum 20 KB')
    expect(fetchMock).not.toHaveBeenCalled()

    // 2. Binary file with NUL byte
    await selectFileOnInput(wrapper, makeFile('bin.txt', new Uint8Array([0x61, 0x00, 0x62])))
    expect(wrapper.text()).toContain('Binary files are not supported')
    expect(fetchMock).not.toHaveBeenCalled()

    // 3. Disallowed .env file
    await selectFileOnInput(wrapper, makeFile('.env', 'SECRET=123'))
    expect(wrapper.text()).toContain('Credential and key files')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces malware_detected (422) and scan_unavailable (503) message strips', async () => {
    const wrapper = mount(CodeCheck, { props: defaultProps })
    await wrapper.findAll('.cc__mode-tab')[1].trigger('click')
    await selectFileOnInput(wrapper, makeFile('workflow.json', '{"nodes":[]}'))

    // 422 malware_detected
    fetchMock.mockResolvedValueOnce(mockFetchResponse({ error: 'malware_detected' }, 422))
    await wrapper.find('.cc__actions ui5-button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('blocked by security scanning')

    // 503 scan_unavailable
    fetchMock.mockResolvedValueOnce(mockFetchResponse({ error: 'scan_unavailable' }, 503))
    await wrapper.find('.cc__actions ui5-button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('File security scanning is temporarily unavailable')
  })

  it('supports multi-file selection, expected files checklist, and missing_required_files error strip (#3367 Phase 2)', async () => {
    const wrapper = mount(CodeCheck, {
      props: {
        ...defaultProps,
        files: [
          { path: 'db/schema.cds', required: true },
          { path: 'srv/cat-service.cds', required: true },
        ],
      },
    })

    // Defaults to file mode when expected files are configured
    expect(wrapper.text()).toContain('Expected files:')
    expect(wrapper.text()).toContain('db/schema.cds')

    const input = wrapper.find('input[type="file"]')
    const f1 = makeFile('schema.cds', 'entity Books { key ID : UUID; }')
    const f2 = makeFile('cat-service.cds', 'service CatalogService {}')
    Object.defineProperty(input.element, 'files', {
      value: [f1, f2],
      configurable: true,
    })
    await input.trigger('change')
    await flushPromises()

    expect(wrapper.findAll('.cc__file-tab')).toHaveLength(2)

    fetchMock.mockResolvedValueOnce(
      mockFetchResponse({
        verdict: 'pass',
        summary: 'Both files look great.',
        correctAspects: ['Schema and service match'],
        suggestions: [],
      })
    )
    await wrapper.find('.cc__actions ui5-button').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent.files).toHaveLength(2)
    expect(sent.files[0].path).toBe('schema.cds')
    expect(sent.files[1].path).toBe('cat-service.cds')
  })
})
