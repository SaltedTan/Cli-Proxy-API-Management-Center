/**
 * Credential health: one status per credential, the counts behind the KPI
 * strip, and the status filter.
 *
 * Health reads the same ledger windows the rows draw, so these cases go
 * through the real provider extractors (`providers/<type>/ledger.ts`) rather
 * than hand-built windows: what a ledger cell shows is what a chip is judged on.
 */

import { beforeAll, describe, expect, test } from 'bun:test';
import type { TFunction } from 'i18next';
import i18n from '@/i18n';
import {
  QUOTA_HEALTH_FILTERS,
  QUOTA_HEALTH_STATUSES,
  countQuotaHealth,
  healthScope,
  isQuotaHealthFilter,
  matchesHealthFilter,
  resolveQuotaHealth,
  type QuotaHealth,
} from '@/features/quota/health';
import { buildQuotaLanes } from '@/features/quota/laneModel';
import type { LedgerWindow } from '@/features/quota/ledgerModel';
import { QUOTA_ADAPTERS, type QuotaCardState } from '@/features/quota/providers';
import type { QuotaProviderType } from '@/features/quota/providers/types';
import type { QuotaWindowScope } from '@/types';
import { DAY_MS, HOUR_MS } from '@/utils/time/durations';

const NOW = new Date(2026, 10, 24, 12).getTime();
const t = i18n.t.bind(i18n) as TFunction;

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

const claudeWindow = (
  id: string,
  usedPercent: number | null,
  resetInMs: number,
  hours: number | null,
  scope?: QuotaWindowScope,
  model?: string
) => ({
  id,
  label: id,
  usedPercent,
  resetLabel: '',
  resetAtMs: NOW + resetInMs,
  periodHours: hours,
  ...(scope ? { scope } : {}),
  ...(model ? { model } : {}),
});

/**
 * A Claude subscription halfway through both account windows, optionally with
 * the model-scoped Fable limit. Scopes are tagged as the payload tags them.
 */
const claude = (fiveHourUsed: number, weekUsed: number, fableUsed?: number) => ({
  status: 'success',
  windows: [
    claudeWindow('five-hour', fiveHourUsed, 2.5 * HOUR_MS, 5, 'account'),
    claudeWindow('seven-day', weekUsed, 3.5 * DAY_MS, 168, 'account'),
    ...(fableUsed === undefined
      ? []
      : [claudeWindow('seven-day-fable', fableUsed, 3.5 * DAY_MS, 168, 'scoped', 'Fable')]),
  ],
});

/** The credential's ledger windows, by the provider's own extractor. */
const windowsOf = (provider: QuotaProviderType, quota: unknown): LedgerWindow[] =>
  QUOTA_ADAPTERS[provider].ledger(quota as QuotaCardState, t).windows;

/** Health as the page resolves it: request status plus whatever reading is held. */
const healthOf = (provider: QuotaProviderType, quota: unknown, now = NOW): QuotaHealth => {
  const status = (quota as { status?: string } | undefined)?.status;
  const held = quota && status !== 'idle' ? windowsOf(provider, quota) : null;
  return resolveQuotaHealth(provider, status, held, now);
};

