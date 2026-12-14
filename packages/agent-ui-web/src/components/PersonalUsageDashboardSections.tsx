import {
  BreakdownPanel,
  CoverageNote,
  Stat,
  StoredSessionPanel,
} from './PersonalUsageDashboardDetails.js';

import type { Dispatch, SetStateAction } from 'react';
import type {
  TPersonalUsageDashboardState,
  TPersonalUsageReport,
  TUsageBreakdown,
} from './personal-usage-dashboard-types.js';

const number = new Intl.NumberFormat('en-US');
const PERCENT = 100;
const MINIMUM_BAR_PERCENT = 2;
const MONTH_DAY_OFFSET = 'YYYY-'.length;
const MICRO_USD_PER_USD = 1_000_000;
const CENT_DECIMAL_PLACES = 2;
const SUB_CENT_DECIMAL_PLACES = 4;
const ONE_CENT = 0.01;
const SMALLEST_SHOWN_USD = 0.0001;

/** A dollar amount in cents, or in fractions of a cent when it is under one, so a small total is never shown as zero. */
function formatCostAmount(amountMicroUsd: number): string {
  const usd = amountMicroUsd / MICRO_USD_PER_USD;
  if (usd >= ONE_CENT || amountMicroUsd === 0) return `$${usd.toFixed(CENT_DECIMAL_PLACES)}`;
  if (usd < SMALLEST_SHOWN_USD) return `<$${SMALLEST_SHOWN_USD.toFixed(SUB_CENT_DECIMAL_PLACES)}`;
  return `$${usd.toFixed(SUB_CENT_DECIMAL_PLACES)}`;
}

function StatusPanel({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="flex min-h-64 items-center justify-center rounded-2xl bg-card px-8 text-center text-[15px] text-muted-foreground">
      {children}
    </div>
  );
}

export function UsageHeader({
  period,
  setPeriod,
  requestCurrentSessionUsage,
}: {
  period: '7d' | '30d';
  setPeriod: Dispatch<SetStateAction<'7d' | '30d'>>;
  requestCurrentSessionUsage: () => void;
}): React.ReactElement {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <div className="text-[13px] font-medium text-accent">Local analytics</div>
        <h1 className="mt-1 text-[28px] font-semibold tracking-[-0.02em]">Personal usage</h1>
        <p className="mt-1 text-[15px] text-muted-foreground">
          Cross-session activity grouped by local calendar day.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={requestCurrentSessionUsage}
          className="rounded-lg bg-raised px-3 py-2 text-[13px] font-medium text-foreground hover:bg-hover"
        >
          Current session trace
        </button>
        <PeriodPicker period={period} setPeriod={setPeriod} />
      </div>
    </div>
  );
}

