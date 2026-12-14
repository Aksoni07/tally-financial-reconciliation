import { Routes, Route, Navigate } from 'react-router-dom'
import { Layout } from './components/Layout'
import { Dashboard } from './pages/Dashboard'
import { TallyConnection } from './pages/TallyConnection'
import { ExtractReports } from './pages/ExtractReports'
import { FinancialReports } from './pages/FinancialReports'
import { PnlStatementPage } from './pages/PnlStatementPage'
import { BalanceSheetStatementPage } from './pages/BalanceSheetStatementPage'
import { SnapshotStatement } from './pages/SnapshotStatement'
import { ChartOfAccounts } from './pages/ChartOfAccounts'
import { LedgerDetail } from './pages/LedgerDetail'
import { GroupDetail } from './pages/GroupDetail'
import { GroupLedgerVouchers } from './pages/GroupLedgerVouchers'
import { StockDrilldown } from './pages/StockDrilldown'
import { Validation } from './pages/Validation'
import { Vouchers } from './pages/Vouchers'
import { VoucherDetail } from './pages/VoucherDetail'
import { Reconciliation } from './pages/Reconciliation'
import { History } from './pages/History'
import { ComingSoon } from './pages/ComingSoon'
import { NAV_ITEMS } from './lib/nav'

function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/tally-connection" element={<TallyConnection />} />
        <Route path="/extract" element={<ExtractReports />} />
        <Route path="/reports" element={<FinancialReports />} />
        <Route path="/reports/pl" element={<PnlStatementPage />} />
        <Route path="/reports/pl/history" element={<Navigate to="/reports?type=pl" replace />} />
        <Route path="/reports/bs" element={<BalanceSheetStatementPage />} />
        <Route path="/reports/bs/history" element={<Navigate to="/reports?type=bs" replace />} />
        <Route path="/reports/:id" element={<SnapshotStatement />} />
        <Route path="/reports/group/:snapshotId/:lineOrder" element={<GroupDetail />} />
        <Route path="/reports/group/:snapshotId/:lineOrder/subgroup/:groupGuid" element={<GroupDetail />} />
        <Route path="/reports/group/:snapshotId/:lineOrder/ledger/:ledgerId" element={<GroupLedgerVouchers />} />
        <Route path="/reports/:snapshotId/stock/:direction" element={<StockDrilldown />} />
        <Route path="/chart-of-accounts" element={<ChartOfAccounts />} />
        <Route path="/chart-of-accounts/history" element={<Navigate to="/chart-of-accounts" replace />} />
        <Route path="/chart-of-accounts/ledgers/:ledgerId" element={<LedgerDetail />} />
        <Route path="/validation" element={<Validation />} />
        <Route path="/vouchers" element={<Vouchers />} />
        <Route path="/vouchers/:extractionId/:voucherId" element={<VoucherDetail />} />
        <Route path="/reconciliation" element={<Reconciliation />} />
        <Route path="/history" element={<History />} />
        {NAV_ITEMS.filter((item) => item.comingSoon).map((item) => (
          <Route key={item.path} path={item.path} element={<ComingSoon title={item.label} />} />
        ))}
      </Route>
    </Routes>
  )
}

export default App