describe('healthScope', () => {
  const scopes = (provider: QuotaProviderType, quota: unknown) =>
    windowsOf(provider, quota).map((window) => [window.id, healthScope(provider, window)]);

  test('Claude follows the scope its payload states', () => {
    expect(scopes('claude', claude(38, 60, 81))).toEqual([
      ['seven-day', 'account'],
      ['five-hour', 'account'],
      ['seven-day-fable', 'scoped'],
    ]);
  });

  test('an untagged Claude reading falls back to the two account window ids', () => {
    const untagged = {
      status: 'success',
      windows: [
        claudeWindow('five-hour', 10, HOUR_MS, 5),
        claudeWindow('seven-day', 10, DAY_MS, 168),
        claudeWindow('seven-day-opus', 100, DAY_MS, 168),
      ],
    };
    expect(scopes('claude', untagged).map(([, scope]) => scope)).toEqual([
      'account',
      'account',
      'scoped',
    ]);
  });

  test('Codex account windows stand apart from feature-scoped ones', () => {
    const quota = {
      status: 'success',
      windows: [
        claudeWindow('five-hour', 10, HOUR_MS, 5),
        claudeWindow('weekly', 55, DAY_MS, 168),
        claudeWindow('code-review-weekly', 100, DAY_MS, 168),
      ],
    };
    expect(Object.fromEntries(scopes('codex', quota))).toEqual({
      weekly: 'account',
      'five-hour': 'account',
      'code-review-weekly': 'scoped',
    });
  });

  test('Antigravity buckets are independent pools; one-allowance providers are account-wide', () => {
    const antigravity = {
      status: 'success',
      groups: [{ id: 'g', label: 'G', buckets: [{ id: 'b', label: 'B', remainingFraction: 0.5 }] }],
    };
    expect(scopes('antigravity', antigravity)).toEqual([['g:b', 'scoped']]);

    const devin = {
      status: 'success',
      windows: [{ id: 'daily', remainingPercent: 12, resetAtMs: NOW + HOUR_MS, periodHours: 24 }],
    };
    expect(scopes('devin', devin)).toEqual([['daily', 'account']]);
    expect(healthScope('xai', { id: 'weekly' })).toBe('account');
    // The on-demand cap only ends pay-as-you-go overflow.
    expect(healthScope('xai', { id: 'on-demand' })).toBe('scoped');
  });
});

