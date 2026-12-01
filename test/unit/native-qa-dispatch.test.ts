import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { parse } from 'yaml'
import { createRequire } from 'node:module'
const { checkWorkflowSource } = createRequire(import.meta.url)('../../scripts/check-workflow-pins.cjs')

const workflow = parse(readFileSync(new URL('../../.github/workflows/notify-qa.yml.template', import.meta.url), 'utf8'))
const step = workflow.jobs.notify.steps.find((entry: any) => entry.name === 'Fire repository_dispatch')
const code = step.run.trim().split('\n').slice(1, -1).join('\n')
const env = { GH_TOKEN: 'test-token', SOURCE_REPOSITORY: 'sap-tutorials/example-Contribution',
  SOURCE_SHA: 'a'.repeat(40), TUTORIAL_SLUG: '', TUTORIAL_SLUGS: '' }
function execute(overrides: Record<string, string> = {}, status = 204) {
  const fetch = vi.fn(async () => ({ status }))
  const result = new Script('(async () => {\n' + code + '\n})()').runInNewContext({
    process: { env: { ...env, ...overrides } }, fetch, AbortSignal, console: { log: vi.fn() },
  })
  return { fetch, result }
}
describe('native QA dispatch template', () => {
  it.each([['', ''], ['tutorial-a', ''], ['', 'tutorial-a,tutorial-b']])('preserves the event and %s/%s scope', async (slug, slugs) => {
    const { fetch, result } = execute({ TUTORIAL_SLUG: slug, TUTORIAL_SLUGS: slugs })
    await result
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, options] = fetch.mock.calls[0] as any
    expect(url).toBe('https://api.github.com/repos/sap-tutorials/tutorials-ims/dispatches')
    expect(JSON.parse(options.body)).toEqual({ event_type: 'tutorial-qa-updated', client_payload: {
      repo: env.SOURCE_REPOSITORY, sha: env.SOURCE_SHA, slug, slugs,
    } })
    expect(options.method).toBe('POST')
    expect(options.headers.Authorization).toBe('Bearer test-token')
    expect(options.redirect).toBe('error')
    expect(options.signal).toBeDefined()
  })
  it.each([
    { GH_TOKEN: '' }, { SOURCE_REPOSITORY: 'invalid\nrepository' }, { SOURCE_SHA: 'main' },
    { TUTORIAL_SLUG: 'a', TUTORIAL_SLUGS: 'b,c' }, { TUTORIAL_SLUG: 'a"}; malicious()' },
    { TUTORIAL_SLUGS: 'a,,b' }, { TUTORIAL_SLUGS: Array(21).fill('a').join(',') },
    { TUTORIAL_SLUG: 'tutorial-a\n' }, { SOURCE_REPOSITORY: 'sap-tutorials/example\n' },
    { SOURCE_SHA: 'a'.repeat(40) + '\n' },
  ])('rejects invalid metadata or scope before an API call: %j', async overrides => {
    const { fetch, result } = execute(overrides)
    await expect(result).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })
  it('fails on an API error without printing the token', async () => {
    await expect(execute({}, 401).result).rejects.toThrow('QA repository dispatch returned HTTP 401')
  })
  it('retains the App/PAT credential selection and has no external dispatch Action', () => {
    expect(step.env.GH_TOKEN).toBe('${{ steps.app-token.outputs.token || secrets.TUTORIALS_POC_DISPATCH_TOKEN }}')
    expect(step.uses).toBeUndefined()
    expect(workflow.jobs.notify.steps.some((entry: any) => entry.uses?.startsWith('peter-evans/'))).toBe(false)
  })
  it('blocks reintroduction of a pinned external wrapper in notify templates', () => {
    const source = 'jobs:\n  notify:\n    steps:\n      - uses: peter-evans/repository-dispatch@' + 'a'.repeat(40) + '\n'
    expect(checkWorkflowSource(source, '.github/workflows/notify-qa.yml.template')).toHaveLength(1)
  })
})
