import { createApp } from 'vue'
import CodeCheck from './CodeCheck.vue'

document.querySelectorAll('.step-codecheck-mount').forEach((el) => {
  const ds = (el as HTMLElement).dataset
  let hints: string[] = []
  let files: Array<{ path: string; required: boolean }> = []
  try { hints = JSON.parse(ds.hints || '[]') } catch { /* ignore */ }
  try { files = JSON.parse(ds.files || '[]') } catch { /* ignore */ }
  createApp(CodeCheck, {
    slug: ds.slug || '',
    stepNumber: Number(ds.step || 0),
    goal: ds.goal || '',
    language: ds.language || '',
    hints,
    files,
    allowFileUpload: ds.allowFileUpload === 'true' || files.length > 0,
    hasReference: ds.hasReference === 'true'
  }).mount(el as HTMLElement)
})