describe('resolveQuotaHealth', () => {
  test('a credential never requested is unloaded', () => {
    expect(healthOf('claude', undefined).status).toBe('unloaded');
    expect(healthOf('claude', { status: 'idle', windows: [] }).status).toBe('unloaded');
  });

  test('classifies a loaded Claude subscription by its limits', () => {
    expect(healthOf('claude', claude(38, 45)).status).toBe('healthy');
    // 7-day at 22% left: under the 30% line.
    expect(healthOf('claude', claude(38, 78)).status).toBe('low');
    expect(healthOf('claude', claude(100, 45)).status).toBe('exhausted');
    expect(healthOf('claude', claude(38, 78)).lowestRemaining).toBe(22);
  });

  test('exactly 30% left is not low; anything under it is', () => {
    expect(healthOf('claude', claude(70, 10)).status).toBe('healthy');
    expect(healthOf('claude', claude(70.5, 10)).status).toBe('low');
  });

  test('a sliver left is low, not exhausted: requests still go through', () => {
    // The ledger shows 0.4% left as "<1%", and a lane keeps it open; health agrees.
    const sliver = claude(99.6, 10, 20);
    expect(healthOf('claude', sliver).status).toBe('low');
    expect(
      buildQuotaLanes({ plan: null, windows: windowsOf('claude', sliver) }, NOW)[0].status
    ).not.toBe('closed');
    expect(healthOf('claude', claude(100, 10)).status).toBe('exhausted');
  });

  test('exhausted agrees with the ledger lanes: an empty account window closes every lane', () => {
    const quota = claude(100, 45, 20);
    const lanes = buildQuotaLanes(
      { plan: null, windows: windowsOf('claude', quota), pauses: [] },
      NOW
    );

    expect(healthOf('claude', quota).status).toBe('exhausted');
    expect(lanes.map((lane) => lane.status)).toEqual(['closed', 'closed']);
  });

  test('a spent model-scoped window narrows the credential without stopping it', () => {
    // Fable is used up; the account windows still have room.
    expect(healthOf('claude', claude(20, 30, 100)).status).toBe('low');
  });

  test('Claude cloud session credits are a balance, never a limit', () => {
    const credits = (usedPercent: number) => ({
      ...claude(20, 30),
      windows: [
        ...claude(20, 30).windows,
        claudeWindow('cloud-session-credits', usedPercent, DAY_MS, null, 'scoped'),
      ],
    });
    // A spent balance neither lowers nor exhausts the credential.
    expect(healthOf('claude', credits(100))).toMatchObject({
      status: 'healthy',
      lowestRemaining: 70,
    });
    expect(healthOf('claude', credits(85)).status).toBe('healthy');
  });

  test('scoped pools exhaust a credential only when every one is spent', () => {
    const antigravity = (fractions: number[]) => ({
      status: 'success',
      groups: [
        {
          id: 'g',
          label: 'G',
          buckets: fractions.map((remainingFraction, i) => ({
            id: `b${i}`,
            label: `B${i}`,
            remainingFraction,
          })),
        },
      ],
    });

    expect(healthOf('antigravity', antigravity([0, 0.8])).status).toBe('low');
    expect(healthOf('antigravity', antigravity([0, 0])).status).toBe('exhausted');
  });

  test('reads each provider through its own ledger', () => {
    const kimi = {
      status: 'success',
      rows: [{ id: 'weekly', label: 'Weekly', used: 80, limit: 100, resetAtMs: NOW + DAY_MS }],
    };
    expect(healthOf('kimi', kimi)).toMatchObject({ status: 'low', lowestRemaining: 20 });

    const copilot = { status: 'success', data: { percentRemaining: 64.2 } };
    expect(healthOf('copilot', copilot)).toMatchObject({
      status: 'healthy',
      lowestRemaining: 64.2,
    });

    const devin = {
      status: 'success',
      windows: [{ id: 'daily', remainingPercent: 0, resetAtMs: NOW + HOUR_MS, periodHours: 24 }],
    };
    expect(healthOf('devin', devin).status).toBe('exhausted');
  });

  test('a failed read is an error even while an earlier observation is still held', () => {
    const health = healthOf('claude', { ...claude(38, 78), status: 'error' });

    expect(health.status).toBe('error');
    // The retained reading is still summarized for whoever wants to show it.
    expect(health.lowestRemaining).toBe(22);
  });

  test('a successful read with nothing measurable is healthy, not unloaded', () => {
    expect(resolveQuotaHealth('xai', 'success', [], NOW)).toMatchObject({
      status: 'healthy',
      lowestRemaining: null,
    });
    // A window that reports no figure is not a measurable limit either.
    const noFigure = { status: 'success', windows: [claudeWindow('five-hour', null, HOUR_MS, 5)] };
    expect(healthOf('claude', noFigure)).toMatchObject({
      status: 'healthy',
      lowestRemaining: null,
    });
  });

  test('a refresh keeps the status of the reading still held', () => {
    // Claude retains its windows while refreshing; most providers hold nothing.
    const retained = healthOf('claude', { ...claude(38, 78), status: 'loading' });
    const empty = resolveQuotaHealth('codex', 'loading', null, NOW);

    expect(retained).toMatchObject({ status: 'low', loading: true });
    expect(empty).toMatchObject({ status: 'unloaded', loading: true });
  });

  test('over pace means a limit is projected to run dry before it resets', () => {
    // Halfway through the 5-hour window: 38% used lasts; 90% used does not.
    expect(healthOf('claude', claude(38, 45)).overPace).toBe(false);
    expect(healthOf('claude', claude(90, 45)).overPace).toBe(true);
    // Independent of status: plenty left, but going too fast.
    expect(healthOf('claude', claude(65, 20))).toMatchObject({ status: 'healthy', overPace: true });
  });

  test('over pace agrees with the lane that reads "running short"', () => {
    // The 7-day limit is 70% used at its halfway point: the lanes run short on it.
    const quota = claude(20, 70, 30);
    const lanes = buildQuotaLanes(
      { plan: null, windows: windowsOf('claude', quota), pauses: [] },
      NOW
    );

    expect(lanes.map((lane) => lane.status)).toEqual(['tight', 'tight']);
    expect(healthOf('claude', quota).overPace).toBe(true);
  });

  test('early in a cycle a burst is not over pace yet', () => {
    // 20 minutes into a 5-hour window (under a tenth of it): the projection is withheld.
    const early = {
      status: 'success',
      windows: [claudeWindow('five-hour', 45, 4.7 * HOUR_MS, 5, 'account')],
    };
    expect(healthOf('claude', early)).toMatchObject({ status: 'healthy', overPace: false });
  });

  test('a used-up window is exhausted, not over pace', () => {
    expect(healthOf('claude', claude(100, 20))).toMatchObject({
      status: 'exhausted',
      overPace: false,
    });
  });

  test('a window whose period was guessed is never paced', () => {
    const month: LedgerWindow = {
      id: 'monthly',
      label: 'Monthly',
      remaining: 20,
      resetAtMs: NOW + 20 * DAY_MS,
      resetLabel: null,
      periodHours: 720,
    };
    expect(resolveQuotaHealth('kimi', 'success', [month], NOW).overPace).toBe(true);
    expect(
      resolveQuotaHealth('kimi', 'success', [{ ...month, periodEstimated: true }], NOW).overPace
    ).toBe(false);
  });

  test('pace depends on the clock that is passed in', () => {
    const quota = claude(60, 10);
    // An hour before the 5-hour reset, 60% used lasts to the reset...
    expect(healthOf('claude', quota, NOW + 1.5 * HOUR_MS).overPace).toBe(false);
    // ...but at the halfway point the same reading is ahead of the clock.
    expect(healthOf('claude', quota, NOW).overPace).toBe(true);
  });
});

