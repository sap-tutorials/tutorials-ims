import type { CodeCheckFileExpectation, CodeCheckSpec, PublicCodeCheckSpec } from './types.js'

const CODECHECK_MARKER = /^\[CODECHECK_(\d+)\]\s*$/
const ANY_MARKER = /^\[(VALIDATE_\d+|VALIDATE_END_\d+|AUTOAUTHOR_[^\]]+|GRADING_CONTEXT|CODECHECK_\d+|CODECHECK_END_\d+|ASSERT_\d+|CHALLENGE_[^\]]+)\]\s*$/
const MAX_EXPECTED_FILES = 5

export function parseCodeCheckBlocks(content: string): Map<number, CodeCheckSpec> {
  const result = new Map<number, CodeCheckSpec>()
  const lines = content.split('\n')
  let currentNum: number | null = null
  let blockLines: string[] = []

  const flush = () => {
    if (currentNum === null) return
    const spec = parseBlock(blockLines, currentNum)
    if (spec) result.set(currentNum, spec)
    currentNum = null
    blockLines = []
  }

  for (const line of lines) {
    const cc = line.match(CODECHECK_MARKER)
    if (cc) { flush(); currentNum = parseInt(cc[1], 10); continue }
    if (ANY_MARKER.test(line)) { flush(); continue }   // hit a sibling block — close ours
    if (currentNum !== null) blockLines.push(line)
  }
  flush()
  return result
}

function normalizeRelativeFilePath(rawPath: string): string | null {
  const normalized = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized || normalized.startsWith('/') || normalized.includes('..') || normalized.includes('\0')) {
    return null
  }
  return normalized
}

function parseFilesSection(rawFiles: string): CodeCheckFileExpectation[] | undefined {
  if (!rawFiles) return undefined
  const seen = new Set<string>()
  const out: CodeCheckFileExpectation[] = []

  for (const line of rawFiles.split('\n')) {
    const cleaned = line.replace(/^[-*]\s*/, '').trim()
    if (!cleaned) continue

    let isOptional = false
    let pathPart = cleaned
    const optMatch = cleaned.match(/^(.*?)\s*\(\s*(optional|required)\s*\)\s*$/i)
    if (optMatch) {
      pathPart = optMatch[1].trim()
      isOptional = optMatch[2].toLowerCase() === 'optional'
    } else if (cleaned.endsWith('?')) {
      pathPart = cleaned.slice(0, -1).trim()
      isOptional = true
    }

    const safePath = normalizeRelativeFilePath(pathPart)
    if (!safePath) continue
    const lowerKey = safePath.toLowerCase()
    if (seen.has(lowerKey)) continue
    seen.add(lowerKey)

    out.push({ path: safePath, required: !isOptional })
    if (out.length >= MAX_EXPECTED_FILES) break
  }

  return out.length > 0 ? out : undefined
}

function parseOptInFileUpload(raw: string, hasFiles: boolean): boolean {
  if (hasFiles) return true
  const allowSection = section(raw, 'AllowFileUpload') || section(raw, 'FileUpload')
  if (!allowSection) return false
  const normalized = allowSection.trim().toLowerCase()
  return normalized === 'true' || normalized === 'yes' || normalized === '1' || normalized === 'enabled'
}

function parseBlock(lines: string[], stepNumber: number): CodeCheckSpec | null {
  const raw = lines.join('\n')
  const goal = section(raw, 'Goal')
  if (!goal) return null
  const language = section(raw, 'Language') || undefined
  const hintsRaw = section(raw, 'Hints')
  const hints = hintsRaw
    ? hintsRaw.split('\n').map(l => l.replace(/^[-*]\s*/, '').trim()).filter(Boolean)
    : undefined
  const files = parseFilesSection(section(raw, 'Files'))
  const allowFileUpload = parseOptInFileUpload(raw, Boolean(files && files.length > 0))
  const referenceSolution = section(raw, 'ReferenceSolution') || undefined
  return {
    stepNumber,
    goal,
    language,
    hints,
    ...(allowFileUpload ? { allowFileUpload: true } : {}),
    ...(files ? { files } : {}),
    referenceSolution,
  }
}

function section(raw: string, name: string): string {
  // Match from ###Name through to the next ### heading or end-of-string.
  // No 'm' flag so '$' means true end-of-string and [\s\S]*? stops at ###.
  const re = new RegExp(`###${name}[^\n]*\n([\\s\\S]*?)(?=\n###|$)`)
  const m = raw.match(re)
  return m ? m[1].trim() : ''
}

interface StepLike { number: number; codeCheck?: PublicCodeCheckSpec }

/**
 * Mutates each step in place: attaches a trimmed PublicCodeCheckSpec when
 * the step number matches a parsed spec. Returns the full sidecar array
 * (server-only) for writing to .tutorial-cache/<slug>.codecheck.json.
 */
export function attachCodeCheckSpecs<T extends StepLike>(
  steps: T[],
  specs: Map<number, CodeCheckSpec>
): CodeCheckSpec[] {
  const sidecar: CodeCheckSpec[] = []
  for (const [stepNumber, spec] of specs) {
    const target = steps.find(s => s.number === stepNumber)
    if (!target) continue
    target.codeCheck = {
      goal: spec.goal,
      language: spec.language,
      hints: spec.hints,
      ...(spec.allowFileUpload ? { allowFileUpload: true } : {}),
      ...(spec.files ? { files: spec.files } : {}),
      hasReference: Boolean(spec.referenceSolution)
    }
    sidecar.push(spec)
  }
  return sidecar
}
