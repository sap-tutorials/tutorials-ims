// app/explore/src/composables/useViewport.ts

import { ref, onMounted, onUnmounted } from 'vue'

const MOBILE_MAX = 768

export function useViewport() {
  const isMobile = ref(typeof window !== 'undefined' ? window.innerWidth < MOBILE_MAX : false)

  function update() {
    isMobile.value = window.innerWidth < MOBILE_MAX
  }

  onMounted(() => {
    update()
    window.addEventListener('resize', update, { passive: true })
  })

  onUnmounted(() => {
    window.removeEventListener('resize', update)
  })

  return { isMobile }
}