describe('status filter and counts', () => {
  const health = (over: Partial<QuotaHealth>): QuotaHealth => ({
    status: 'healthy',
    loading: false,
    lowestRemaining: 80,
    overPace: false,
    ...over,
  });

  test('each status filter keeps exactly its own credentials', () => {
    for (const status of QUOTA_HEALTH_STATUSES) {
      for (const filter of QUOTA_HEALTH_STATUSES) {
        expect(matchesHealthFilter(health({ status }), filter)).toBe(status === filter);
      }
      expect(matchesHealthFilter(health({ status }), 'all')).toBe(true);
    }
  });

  test('over pace cuts across statuses', () => {
    expect(matchesHealthFilter(health({ overPace: true }), 'over_pace')).toBe(true);
    expect(matchesHealthFilter(health({ status: 'low', overPace: true }), 'over_pace')).toBe(true);
    expect(matchesHealthFilter(health({ overPace: false }), 'over_pace')).toBe(false);
  });

  test('a credential mid-refresh stays under whatever filter is showing it', () => {
    const refreshing = health({ status: 'unloaded', loading: true });
    for (const filter of QUOTA_HEALTH_FILTERS) {
      expect(matchesHealthFilter(refreshing, filter)).toBe(true);
    }
  });

  test('counts every status once and over pace on top', () => {
    const counts = countQuotaHealth([
      health({}),
      health({ overPace: true }),
      health({ status: 'low', overPace: true }),
      health({ status: 'exhausted' }),
      health({ status: 'error' }),
      health({ status: 'unloaded' }),
      health({ status: 'unloaded' }),
    ]);

    expect(counts).toEqual({
      all: 7,
      healthy: 2,
      low: 1,
      exhausted: 1,
      error: 1,
      unloaded: 2,
      over_pace: 2,
    });
    // The five statuses partition the list; over pace is not part of the sum.
    const partition = QUOTA_HEALTH_STATUSES.reduce((sum, status) => sum + counts[status], 0);
    expect(partition).toBe(counts.all);
  });

  test('an empty list counts to zero everywhere', () => {
    expect(Object.values(countQuotaHealth([])).every((value) => value === 0)).toBe(true);
  });

  test('recognizes filter ids and nothing else', () => {
    expect(QUOTA_HEALTH_FILTERS.every(isQuotaHealthFilter)).toBe(true);
    expect(isQuotaHealthFilter('warning')).toBe(false);
    expect(isQuotaHealthFilter(undefined)).toBe(false);
  });
});
