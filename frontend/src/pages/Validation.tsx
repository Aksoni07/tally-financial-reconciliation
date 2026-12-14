import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleCheck,
  Database,
  FileSearch,
  HelpCircle,
  Landmark,
  Link2,
  Loader2,
  Play,
  Search,
  XCircle,
} from "lucide-react";
import {
  getSnapshots,
  postValidate,
  type ReportType,
  type SnapshotSummary,
  type ValidationResponse,
} from "../lib/api";
import { useSelectedCompany } from "../state/SelectedCompanyContext";
import { useSessionState } from "../lib/viewState";
import { StatusBadge, toneForStatus } from "../components/StatusBadge";
import { ValidationDetailTable } from "../components/ValidationDetailTable";
import { formatTallyDate, formatFetchedDate } from "../lib/format";

const dateRange = (from: string, to: string): string => `${formatTallyDate(from)} – ${formatTallyDate(to)}`;

const STATUS_ICONS: Record<ValidationResponse["status"], typeof CheckCircle2> =
  {
    PASS: CheckCircle2,
    FAIL: XCircle,
    INCONCLUSIVE: HelpCircle,
    ERROR: AlertTriangle,
  };

export function Validation() {
  const { selectedCompany } = useSelectedCompany();
  const queryClient = useQueryClient();
  // Persisted per tab so returning from a voucher/ledger drill-down keeps the selection.
  const [reportType, setReportType] = useSessionState<ReportType>("val.reportType", "PROFIT_AND_LOSS");
  const [selectedId, setSelectedId] = useSessionState<number | null>("val.selectedId", null);
  const [search, setSearch] = useSessionState("val.search", "");
  // Reset selection only when company or report type actually changes, not on mount.
  const prevResetKey = useRef(`${selectedCompany}|${reportType}`);
  useEffect(() => {
    const key = `${selectedCompany}|${reportType}`;
    if (prevResetKey.current !== key) {
      prevResetKey.current = key;
      setSelectedId(null);
      setSearch("");
    }
  }, [selectedCompany, reportType, setSelectedId, setSearch]);
  const snapshots = useQuery({
    queryKey: ["snapshots", "validation-eligible", selectedCompany, reportType],
    queryFn: () =>
      getSnapshots({
        companyName: selectedCompany ?? undefined,
        reportType,
        status: "OK",
        limit: 20,
      }),
    enabled: selectedCompany !== null,
  });
  const filtered = useMemo(
    () =>
      (snapshots.data?.snapshots ?? []).filter(
        (s) =>
          !search.trim() ||
          `${s.id} ${s.companyName} ${s.fromDate} ${s.toDate} ${s.periodLabel ?? ""}`
            .toLowerCase()
            .includes(search.trim().toLowerCase()),
      ),
    [snapshots.data, search],
  );
  const submittingRef = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const mutation = useMutation({
    mutationFn: postValidate,
    // Cached by snapshot id so the result survives navigating to a line's vouchers and back.
    onSuccess: (data, variables) => { queryClient.setQueryData(["validate-result", variables.snapshotId], data); },
    onSettled: () => {
      submittingRef.current = false;
      setIsSubmitting(false);
    },
  });
  // No GET endpoint for a validation result; enabled:false just reads what the mutation cached.
  const cachedResult = useQuery<ValidationResponse>({
    queryKey: ["validate-result", selectedId],
    queryFn: async () => { throw new Error("unreachable"); },
    enabled: false, gcTime: Infinity, staleTime: Infinity,
  }).data;
  const displayedResult = mutation.isError ? undefined : (mutation.data ?? cachedResult);
  const busy = isSubmitting || mutation.isPending;
  const selected =
    snapshots.data?.snapshots.find((s) => s.id === selectedId) ?? null;
  function selectSnapshot(id: number) {
    setSelectedId(id);
    mutation.reset();
  }
  function runValidation() {
    if (selectedId === null || submittingRef.current || mutation.isPending)
      return;
    submittingRef.current = true;
    setIsSubmitting(true);
    mutation.mutate({ snapshotId: selectedId });
  }
  return (
    <div className="max-w-7xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-[14.5px] text-slate-500">
          Compare a stored P&amp;L or Balance Sheet snapshot against a fresh
          fetch from TallyPrime.
        </p>
      </header>
      {!selectedCompany ? (
        <EmptyCompany />
      ) : (
        <>
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(22rem,0.9fr)]">
            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
                <div>
                  <h2 className="text-[15px] font-bold text-slate-950">
                    Select a snapshot to validate for {selectedCompany}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Only snapshots with status OK are eligible — validation
                    needs stored figures to compare against.
                  </p>
                </div>
                <Tabs reportType={reportType} setReportType={setReportType} />
              </div>
              <div className="flex items-center gap-3 border-b border-slate-100 px-3 py-2">
                <label className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full rounded-md border border-slate-300 bg-slate-50 py-1.5 pl-9 pr-3 text-sm outline-none placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-100"
                    placeholder="Search by snapshot ID or period..."
                  />
                </label>
                <span className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600">
                  OK snapshots
                </span>
              </div>
              <SnapshotList
                loading={snapshots.isLoading}
                error={snapshots.isError ? snapshots.error : null}
                snapshots={filtered}
                selectedId={selectedId}
                reportType={reportType}
                searched={!!search.trim()}
                onSelect={selectSnapshot}
              />
            </section>
            <section className="min-h-[310px] rounded-xl border border-slate-200 bg-white shadow-sm">
              {selected ? (
                <SelectedPanel
                  snapshot={selected}
                  busy={busy}
                  onValidate={runValidation}
                />
              ) : (
                <EmptySelection />
              )}
            </section>
          </div>
          {mutation.isError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              <b className="flex items-center gap-1.5">
                <AlertTriangle className="size-4" />
                Validation request failed
              </b>
              <p className="mt-1">
                {mutation.error instanceof Error
                  ? mutation.error.message
                  : "Unknown error."}
              </p>
            </div>
          )}
          {displayedResult && <Results result={displayedResult} />}
        </>
      )}
    </div>
  );
}

