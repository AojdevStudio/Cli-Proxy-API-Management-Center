import { beforeAll, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '@/i18n';
import { QuotaLedger } from '@/features/quota/ledger/QuotaLedger';
import type { QuotaFileEntry } from '@/features/quota/logic';
import type { QuotaCardState } from '@/features/quota/providers';
import type { QuotaHistory } from '@/features/quota/history';
import {
  formatMonthDay,
  formatWeekdayTime,
  isLedgerProvider,
} from '@/features/quota/ledger/ledgerModel';
import { timelineSpan } from '@/features/quota/quotaTimelineModel';
import type { ClaudeQuotaState, CodexQuotaState } from '@/types';
import {
  buildAntigravityQuotaGroups,
  buildKimiQuotaRows,
  buildXaiBillingSummary,
} from '@/utils/quota/builders';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '@/utils/time/durations';

const now = Date.now();

const claude = (name: string): QuotaFileEntry => ({
  file: { name, type: 'claude', authIndex: `fake-${name}` },
  type: 'claude',
});

const loaded = (weeklyUsed: number, fableUsed: number, resetInMs: number): ClaudeQuotaState => ({
  status: 'success',
  planType: 'plan_max20',
  observedAt: new Date(now - 2 * 60_000).toISOString(),
  windows: [
    {
      id: 'seven-day',
      label: '7-day limit',
      usedPercent: weeklyUsed,
      resetLabel: '',
      resetAtMs: now + resetInMs,
      periodHours: 168,
    },
    {
      id: 'seven-day-fable',
      label: '7-day Fable 5',
      usedPercent: fableUsed,
      resetLabel: '',
      resetAtMs: now + resetInMs,
      periodHours: 168,
    },
  ],
});

const entries = ['claude-1.json', 'claude-2.json', 'claude-3.json', 'claude-4.json'].map(claude);
const disabledEntry: QuotaFileEntry = {
  ...claude('claude-5.json'),
  file: { ...claude('claude-5.json').file, disabled: true },
};
const quotas: Record<string, QuotaCardState> = {
  'claude-1.json': loaded(69, 42, 19 * HOUR_MS),
  'claude-2.json': loaded(14, 9, 2 * DAY_MS + 10 * HOUR_MS),
  'claude-3.json': loaded(89, 76, 4 * DAY_MS + 20 * HOUR_MS),
  'claude-5.json': loaded(0, 0, DAY_MS),
};

/** Readings that burn each login at `rate` over the default 3h window. A null rate has no reading at its start. */
const historyBurning = (rates: Record<string, number | null>): QuotaHistory => ({
  provider: 'claude',
  range: '14d',
  fromMs: now - 14 * DAY_MS,
  toMs: now,
  logins: new Map(
    Object.entries(rates).map(([name, rate]) => [
      `fake-${name}`,
      {
        readings: [
          ...(rate === null
            ? []
            : [
                {
                  observedAtMs: now - 4 * HOUR_MS,
                  confirmedAtMs: now - 4 * HOUR_MS,
                  usedPercent: 10,
                  resetAtMs: now + DAY_MS,
                },
              ]),
          {
            observedAtMs: now - 30 * MINUTE_MS,
            confirmedAtMs: now,
            usedPercent: 10 + 3 * (rate ?? 0),
            resetAtMs: now + DAY_MS,
          },
        ],
        gaps: [],
      },
    ])
  ),
});

const codexEntries = ['codex-1.json', 'codex-2.json'].map((name): QuotaFileEntry => ({
  file: { name, type: 'codex', authIndex: `fake-${name}` },
  type: 'codex',
}));

const codexQuota = (weeklyUsed: number): CodexQuotaState => ({
  status: 'success',
  windows: [
    {
      id: 'weekly',
      label: 'Weekly',
      usedPercent: weeklyUsed,
      resetLabel: '',
      resetAtMs: now + 3 * DAY_MS,
      periodHours: 168,
    },
  ],
});

const codexQuotas: Record<string, QuotaCardState> = {
  'codex-1.json': codexQuota(40),
  'codex-2.json': codexQuota(70),
};

const resetTime = new Date(now + DAY_MS).toISOString();
const poolOnly = (['antigravity', 'xai', 'kimi'] as const).map((type): QuotaFileEntry => ({
  file: { name: type + '.json', type },
  type,
}));
const [antigravity, xai, kimi] = poolOnly;
const otherQuotas = {
  'antigravity.json': {
    status: 'success',
    groups: buildAntigravityQuotaGroups({
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [{ window: 'weekly', remainingFraction: 0.82, resetTime }],
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [{ window: 'weekly', remainingFraction: 0.31, resetTime }],
        },
      ],
    }),
  },
  'xai.json': {
    status: 'success',
    billing: buildXaiBillingSummary({
      currentPeriod: { type: 'weekly', end: resetTime },
      creditUsagePercent: 23,
    }),
  },
  'kimi.json': {
    status: 'success',
    rows: buildKimiQuotaRows({ usage: { used: 30, limit: 120, reset_time: resetTime } }),
  },
} as const;

