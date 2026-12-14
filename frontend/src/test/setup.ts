import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'

afterEach(() => {
  cleanup()
  // Clear per-tab view state between tests so one test's selection can't leak into the next.
  try { sessionStorage.clear() } catch { /* jsdom without storage */ }
})