function Tabs({
  reportType,
  setReportType,
}: {
  reportType: ReportType;
  setReportType: (t: ReportType) => void;
}) {
  return (
    <div className="flex overflow-hidden rounded-md border border-slate-300 text-xs font-semibold">
      <button
        type="button"
        onClick={() => setReportType("PROFIT_AND_LOSS")}
        className={`px-3 py-2 ${reportType === "PROFIT_AND_LOSS" ? "bg-blue-600 text-white" : "text-slate-700 hover:bg-slate-50"}`}
      >
        Profit &amp; Loss
      </button>
      <button
        type="button"
        onClick={() => setReportType("BALANCE_SHEET")}
        className={`border-l border-slate-300 px-3 py-2 ${reportType === "BALANCE_SHEET" ? "bg-blue-600 text-white" : "text-slate-700 hover:bg-slate-50"}`}
      >
        Balance Sheet
      </button>
    </div>
  );
}
function SnapshotList({
  loading,
  error,
  snapshots,
  selectedId,
  reportType,
  searched,
  onSelect,
}: {
  loading: boolean;
  error: unknown;
  snapshots: SnapshotSummary[];
  selectedId: number | null;
  reportType: ReportType;
  searched: boolean;
  onSelect: (id: number) => void;
}) {
  if (loading)
    return (
      <div className="flex items-center gap-2 p-8 text-sm text-slate-400">
        <Loader2 className="size-4 animate-spin" />
        Loading snapshots...
      </div>
    );
  if (error)
    return (
      <div className="flex items-center gap-2 p-5 text-sm text-red-700">
        <AlertTriangle className="size-4" />
        {error instanceof Error ? error.message : "Failed to load snapshots."}
      </div>
    );
  if (!snapshots.length)
    return (
      <div className="p-9 text-center">
        <FileSearch className="mx-auto size-7 text-slate-300" />
        <p className="mt-3 text-sm font-semibold text-slate-700">
          {searched ? "No matching snapshots" : "No completed snapshots yet"}
        </p>
        <p className="mt-1 text-sm text-slate-400">
          {searched
            ? "Try a different ID or reporting period."
            : `No OK ${reportType === "PROFIT_AND_LOSS" ? "P&L" : "Balance Sheet"} snapshots found. Extract one first, then return here to validate it.`}
        </p>
      </div>
    );
  return (
    <ul className="divide-y divide-slate-100 px-2 py-1">
      {snapshots.map((s) => (
        <li key={s.id}>
          <button
            type="button"
            onClick={() => onSelect(s.id)}
            className={`grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-3 rounded-md px-3 py-2 text-left text-sm transition ${selectedId === s.id ? "border-l-[3px] border-blue-600 bg-blue-50 pl-2.5" : "hover:bg-slate-50"}`}
          >
            <b className="text-slate-950">#{s.id}</b>
            <span className="truncate text-slate-600">
              <b className="font-medium text-slate-800">{s.companyName}</b>
              <span className="mx-2 text-slate-300">—</span>
              {dateRange(s.fromDate, s.toDate)}
            </span>
            <StatusBadge label={s.status} tone="success" />
            {selectedId === s.id ? (
              <span className="flex size-5 items-center justify-center rounded-full bg-blue-600 text-white">
                <Check className="size-3" />
              </span>
            ) : (
              <ChevronRight className="size-4 text-slate-500" />
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}
function SelectedPanel({
  snapshot,
  busy,
  onValidate,
}: {
  snapshot: SnapshotSummary;
  busy: boolean;
  onValidate: () => void;
}) {
  return (
    <div className="p-5">
      <div className="flex items-center justify-between border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs text-slate-400">Snapshot ID</p>
          <h2 className="mt-0.5 text-lg font-bold text-slate-950">
            Snapshot #{snapshot.id}
          </h2>
          <span className="sr-only">{snapshot.companyName}</span>
        </div>
        <Link
          to={`/reports/${snapshot.id}`}
          className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600"
        >
          <Link2 className="size-3.5" />
          View snapshot ↗
        </Link>
      </div>
      <dl className="divide-y divide-slate-200">
        <Row icon={Landmark} label="Company">
          {snapshot.companyName}
        </Row>
        <Row icon={CalendarDays} label="Reporting period">
          {dateRange(snapshot.fromDate, snapshot.toDate)}
        </Row>
        <Row icon={Database} label="Extraction status">
          <StatusBadge label={snapshot.status} tone="success" />
        </Row>
        <Row icon={CalendarDays} label="Extracted at">
          {snapshot.fetchedAt ? formatFetchedDate(snapshot.fetchedAt) : "--"}
        </Row>
      </dl>
      <div className="border-t border-slate-200 pt-4">
        <button
          type="button"
          onClick={onValidate}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-8 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-60"
        >
          <Play className="size-4" fill="currentColor" />
          {busy ? "Validating snapshot..." : "Run validation"}
        </button>
      </div>
    </div>
  );
}
function Row({
  icon: Icon,
  label,
  children,
}: {
  icon: typeof Landmark;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[1.25rem_9.5rem_1fr] items-center gap-3 py-3 text-sm">
      <Icon className="size-4 text-slate-500" />
      <dt className="text-slate-600">{label}</dt>
      <dd className="font-medium text-slate-900">{children}</dd>
    </div>
  );
}
function EmptyCompany() {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-sm">
      <Landmark className="mx-auto size-8 text-slate-300" />
      <p className="mt-3 text-sm font-semibold text-slate-700">
        Choose a company to begin
      </p>
      <p className="mt-1 text-sm text-slate-400">
        Select a company on Tally Connection first.
      </p>
    </div>
  );
}
function EmptySelection() {
  return (
    <div className="flex min-h-[310px] flex-col items-center justify-center p-8 text-center">
      <CircleCheck className="size-9 text-slate-200" />
      <p className="mt-3 text-sm font-semibold text-slate-600">
        Select a snapshot
      </p>
      <p className="mt-1 text-xs text-slate-400">
        Its details and validation action will appear here.
      </p>
    </div>
  );
}
function Results({ result }: { result: ValidationResponse }) {
  const Icon = STATUS_ICONS[result.status];
  const lines = [...result.details, ...(result.detail?.lines ?? [])];
  const pass = result.status === "PASS";
  const tone = pass
    ? "bg-emerald-50 text-emerald-800"
    : result.status === "FAIL"
      ? "bg-red-50 text-red-800"
      : "bg-amber-50 text-amber-800";
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="text-xl font-bold text-slate-950">Validation Results</h2>
        <StatusBadge
          label={result.status}
          tone={toneForStatus(result.status)}
        />
        <span className="hidden h-5 border-l border-slate-200 sm:block" />
        <span className="text-sm text-slate-600">
          Validation run{" "}
          <b className="ml-1 text-slate-900">#{result.validationRunId}</b>
        </span>
        <span className="text-sm text-slate-500">{result.validatedAt}</span>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Metric
          label="Numeric matches"
          value={result.matched}
          icon={CheckCircle2}
          color="green"
        />
        <Metric
          label="Mismatches"
          value={result.mismatches}
          icon={XCircle}
          color="red"
        />
        <Metric
          label="Only in database"
          value={result.onlyInDb}
          icon={Database}
          color="blue"
        />
        <Metric
          label="Only in Tally"
          value={result.onlyInTally}
          icon={FileSearch}
          color="blue"
        />
        <Metric
          label="Null-to-null"
          value={result.nullMatches}
          icon={Link2}
          color="blue"
        />
      </div>
      <p
        className={`mt-4 flex items-start gap-2 rounded-md px-3 py-2.5 text-sm ${tone}`}
      >
        <Icon className="mt-0.5 size-4 shrink-0" />
        {pass
          ? "Stored lines match the fresh Tally response for this request. Null-to-null lines are not numerically verified."
          : result.status === "FAIL"
            ? "One or more stored lines differ from the fresh Tally response. Review the comparison below."
            : (result.inconclusiveReason ??
              "Validation could not be completed.")}
      </p>
      {result.snapshotId !== result.requestedSnapshotId && (
        <p className="mt-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          You selected snapshot #{result.requestedSnapshotId}, but validation reported snapshot{" "}
          <Link to={`/reports/${result.snapshotId}`} className="font-semibold underline">
            #{result.snapshotId}
          </Link>{" "}
          instead. Treat this result as invalid and report it.
        </p>
      )}
      <div className="mt-3">
        <ValidationDetailTable lines={lines} snapshotId={result.snapshotId} />
      </div>
    </section>
  );
}
function Metric({
  label,
  value,
  icon: Icon,
  color,
}: {
  label: string;
  value: number;
  icon: typeof Database;
  color: "green" | "red" | "blue";
}) {
  const palette =
    color === "green"
      ? "border-emerald-100 bg-emerald-50 text-emerald-700"
      : color === "red"
        ? "border-red-100 bg-red-50 text-red-700"
        : "border-blue-100 bg-blue-50 text-blue-700";
  return (
    <div className={`flex items-center gap-3 rounded-md border p-3 ${palette}`}>
      <span className="rounded-full bg-white/60 p-2">
        <Icon className="size-4" />
      </span>
      <div>
        <p className="text-xl font-bold leading-none text-slate-950">{value}</p>
        <p className="mt-1 text-xs text-slate-600">{label}</p>
      </div>
    </div>
  );
}
