/**
 * Dashboard capacity summary: the shared summary groups, the section's markup, and which
 * entries may load unprompted. There is no DOM harness, so effects do not run here; the
 * auto-load rule is tested through the function the section's effect calls.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import i18n from '@/i18n';
import { DashboardQuotaSection } from '@/features/dashboard/components/DashboardQuotaSection';
import {
  claimAutoLoadTargets,
  quotaCheckStatus,
  type QuotaAutoAttempts,
} from '@/features/dashboard/quotaAutoLoad';
import { QUOTA_PAGE_SIZE, QUOTA_TAB_ORDER } from '@/features/quota/constants';
import { useQuotaStore } from '@/stores';
import { classifyQuotaFiles, type QuotaFileEntry } from '@/features/quota/logic';
import type { QuotaCardState } from '@/features/quota/providers';
import {
  buildLedgerSnapshots,
  buildQuotaSummaryGroups,
  countLoadedQuotas,
  type QuotaByType,
} from '@/features/quota/summaryGroups';
import { entryKey, readQuotaAutoLoad, writeQuotaAutoLoad } from '@/features/quota/uiState';
import type { AuthFileItem, CodexQuotaState } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { HOUR_MS } from '@/utils/time/durations';

const NOW = Date.UTC(2026, 8, 10, 12);

const file = (name: string, provider: string, extra: Partial<AuthFileItem> = {}): AuthFileItem => ({
  name,
  provider,
  ...extra,
});

const FILES: AuthFileItem[] = [
  file('kimi-a.json', 'kimi'),
  file('codex-a.json', 'codex'),
  file('codex-b.json', 'codex', { unavailable: true, unavailable_reason: 'auth' }),
  file('claude-a.json', 'claude'),
  file('gemini-a.json', 'gemini'), // no quota support
  file('codex-off.json', 'codex', { disabled: true }),
];

const codexLoaded = (usedPercent: number): CodexQuotaState => ({
  status: 'success',
  planType: 'plus',
  windows: [
    {
      id: 'weekly',
      label: 'Weekly',
      usedPercent,
      resetLabel: '',
      resetAtMs: NOW + 24 * HOUR_MS,
      periodHours: 168,
    },
  ],
});

const cache = (codex: Record<string, CodexQuotaState> = {}): QuotaByType =>
  ({
    ...Object.fromEntries(QUOTA_TAB_ORDER.map((type) => [type, {}])),
    codex,
  }) as unknown as QuotaByType;

const originalLanguage = i18n.language;
const originalWindow = (globalThis as { window?: unknown }).window;
const restoreWindow = () => {
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = originalWindow;
};

beforeAll(async () => {
  await i18n.changeLanguage('en');
});
afterAll(async () => {
  await i18n.changeLanguage(originalLanguage);
});

describe('buildQuotaSummaryGroups', () => {
  const entries = classifyQuotaFiles(FILES);
  const build = (quotaByType: QuotaByType) =>
    buildQuotaSummaryGroups({ entries, quotaByType, now: NOW, t: i18n.t });

  test('makes one group per provider with credentials, in tab order', () => {
    expect(build(cache()).map((group) => group.provider)).toEqual(['claude', 'codex', 'kimi']);
    // Entry order does not matter.
    const reversed = buildQuotaSummaryGroups({
      entries: [...entries].reverse(),
      quotaByType: cache(),
      now: NOW,
      t: i18n.t,
    });
    expect(reversed.map((group) => group.provider)).toEqual(['claude', 'codex', 'kimi']);
  });

  test('pools loaded credentials and counts the rest as not loaded', () => {
    const [codexA] = entries.filter((entry) => entry.type === 'codex');
    const quota = cache({ [getQuotaCacheKey(codexA.file)]: codexLoaded(40) });
    const codex = build(quota).find((group) => group.provider === 'codex')!;

    expect(codex.summary.credentialCount).toBe(2);
    expect(codex.summary.loadedCount).toBe(1);
    expect(codex.summary.headline?.totalRemaining).toBe(60);
    expect(codex.summary.headline?.nextResetMs).toBe(NOW + 24 * HOUR_MS);
    expect(countLoadedQuotas(entries, quota)).toBe(1);
  });

  test('loading and failed credentials are not loaded', () => {
    const codexEntries = entries.filter((entry) => entry.type === 'codex');
    const quota = cache({
      [getQuotaCacheKey(codexEntries[0].file)]: { status: 'loading', windows: [] },
      [getQuotaCacheKey(codexEntries[1].file)]: { status: 'error', windows: [] },
    });
    const codex = build(quota).find((group) => group.provider === 'codex')!;
    expect(codex.summary.loadedCount).toBe(0);
    expect(codex.summary.headline).toBeNull();
    expect(countLoadedQuotas(entries, quota)).toBe(0);
  });

  test('retained Claude readings inform health without adding stale capacity', () => {
    const claude = entries.find((entry) => entry.type === 'claude')!;
    for (const status of ['loading', 'error'] as const) {
      const quota = cache();
      const retained = {
        status,
        windows: [{ id: 'seven-day', label: 'Weekly', usedPercent: 35, resetLabel: '' }],
      };
      quota.claude[getQuotaCacheKey(claude.file)] = retained;
      const { ledgerSnapshots, ledgerReadings } = buildLedgerSnapshots(entries, quota, i18n.t);
      expect(ledgerReadings.get(entryKey(claude))?.windows[0].remaining).toBe(65);
      expect(ledgerSnapshots.has(entryKey(claude))).toBe(false);
      expect(countLoadedQuotas(entries, quota)).toBe(0);
      expect(build(quota)[0].summary.loadedCount).toBe(0);
    }
  });

  test('a loaded snapshot carries whether the proxy will select its credential', () => {
    const codexEntries = entries.filter((entry) => entry.type === 'codex');
    const quota = cache(
      Object.fromEntries(
        codexEntries.map((entry) => [getQuotaCacheKey(entry.file), codexLoaded(10)])
      )
    );
    const { ledgerSnapshots } = buildLedgerSnapshots(entries, quota, i18n.t);
    expect(
      codexEntries.map((entry) => ledgerSnapshots.get(entryKey(entry))?.block?.reason ?? null)
    ).toEqual([null, 'unavailable']);
    expect(ledgerSnapshots.size).toBe(2);
  });

  test('counts unavailable credentials whether or not their quota is loaded', () => {
    const blocked = entries.find((entry) => entry.file.name === 'codex-b.json')!;
    for (const quota of [cache(), cache({ [getQuotaCacheKey(blocked.file)]: codexLoaded(0) })]) {
      expect(build(quota).map((group) => [group.provider, group.unavailable])).toEqual([
        ['claude', 0],
        ['codex', 1],
        ['kimi', 0],
      ]);
    }
  });
});

describe('DashboardQuotaSection', () => {
  const render = (
    authFiles: AuthFileItem[] | null,
    connected = true,
    filesGeneration = useQuotaStore.getInitialState().cacheGeneration
  ) =>
    renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(DashboardQuotaSection, { authFiles, connected, filesGeneration })
      )
    );

  test('renders nothing while disconnected or without quota-capable credentials', () => {
    expect(render(FILES, false)).toBe('');
    expect(render(null)).toBe('');
    expect(render([])).toBe('');
    expect(render([file('gemini-a.json', 'gemini')])).toBe('');
  });

  test('ignores listings from an earlier connection even while connected', () => {
    expect(render(FILES, true, useQuotaStore.getInitialState().cacheGeneration - 1)).toBe('');
  });

  test('states the batch limit only when some credentials will be skipped', () => {
    const files = Array.from({ length: QUOTA_PAGE_SIZE + 1 }, (_, i) => file(String(i), 'codex'));
    expect(render(files)).toContain(
      i18n.t('dashboard.capacity_refresh_first', { limit: QUOTA_PAGE_SIZE })
    );
    expect(render(files.slice(1))).toContain(i18n.t('dashboard.capacity_refresh'));
  });

  test('reports failed checks and only blocks overlapping batches', () => {
    const entries = classifyQuotaFiles(
      Array.from({ length: QUOTA_PAGE_SIZE + 1 }, (_, i) => file(String(i), 'codex'))
    );
    const quota = cache({
      '0': { status: 'loading', windows: [] },
      '1': { status: 'error', windows: [] },
    });
    expect(quotaCheckStatus(entries, quota)).toEqual({ failedCount: 1, pending: true });
    expect(quotaCheckStatus(entries.reverse(), quota)).toEqual({ failedCount: 1, pending: false });
  });

  test('renders the loaded tally, controls and one card per provider', () => {
    const markup = render(FILES);

    expect(markup).toContain(`>${i18n.t('nav.quota_management')}</h2>`);
    expect(markup).toContain(i18n.t('quota_management.kpi_loaded', { loaded: 0, total: 4 }));
    expect(markup).toContain(`aria-label="${i18n.t('quota_management.summary_label')}"`);
    expect(markup.match(/<article\b/g)).toHaveLength(3);

    const button = markup.match(/<button\b[^>]*aria-busy[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
    expect(button).toContain(i18n.t('dashboard.capacity_refresh'));
    expect(button).toContain('aria-busy="false"');
    expect(button).not.toContain('disabled=""');

    const link = markup.match(/<a\b[^>]*href="\/quota"[^>]*>[\s\S]*?<\/a>/)?.[0] ?? '';
    expect(link).toContain(i18n.t('dashboard.capacity_open_link'));
  });
});

describe('dashboard auto-load', () => {
  const entries = classifyQuotaFiles(FILES);
  const names = (targets: QuotaFileEntry[]) => targets.map((entry) => entry.file.name);
  const attemptsFor = (sessionGeneration: number): QuotaAutoAttempts => ({
    sessionGeneration,
    keys: new Set(),
  });
  const claim = (
    attempts: QuotaAutoAttempts,
    over: Partial<Parameters<typeof claimAutoLoadTargets>[1]> = {}
  ) =>
    claimAutoLoadTargets(attempts, {
      enabled: readQuotaAutoLoad(),
      sessionGeneration: 1,
      entries,
      getQuota: () => undefined,
      ...over,
    });

  beforeEach(() => {
    const local = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => local.get(key) ?? null,
        setItem: (key: string, value: string) => void local.set(key, value),
      },
    };
  });
  afterEach(restoreWindow);

  test('claims nothing by default, and does not use up the attempt', () => {
    const attempts = attemptsFor(1);
    expect(readQuotaAutoLoad()).toBe(false);
    expect(claim(attempts)).toEqual([]);
    expect(attempts.keys.size).toBe(0);

    writeQuotaAutoLoad(true);
    expect(claim(attempts)).toHaveLength(entries.length);
  });

  test('an opted-in session claims each idle entry once, even after it fails', () => {
    writeQuotaAutoLoad(true);
    const attempts = attemptsFor(1);
    const failed = { status: 'error' } as QuotaCardState;

    expect(claim(attempts)).toHaveLength(entries.length);
    expect(claim(attempts)).toEqual([]);
    expect(claim(attempts, { getQuota: () => failed })).toEqual([]);
  });

  test('skips cached entries and starts over in a new session', () => {
    writeQuotaAutoLoad(true);
    const attempts = attemptsFor(1);
    const getQuota = (entry: QuotaFileEntry) =>
      entry.type === 'codex' ? ({ status: 'success' } as QuotaCardState) : undefined;

    expect(names(claim(attempts, { getQuota }))).toEqual(['claude-a.json', 'kimi-a.json']);
    expect(claim(attempts, { sessionGeneration: 2 })).toHaveLength(entries.length);
  });
});