const render = (
  page: readonly QuotaFileEntry[] = entries,
  history?: QuotaHistory,
  pool: readonly QuotaFileEntry[] = [...entries, disabledEntry],
  other: Record<string, QuotaCardState> = otherQuotas
) =>
  renderToStaticMarkup(
    createElement(QuotaLedger, {
      entries: page,
      poolEntries: pool,
      history: history
        ? { claude: history }
        : { antigravity: 'unsupported', xai: 'unsupported', kimi: 'unsupported' },
      quotaFor: (entry: QuotaFileEntry) =>
        quotas[entry.file.name] ?? codexQuotas[entry.file.name] ?? other[entry.file.name],
      resolvedTheme: 'light',
      canUseActions: true,
      resettingQuotaName: null,
      onRefresh: () => {},
      onReset: () => {},
      now,
    })
  );

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

describe('QuotaLedger', () => {
  test('orders all five charts and leaves the three new providers in the detail grid', () => {
    const all = [kimi, xai, antigravity, ...codexEntries, ...entries];
    const markup = render(all, undefined, all);
    expect(
      [...markup.matchAll(/<section[^>]*aria-label="([^"]+) pool"/g)].map((m) => m[1])
    ).toEqual(['Claude', 'Codex', 'Antigravity', 'xAI', 'Kimi']);
    expect(markup.match(/<table/g)).toHaveLength(2);
    expect(all.filter((entry) => !isLedgerProvider(entry.type))).toEqual([kimi, xai, antigravity]);
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Gemini Models 82%</);
    expect(markup).toMatch(/aria-pressed="false"[^>]*>Claude and GPT models 31%</);
  });

  test('the xAI tab alone shows controls and resets even when history is unsupported', () => {
    const markup = render([xai], undefined, poolOnly);
    expect(markup).toContain('aria-label="Pool chart controls"');
    expect(markup).toContain('aria-label="xAI pool"');
    expect(markup).not.toContain('Kimi pool');
    expect(markup).toContain('>1 login<');
    expect(markup).toContain('77%');
    expect(markup).toContain('Not enough history');
    expect(markup).toContain('Projected, resets only');
    expect(markup).toContain('>+23%<');
    expect(markup).not.toContain('bad_provider');
    expect(markup).not.toContain('<table');
  });

  test('labels the remaining Antigravity pool when only Claude and GPT have a reset', () => {
    const groups = buildAntigravityQuotaGroups({
      groups: [
        { displayName: 'Gemini Models', buckets: [{ window: 'weekly', remainingFraction: 0.82 }] },
        {
          displayName: 'Claude and GPT models',
          buckets: [{ window: 'weekly', remainingFraction: 0.31, resetTime }],
        },
      ],
    });
    const markup = render([antigravity], undefined, [antigravity], {
      'antigravity.json': { ...otherQuotas['antigravity.json'], groups },
    });
    expect(markup).toContain('>31%<');
    expect(markup).toContain('Not recorded for Claude and GPT models');
    expect(markup).not.toContain('Fable');
    expect(markup).not.toContain('Gemini');
    expect(markup).not.toContain('aria-label="Pool models"');
  });

  test('skips monthly xAI, absent Kimi weekly usage and Antigravity without resets', () => {
    const monthly = buildXaiBillingSummary({
      monthlyLimit: 1000,
      used: 250,
      billingPeriodEnd: resetTime,
    });
    expect(monthly?.periodType).toBe('monthly');
    const rows = buildKimiQuotaRows({
      limits: [
        { window: { duration: 300 }, detail: { used: 10, limit: 40, reset_time: resetTime } },
      ],
      usages: { limit_month_total: { used_ratio: 0.2, reset_time: resetTime } },
    });
    expect(rows).toHaveLength(2);
    const groups = buildAntigravityQuotaGroups({
      groups: [
        { displayName: 'Gemini Models', buckets: [{ window: 'weekly', remainingFraction: 0.82 }] },
      ],
    });
    const missing = {
      'xai.json': { ...otherQuotas['xai.json'], billing: monthly },
      'kimi.json': { ...otherQuotas['kimi.json'], rows },
      'antigravity.json': { ...otherQuotas['antigravity.json'], groups },
    };
    expect(render(poolOnly, undefined, poolOnly, missing)).toBe('');
  });

  test('heads the provider panel with the pool, its cap, and the next reset', () => {
    const markup = render();
    expect(markup).toContain('128%');
    expect(markup).toContain('of 300% pool');
    expect(markup).toContain('Next reset +69%');
    expect(markup).toContain('1 not loaded');
    expect(markup).toContain('aria-expanded="true"');
  });

  test('pools every enabled login of the provider while rows follow the page', () => {
    const markup = render(entries.slice(0, 1));
    expect(markup).toContain('of 300% pool');
    expect(markup).toContain('1 not loaded');
    expect(markup).toContain('aria-label="Refresh claude-1.json"');
    expect(markup).not.toContain('aria-label="Refresh claude-2.json"');
  });

  test('marks a weekly limit under 15% left as Low in words', () => {
    const markup = render();
    expect(markup).toContain('11% left');
    expect(markup).toMatch(/11% left<\/span><span[^>]*>Low<\/span>/);
    expect(markup).not.toMatch(/31% left<\/span><span[^>]*>Low/);
  });

  test('names every row action', () => {
    const markup = render();
    expect(markup).toContain('aria-label="Use a reset on claude-3.json"');
    expect(markup).toContain('aria-label="Refresh claude-1.json"');
    expect(markup).toContain('aria-label="Refresh claude-4.json"');
  });

  test('gives every Claude login the same row actions and no reserve control', () => {
    const formerlyReserved = claude('claude-9ef827e2-test.json');
    const markup = render([formerlyReserved, ...entries.slice(0, 1)]);
    const rows = markup.match(/<tr[\s>][\s\S]*?<\/tr>/g) ?? [];
    expect(rows).toHaveLength(3);
    for (const name of ['claude-9ef827e2-test.json', 'claude-1.json']) {
      const row = rows.find((candidate) => candidate.includes(`title="${name}"`));
      expect(row).toContain(`aria-label="Use a reset on ${name}"`);
      expect(row).toContain(`aria-label="Refresh ${name}"`);
      expect(row?.match(/<button/g)).toHaveLength(2);
    }
    expect(markup).not.toMatch(/\breserve\b|full account/i);
  });

  test('sums measured burn over every pooled login, not only the rows on this page', () => {
    const markup = render(
      entries.slice(0, 1),
      historyBurning({ 'claude-1.json': 1.2, 'claude-2.json': 0.5, 'claude-3.json': 0.4 })
    );
    expect(markup).toContain('Burn, last 3h');
    expect(markup).toContain('2.1%/h');
    expect(markup).toContain('Projected, Same as now');
  });

  test('keeps the current balance and reset schedule without an unsupported forecast', () => {
    const markup = render();
    expect(markup).toContain('128%');
    expect(markup).toContain('Next reset +69%');
    expect(markup).toContain('No forecast, insufficient history');
    const plot = markup.match(/<svg[^>]*viewBox="0 0 1000 200"[^>]*>([\s\S]*?)<\/svg>/)?.[1];
    expect(plot).toBeDefined();
    expect(plot).not.toContain('<path');
  });

  test('keeps a measured zero burn distinct from missing history', () => {
    const markup = render(
      entries,
      historyBurning({ 'claude-1.json': 0, 'claude-2.json': 0, 'claude-3.json': 0 })
    );
    expect(markup).toContain('0.0%/h');
    expect(markup).toContain('Projected, Same as now');
    expect(markup).not.toContain('No forecast, insufficient history');
  });

  test('says the burn and the empty times are unknown while a pooled login lacks history', () => {
    for (const history of [
      undefined,
      historyBurning({ 'claude-1.json': 1.2, 'claude-2.json': 0.5 }),
      historyBurning({ 'claude-1.json': 1.2, 'claude-2.json': 0.5, 'claude-3.json': null }),
    ]) {
      const markup = render(entries, history);
      expect(markup).toContain('Not enough history');
      expect(markup).not.toContain('%/h');
      expect(markup).not.toContain('Not by');
      expect(markup).not.toContain('None before reset');
      expect(markup).toContain('Unknown, no burn rate');
    }
  });

  test('renders the shared controls with accessible names', () => {
    const markup = render();
    const span = timelineSpan('weekly', 0, now);
    expect(markup).toContain('role="toolbar" aria-label="Pool chart controls"');
    expect(markup).toContain('aria-label="Chart view"');
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Remaining</);
    expect(markup).toMatch(/aria-pressed="true"[^>]*>3h</);
    expect(markup).toContain('Same as now');
    expect(markup).toContain(
      `${formatMonthDay(span.startMs, 'en')} to ${formatMonthDay(span.endMs - 1, 'en')}`
    );
    expect(markup).toContain('aria-label="Earlier week"');
    expect(markup).toContain('aria-label="Later week"');
    expect(markup).toMatch(/disabled=""[^>]*>Today</);
  });

  test('marks the empty point when the projected pool runs out inside the span', () => {
    const markup = render(
      entries,
      historyBurning({ 'claude-1.json': 10, 'claude-2.json': 10, 'claude-3.json': 10 })
    );
    const emptyMs = now + ((31 + 86 + 11) / 30) * HOUR_MS;
    expect(markup).toContain(`Empty ${formatWeekdayTime(emptyMs, 'en')}`);
    expect(markup).toMatch(/aria-hidden="true"><\/span>Empty</);
  });

  test('offers a Fable switch for Claude and none for Codex', () => {
    expect(render()).toContain('aria-label="Pool models"');
    expect(render()).toMatch(/aria-pressed="true"[^>]*>All models 128%</);
    expect(render()).toContain('Fable 173%');

    const codex = render(codexEntries, undefined, codexEntries);
    expect(codex).toContain('aria-label="Codex pool"');
    expect(codex).not.toContain('aria-label="Pool models"');
    expect(codex).not.toContain('Fable');
  });
});