function PeriodPicker({
  period,
  setPeriod,
}: {
  period: '7d' | '30d';
  setPeriod: Dispatch<SetStateAction<'7d' | '30d'>>;
}): React.ReactElement {
  return (
    <div className="flex rounded-lg bg-raised p-0.5">
      {(['7d', '30d'] as const).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={period === value}
          onClick={() => setPeriod(value)}
          className={`rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors ${
            period === value
              ? 'bg-card text-foreground shadow-sm shadow-black/25'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          {value === '7d' ? '7 days' : '30 days'}
        </button>
      ))}
    </div>
  );
}

export function CurrentSessionPanel({
  state,
}: {
  state: TPersonalUsageDashboardState;
}): React.ReactElement | null {
  if (state.currentSessionUsageStatus === 'idle') return null;
  let content: React.ReactNode = null;
  if (state.currentSessionUsageStatus === 'loading') {
    content = <p className="mt-3 text-[14px] text-muted-foreground">Loading trace…</p>;
  } else if (state.currentSessionUsageStatus === 'error') {
    content = <p className="mt-3 text-[14px] text-destructive">Current trace unavailable.</p>;
  } else if (state.currentSessionUsageReport) {
    const turns = state.currentSessionUsageReport.timeline.length;
    content = (
      <p className="mt-3 text-[14px] tabular-nums text-muted-foreground">
        This session: {number.format(state.currentSessionUsageReport.totalTokens)} tokens
        {turns > 0 ? ` · ${number.format(turns)} turns` : ''}
      </p>
    );
  }
  return (
    <section className="rounded-2xl bg-card p-5" aria-label="Current session usage">
      <h2 className="text-[15px] font-semibold">Current session trace</h2>
      {content}
    </section>
  );
}

/** Only meaningful beside a shown dollar figure — "Unknown" already says nothing was priced. */
function unpricedNote(report: TPersonalUsageReport): string | null {
  const { cost } = report.totals;
  if (cost.status === 'unknown') return null;
  const count = cost.unpriced ?? 0;
  if (count === 0) return null;
  const recordWord = count === 1 ? 'usage record' : 'usage records';
  const verb = count === 1 ? 'is' : 'are';
  return `${number.format(count)} ${recordWord} without a price ${verb} not included.`;
}

function UsageStats({ report }: { report: TPersonalUsageReport }): React.ReactElement {
  const { cost: total } = report.totals;
  const cost = total.status === 'unknown' ? 'Unknown' : formatCostAmount(total.amountMicroUsd);
  const note = unpricedNote(report);
  return (
    <section aria-label="Usage totals">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Turns" value={number.format(report.totals.turns)} />
        <Stat label="Sessions" value={number.format(report.totals.sessions)} />
        <Stat label="Tokens" value={number.format(report.totals.totalTokens)} />
        <Stat
          label="Cost"
          value={cost}
          {...(total.status === 'unknown' ? {} : { note: total.status })}
        />
      </div>
      {note ? <p className="mt-2 text-[13px] text-subtle">{note}</p> : null}
    </section>
  );
}

function DailyUsageChart({ report }: { report: TPersonalUsageReport }): React.ReactElement {
  const maxTokens = report.daily.reduce(
    (maximum, day) => Math.max(maximum, day.totals.totalTokens),
    0,
  );
  return (
    <section className="rounded-2xl bg-card p-5">
      <DailyChartHeader report={report} />
      <div
        className="mt-5 flex h-44 items-end gap-1.5"
        role="img"
        aria-label="Daily token usage chart"
      >
        {report.daily.map((day) => {
          const height =
            maxTokens === 0
              ? MINIMUM_BAR_PERCENT
              : Math.max(MINIMUM_BAR_PERCENT, (day.totals.totalTokens / maxTokens) * PERCENT);
          return (
            <div
              key={day.date}
              className="group flex min-w-0 flex-1 flex-col items-center justify-end gap-2"
            >
              <div className="relative flex h-32 w-full items-end">
                <div
                  className="mx-auto w-full max-w-10 rounded-md bg-accent/75 transition-colors group-hover:bg-accent"
                  style={{ height: `${height}%` }}
                  title={`${day.date}: ${number.format(day.totals.totalTokens)} tokens`}
                />
              </div>
              <span className="truncate text-[12px] tabular-nums text-subtle">
                {day.date.slice(MONTH_DAY_OFFSET)}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function DailyChartHeader({ report }: { report: TPersonalUsageReport }): React.ReactElement {
  return (
    <div className="flex items-center justify-between gap-3">
      <div>
        <h2 className="text-[15px] font-semibold">Daily usage</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          {report.interval.startDate} → {report.interval.endDate} · {report.timezone}
        </p>
      </div>
      {report.daily.at(-1)?.partial ? (
        <span className="rounded-full bg-warning/15 px-2.5 py-1 text-[12px] font-medium text-warning">
          Partial day
        </span>
      ) : null}
    </div>
  );
}

export function PersonalUsageContent({
  state,
  breakdown,
  setBreakdown,
}: {
  state: TPersonalUsageDashboardState;
  breakdown: TUsageBreakdown;
  setBreakdown: Dispatch<SetStateAction<TUsageBreakdown>>;
}): React.ReactElement {
  const report = state.personalUsageReport;
  if (state.personalUsageStatus === 'loading' && !report) {
    return <StatusPanel>Loading local usage…</StatusPanel>;
  }
  if (state.personalUsageStatus === 'error') {
    return <StatusPanel>{state.personalUsageError ?? 'Usage report failed.'}</StatusPanel>;
  }
  if (!report || isEmptyReport(report)) {
    return <StatusPanel>No recorded usage in this period.</StatusPanel>;
  }
  return (
    <>
      <UsageStats report={report} />
      <DailyUsageChart report={report} />
      <BreakdownPanel
        state={state}
        report={report}
        breakdown={breakdown}
        setBreakdown={setBreakdown}
      />
      <StoredSessionPanel state={state} />
      <CoverageNote report={report} />
    </>
  );
}

function isEmptyReport(report: TPersonalUsageReport): boolean {
  return (
    report.totals.sessions === 0 &&
    report.totals.totalTokens === 0 &&
    report.byActivity.length === 0
  );
}
