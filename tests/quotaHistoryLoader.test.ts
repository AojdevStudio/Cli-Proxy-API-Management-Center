import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { QuotaHistory } from '@/features/quota/history';
import { createQuotaHistoryLoader, historyForPool } from '@/features/quota/hooks/useQuotaHistory';
import type { UsageResult } from '@/features/usage/types';
import { apiCallApi } from '@/services/api/apiCall';
import type { QuotaHistoryQuery } from '@/services/api/quotaHistoryContract';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { NOW } from './fixtures/quotaHistory';

type Result = UsageResult<QuotaHistory>;

const ready = (provider: QuotaHistoryQuery['provider']): Result => ({
  status: 'ready',
  data: { provider, range: '7d', fromMs: 0, toMs: NOW, logins: new Map() },
});

function heldReader() {
  const pending: { query: Required<QuotaHistoryQuery>; answer: (result: Result) => void }[] = [];
  const fetch = (query: Required<QuotaHistoryQuery>) =>
    new Promise<Result>((answer) => pending.push({ query, answer }));
  return { pending, fetch };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('quota history loader', () => {
  beforeEach(() => {
    useQuotaStore.getState().clearQuotaCache();
  });

  test('asks for 14 days of every pool provider and commits each answer under its connection', async () => {
    const reader = heldReader();
    const commits: [number, string, Result][] = [];
    const loader = createQuotaHistoryLoader({
      fetch: reader.fetch,
      commit: (generation, provider, result) => commits.push([generation, provider, result]),
    });
    const generation = useQuotaStore.getState().cacheGeneration;

    loader.load();
    expect(reader.pending.map(({ query }) => query)).toEqual([
      { provider: 'claude', range: '14d' },
      { provider: 'codex', range: '14d' },
      { provider: 'antigravity', range: '14d' },
      { provider: 'xai', range: '14d' },
      { provider: 'kimi', range: '14d' },
    ]);
    reader.pending[1].answer(ready('codex'));
    await settle();

    expect(commits).toEqual([[generation, 'codex', ready('codex')]]);
  });

  test('drops an answer that lands after the connection changed', async () => {
    const reader = heldReader();
    const commits: unknown[] = [];
    const loader = createQuotaHistoryLoader({
      fetch: reader.fetch,
      commit: (...args) => commits.push(args),
    });

    loader.load();
    useQuotaStore.getState().clearQuotaCache();
    reader.pending.forEach(({ query }, index) =>
      reader.pending[index].answer(ready(query.provider))
    );
    await settle();

    expect(commits).toEqual([]);
  });

  test('drops an answer from a load that a newer load or a stop replaced', async () => {
    const reader = heldReader();
    const commits: string[] = [];
    const loader = createQuotaHistoryLoader({
      fetch: reader.fetch,
      commit: (_generation, provider) => commits.push(provider),
    });

    loader.load();
    const second = reader.pending.length;
    loader.load();
    reader.pending[0].answer(ready('claude'));
    reader.pending[second].answer(ready('claude'));
    await settle();
    loader.stop();
    reader.pending[second + 1].answer(ready('codex'));
    await settle();

    expect(commits).toEqual(['claude']);
  });

  test('retries a warming reader once, then keeps its answer', async () => {
    const asked: string[] = [];
    const commits: string[] = [];
    const loader = createQuotaHistoryLoader({
      fetch: async ({ provider }) => {
        asked.push(provider);
        return { status: 'warming', rowsLoaded: 10 };
      },
      commit: (_generation, provider, result) => commits.push(`${provider}:${result.status}`),
      warmingRetryMs: 0,
    });

    loader.load();
    await settle();
    await settle();
    await settle();

    const twice = ['antigravity', 'claude', 'codex', 'kimi', 'xai'].flatMap((p) => [p, p]);
    expect(asked.sort()).toEqual(twice);
    expect(commits.sort()).toEqual(twice.map((p) => `${p}:warming`));
  });

  test('a reader that rejects new providers yields reset-only history without retries', async () => {
    const request = spyOn(apiCallApi, 'request').mockResolvedValue({
      statusCode: 400,
      header: {},
      bodyText: '',
      body: { contract: 1, error: 'bad_provider' },
    });
    const commits: [string, unknown][] = [];
    const loader = createQuotaHistoryLoader({
      commit: (_generation, provider, result) => commits.push([provider, historyForPool(result)]),
      warmingRetryMs: 0,
    });
    try {
      loader.load();
      await settle();
      await settle();
      expect(
        commits.filter(([provider]) => ['antigravity', 'xai', 'kimi'].includes(provider))
      ).toEqual([
        ['antigravity', 'unsupported'],
        ['xai', 'unsupported'],
        ['kimi', 'unsupported'],
      ]);
    } finally {
      loader.stop();
      request.mockRestore();
    }
  });
});
