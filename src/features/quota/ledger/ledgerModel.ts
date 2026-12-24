import type { TFunction } from 'i18next';
import { getQuotaCacheKey, getQuotaDisplayName } from '@/utils/quota/identity';
import { normalizeRecentRequestAuthIndex } from '@/utils/recentRequests';
import { MINUTE_MS } from '@/utils/time/durations';
import type { QuotaFileEntry } from '../logic';
import type { QuotaCardState } from '../providers';
import type { QuotaProviderType, QuotaStore } from '../providers/types';
import {
  POOL_PROVIDERS,
  POOL_WINDOW_ID,
  WEEK_HOURS,
  type WindowLike,
  poolCredentialOf,
  summarizePool,
  type PoolCredential,
  type PoolProvider,
  type PoolSummary,
} from '../pool';

export type LedgerProvider = 'claude' | 'codex';

export const isLedgerProvider = (type: QuotaProviderType): type is LedgerProvider =>
  type === 'claude' || type === 'codex';

export interface LedgerColumn {
  windowId: string;
  labelKey: string;
}

export const LEDGER_COLUMNS: Record<LedgerProvider, readonly [LedgerColumn, LedgerColumn]> = {
  claude: [
    { windowId: 'seven-day', labelKey: 'claude_quota.seven_day' },
    { windowId: 'seven-day-fable', labelKey: 'claude_quota.seven_day_fable' },
  ],
  codex: [
    { windowId: 'weekly', labelKey: 'codex_quota.secondary_window' },
    { windowId: 'five-hour', labelKey: 'codex_quota.primary_window' },
  ],
};

/** A limit under this much left reads "Low". */
export const LOW_LEFT_PERCENT = 15;

export type PoolEntry = {
  [P in PoolProvider]: {
    provider: P;
    entry: QuotaFileEntry;
    quota: QuotaStore[`${P}Quota`][string] | undefined;
  };
}[PoolProvider];

export type LedgerEntry = Extract<PoolEntry, { provider: LedgerProvider }>;

/** The quota store erases provider state types. The entry's provider restores them, here only. */
export function toPoolEntry(
  entry: QuotaFileEntry,
  quota: QuotaCardState | undefined
): PoolEntry | null {
  const provider = POOL_PROVIDERS.find((candidate) => candidate === entry.type);
  return provider ? ({ provider, entry, quota } as PoolEntry) : null;
}

function poolWindows({ provider, quota }: PoolEntry): readonly WindowLike[] {
  if (!quota) return [];
  switch (provider) {
    case 'claude':
    case 'codex':
      return quota.windows;
    case 'antigravity':
      return quota.groups.flatMap(({ id, buckets }) => {
        const weekly = buckets.find((bucket) => bucket.periodHours === WEEK_HOURS);
        return weekly
          ? [
              {
                id,
                usedPercent: 100 - weekly.remainingFraction * 100,
                resetAtMs: weekly.resetAtMs,
                periodHours: weekly.periodHours,
              },
            ]
          : [];
      });
    case 'kimi': {
      const row = quota.rows.find(({ id }) => id === POOL_WINDOW_ID.kimi);
      if (!row || row.limit <= 0 || row.periodHours !== WEEK_HOURS) return [];
      return [
        {
          id: row.id,
          usedPercent: (row.used / row.limit) * 100,
          resetAtMs: row.resetAtMs,
          periodHours: row.periodHours,
        },
      ];
    }
    case 'xai': {
      const { billing } = quota;
      if (billing?.periodType !== 'weekly') return [];
      return [
        {
          id: POOL_WINDOW_ID.xai,
          usedPercent: billing.usagePercent,
          resetAtMs: billing.resetAtMs,
          periodHours: billing.periodHours,
        },
      ];
    }
  }
}

export interface LedgerLimit {
  leftPercent: number;
  resetAtMs: number | null;
  low: boolean;
}

export function ledgerLimit(ledger: LedgerEntry, windowId: string): LedgerLimit | null {
  const window = ledger.quota?.windows.find((candidate) => candidate.id === windowId);
  if (!window || window.usedPercent === null) return null;
  const leftPercent = Math.round(Math.min(100, Math.max(0, 100 - window.usedPercent)));
  return {
    leftPercent,
    resetAtMs: window.resetAtMs ?? null,
    low: leftPercent < LOW_LEFT_PERCENT,
  };
}

/** The pool of one provider's enabled logins on one window as of `nowMs`. */
export function ledgerPool(
  entries: readonly PoolEntry[],
  windowId: string,
  nowMs: number
): PoolSummary {
  const credentials = entries
    .filter((ledger) => !ledger.entry.file.disabled)
    .map((ledger) =>
      poolCredentialOf(
        windowId,
        {
          id: getQuotaCacheKey(ledger.entry.file),
          name: getQuotaDisplayName(ledger.entry.file),
          authIndex: normalizeRecentRequestAuthIndex(ledger.entry.file.authIndex),
        },
        poolWindows(ledger)
      )
    );
  const loaded = credentials.filter((credential): credential is PoolCredential => !!credential);
  return summarizePool(loaded, credentials.length - loaded.length, nowMs);
}

/** Two-unit countdown such as "19h 21m" or "2d 10h". */
export function formatSpan(t: TFunction, ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / MINUTE_MS));
  const d = Math.floor(minutes / (24 * 60));
  const h = Math.floor((minutes % (24 * 60)) / 60);
  const m = minutes % 60;
  if (d > 0) return t('quota_ledger.span_days', { d, h });
  if (h > 0) return t('quota_ledger.span_hours', { h, m });
  return t('quota_ledger.span_minutes', { m });
}

/** Weekday and clock time, such as "Wed 1:18 PM". */
export const formatWeekdayTime = (ms: number, locale?: string): string =>
  new Intl.DateTimeFormat(locale, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(
    ms
  );

/** Month and day, such as "Nov 21". */
export const formatMonthDay = (ms: number, locale?: string): string =>
  new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(ms);
