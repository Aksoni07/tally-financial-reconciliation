import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

const STORAGE_KEY = 'tally-recon.selected-company'

function readStored(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function writeStored(value: string | null): void {
  try {
    if (value === null) {
      sessionStorage.removeItem(STORAGE_KEY)
    } else {
      sessionStorage.setItem(STORAGE_KEY, value)
    }
  } catch {
    // Private browsing / blocked storage: selection just won't survive navigation.
  }
}

interface SelectedCompanyContextValue {
  selectedCompany: string | null
  selectCompany: (name: string | null) => void
}

const SelectedCompanyContext = createContext<SelectedCompanyContextValue | null>(null)

// Tracks the company picked in the UI for this tab session; a display convenience only, since Tally's HTTP
// interface has no per-request company selector — it always answers against whatever company is open in the desktop app.
export function SelectedCompanyProvider({ children }: { children: ReactNode }) {
  const [selectedCompany, setSelectedCompany] = useState<string | null>(() => readStored())

  useEffect(() => {
    writeStored(selectedCompany)
  }, [selectedCompany])

  return (
    <SelectedCompanyContext.Provider value={{ selectedCompany, selectCompany: setSelectedCompany }}>
      {children}
    </SelectedCompanyContext.Provider>
  )
}

export function useSelectedCompany(): SelectedCompanyContextValue {
  const ctx = useContext(SelectedCompanyContext)
  if (!ctx) {
    throw new Error('useSelectedCompany must be used within a SelectedCompanyProvider')
  }
  return ctx
}
