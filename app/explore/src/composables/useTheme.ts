// app/explore/src/composables/useTheme.ts
//
// Reactively tracks <html data-theme="sap_horizon | sap_horizon_dark">
// set by Hugo's global ShellBar theme toggle (#3497).

import { onMounted, onUnmounted, ref } from 'vue'
import type { HorizonTheme } from '../types'

function readDocumentTheme(): HorizonTheme {
  if (typeof document === 'undefined') return 'sap_horizon'
  const attr = document.documentElement.getAttribute('data-theme') || ''
  return attr.includes('dark') ? 'sap_horizon_dark' : 'sap_horizon'
}

export function useTheme() {
  const theme = ref<HorizonTheme>(readDocumentTheme())
  let observer: MutationObserver | null = null

  onMounted(() => {
    theme.value = readDocumentTheme()
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
    observer = new MutationObserver(() => {
      theme.value = readDocumentTheme()
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
  })

  onUnmounted(() => {
    observer?.disconnect()
    observer = null
  })

  return { theme }
}
