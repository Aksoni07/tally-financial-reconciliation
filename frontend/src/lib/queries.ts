import { useQuery } from '@tanstack/react-query'
import { getHealth, getTallyStatus, getCompanies } from './api'

// Shared query hooks so components using the same queryKey dedupe requests and share one cached result.

export function useHealthQuery() {
  return useQuery({ queryKey: ['health'], queryFn: getHealth, retry: false })
}

export function useTallyStatusQuery() {
  return useQuery({
    queryKey: ['tally-status'],
    queryFn: getTallyStatus,
    retry: false,
    refetchOnWindowFocus: false,
  })
}

export function useCompaniesQuery(enabled: boolean) {
  return useQuery({
    queryKey: ['companies'],
    queryFn: getCompanies,
    retry: false,
    refetchOnWindowFocus: false,
    enabled,
  })
}
