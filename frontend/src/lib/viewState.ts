import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'

// Per-tab view state (selected/expanded record, filters, pagination), persisted in sessionStorage so navigating
// into a drill-down and back restores the same view. Never stores financial data, and degrades to plain
// in-memory state if storage is blocked (e.g. private browsing).

const PREFIX = 'tally-recon.view.'

export function readViewState<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(PREFIX + key)
    if (raw === null) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function writeViewState<T>(key: string, value: T): void {
  try {
    sessionStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    // Blocked/full storage: the view just won't survive navigation.
  }
}

/** useState whose value is persisted under `key` for the browser-tab session; `key` should stay stable for the component's lifetime. */
export function useSessionState<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => readViewState(key, initial))
  useEffect(() => {
    writeViewState(key, value)
  }, [key, value])
  return [value, setValue]
}
