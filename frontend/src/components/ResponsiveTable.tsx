import type { ReactNode } from 'react'

// Horizontal-scroll wrapper for wide tables. `fixed` forces column widths so long cell content wraps instead of stretching the table.
export function ResponsiveTable({ children, fixed = false }: { children: ReactNode; fixed?: boolean }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
      <table className={`w-full text-sm ${fixed ? 'table-fixed' : 'min-w-max'}`}>{children}</table>
    </div>
  )
}
