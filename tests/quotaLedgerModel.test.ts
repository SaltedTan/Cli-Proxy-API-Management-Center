/**
 * Ledger model: per-provider window extraction and the provider rollup that
 * feeds the summary strip.
 */

import { beforeAll, describe, expect, test } from 'bun:test';
import i18n from '@/i18n';
import {
  buildLedgerColumns,
  buildLedgerRowColumns,
  orderLedgerWindows,
  summarizeProvider,
  type LedgerSnapshot,
  type LedgerWindow,
} from '@/features/quota/ledgerModel';
import { buildClaudeLedger } from '@/features/quota/providers/claude/ledger';
import {
  buildCodexLedger,
  formatCodexPlusUnitsScale,
} from '@/features/quota/providers/codex/ledger';
import { buildXaiLedger } from '@/features/quota/providers/xai/ledger';
import { buildAntigravityLedger } from '@/features/quota/providers/antigravity/ledger';
import { QUOTA_ADAPTERS } from '@/features/quota/providers';
import { QUOTA_TAB_ORDER } from '@/features/quota/constants';
import { DAY_MS, HOUR_MS } from '@/utils/time/durations';
import type {
  AntigravityQuotaState,
  ClaudeQuotaState,
  CodexQuotaState,
  XaiBillingSummary,
  XaiQuotaState,
} from '@/types';

const NOW = new Date(2026, 8, 10, 12).getTime();

const win = (overrides: Partial<LedgerWindow> & { id: string }): LedgerWindow => ({
  label: overrides.id,
  remaining: null,
  resetAtMs: null,
  resetLabel: null,
  periodHours: null,
  ...overrides,
});

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

describe('orderLedgerWindows', () => {
  test('moves preferred ids first and keeps the rest in incoming order', () => {
    const ordered = orderLedgerWindows(
      [{ id: 'a' }, { id: 'five-hour' }, { id: 'b' }, { id: 'weekly' }],
      ['weekly', 'five-hour']
    );
    expect(ordered.map((window) => window.id)).toEqual(['weekly', 'five-hour', 'a', 'b']);
  });
});

describe('buildLedgerColumns', () => {
  test('unions window ids in first-seen order and skips unloaded rows', () => {
    const columns = buildLedgerColumns([
      { plan: null, windows: [win({ id: 'weekly' }), win({ id: 'five-hour' })] },
      null,
      { plan: null, windows: [win({ id: 'model' }), win({ id: 'weekly' })] },
    ]);
    expect(columns.map((column) => column.id)).toEqual(['weekly', 'five-hour', 'model']);
  });
});

describe('buildLedgerRowColumns', () => {
  const account = (id: string, periodHours: number) => win({ id, periodHours, scope: 'account' });
  const model = (id: string, name: string) =>
    win({ id, periodHours: 168, scope: 'scoped', model: name });

  test('a scoped provider reads shortest gate first, then model limits, then the rest', () => {
    // The extractor's order: weekly headline, session, then scoped windows in payload order.
    const { columns, hidden } = buildLedgerRowColumns(
      [
        {
          plan: null,
          windows: [
            account('seven-day', 168),
            account('five-hour', 5),
            win({ id: 'cloud-session-credits', periodHours: null, scope: 'scoped' }),
            model('seven-day-fable', 'Fable'),
          ],
        },
      ],
      4
    );
    expect(columns.map((column) => column.id)).toEqual([
      'five-hour',
      'seven-day',
      'seven-day-fable',
      'cloud-session-credits',
    ]);
    expect(hidden).toEqual([0]);
  });

  test('a provider that does not tag its windows keeps the extractor order, headline first', () => {
    const { columns } = buildLedgerRowColumns(
      [{ plan: null, windows: [win({ id: 'weekly' }), win({ id: 'five-hour' })] }],
      3
    );
    expect(columns.map((column) => column.id)).toEqual(['weekly', 'five-hour']);
  });

  test('caps the columns and counts what each credential keeps for its detail', () => {
    const full: LedgerSnapshot = {
      plan: null,
      windows: [
        account('seven-day', 168),
        account('five-hour', 5),
        model('seven-day-fable', 'Fable'),
        model('seven-day-opus', 'Opus'),
        win({ id: 'seven-day-cowork', scope: 'scoped' }),
      ],
    };
    const lean: LedgerSnapshot = { plan: null, windows: [account('five-hour', 5)] };
    const { columns, hidden } = buildLedgerRowColumns([full, null, lean], 3);

    // The cap never costs the two account windows their place.
    expect(columns.map((column) => column.id)).toEqual([
      'five-hour',
      'seven-day',
      'seven-day-fable',
    ]);
    expect(hidden).toEqual([2, 0, 0]);
  });

  test('columns are shared by the group, so a row missing a window keeps its slot', () => {
    const { columns } = buildLedgerRowColumns(
      [
        { plan: null, windows: [account('five-hour', 5), account('seven-day', 168)] },
        {
          plan: null,
          windows: [account('seven-day', 168), account('five-hour', 5), model('fable', 'Fable')],
        },
      ],
      4
    );
    expect(columns.map((column) => column.id)).toEqual(['five-hour', 'seven-day', 'fable']);
  });

  test('real Claude readings lead with the 5-hour session, then the week, then Fable', () => {
    const quota: ClaudeQuotaState = {
      status: 'success',
      planType: 'plan_max20',
      windows: [
        {
          id: 'seven-day-fable',
          label: 'Fable',
          scope: 'scoped',
          model: 'Fable',
          usedPercent: 10,
          resetLabel: '',
          resetAtMs: NOW + DAY_MS,
          periodHours: 168,
        },
        {
          id: 'five-hour',
          label: '5-hour',
          scope: 'account',
          usedPercent: 10,
          resetLabel: '',
          resetAtMs: NOW + HOUR_MS,
          periodHours: 5,
        },
        {
          id: 'seven-day',
          label: '7-day',
          scope: 'account',
          usedPercent: 10,
          resetLabel: '',
          resetAtMs: NOW + DAY_MS,
          periodHours: 168,
        },
      ],
    };
    const { columns } = buildLedgerRowColumns([buildClaudeLedger(quota, i18n.t)], 4);
    expect(columns.map((column) => column.id)).toEqual([
      'five-hour',
      'seven-day',
      'seven-day-fable',
    ]);
  });
});

describe('summarizeProvider', () => {
  const snapshots: (LedgerSnapshot | null)[] = [
    {
      plan: 'Max',
      windows: [
        win({ id: 'fable', remaining: 58, resetAtMs: NOW + DAY_MS, periodHours: 168 }),
        win({ id: 'five-hour', remaining: 100, periodHours: 5 }),
        win({ id: 'seven-day', remaining: 79, resetAtMs: NOW + DAY_MS, periodHours: 168 }),
      ],
    },
    {
      plan: 'Max',
      windows: [
        // A reset already in the past must not be reported as the next one.
        win({ id: 'fable', remaining: 51, resetAtMs: NOW - HOUR_MS, periodHours: 168 }),
        win({ id: 'five-hour', remaining: 99, resetAtMs: NOW + 3 * HOUR_MS, periodHours: 5 }),
        win({ id: 'seven-day', remaining: 75, resetAtMs: NOW + 2 * DAY_MS, periodHours: 168 }),
      ],
    },
    null,
  ];

  test('pools the headline window against 100% per credential, loaded or not', () => {
    const summary = summarizeProvider(snapshots, NOW);
    expect(summary.credentialCount).toBe(3);
    expect(summary.loadedCount).toBe(2);
    expect(summary.headline?.id).toBe('fable');
    expect(summary.headline?.totalRemaining).toBe(109);
    expect(summary.headline?.capacity).toBe(300);
    expect(summary.headline?.segments).toEqual([58, 51, null]);
    expect(summary.headline?.nextResetMs).toBe(NOW + DAY_MS);
  });

  test('orders secondary lines longest window first', () => {
    const summary = summarizeProvider(snapshots, NOW);
    expect(summary.secondary.map((line) => line.id)).toEqual(['seven-day', 'five-hour']);
    expect(summary.secondary[0].totalRemaining).toBe(154);
  });

  test('a window only some accounts carry is pooled over those accounts and not headlined', () => {
    const withFable: LedgerSnapshot = {
      plan: 'Max',
      windows: [
        win({ id: 'fable', remaining: 100, periodHours: 168 }),
        win({ id: 'seven-day', remaining: 90, periodHours: 168 }),
      ],
    };
    const withoutFable: LedgerSnapshot = {
      plan: 'Max',
      windows: [win({ id: 'seven-day', remaining: 40, periodHours: 168 })],
    };
    const summary = summarizeProvider([withFable, withoutFable, withoutFable, null], NOW);
    expect(summary.headline?.id).toBe('seven-day');
    expect(summary.headline?.totalRemaining).toBe(170);
    expect(summary.headline?.capacity).toBe(400);
    const fable = summary.secondary.find((line) => line.id === 'fable');
    // The account that has it plus the one not loaded yet; loaded accounts without it are out.
    expect(fable?.capacity).toBe(200);
    expect(fable?.segments).toEqual([100, null]);
    expect(fable?.coverage).toBe(1);
  });

  test('a scoped window never headlines while an account-wide one exists', () => {
    const snapshot: LedgerSnapshot = {
      plan: 'Max',
      windows: [
        win({ id: 'fable', remaining: 30, periodHours: 168, scope: 'scoped', model: 'Fable' }),
        win({ id: 'seven-day', remaining: 90, periodHours: 168, scope: 'account' }),
        win({ id: 'oauth', remaining: 70, periodHours: 168, scope: 'scoped' }),
      ],
    };
    const summary = summarizeProvider([snapshot, snapshot], NOW);
    expect(summary.headline?.id).toBe('seven-day');
    // The model window becomes a model block; a scoped window without a model stays secondary.
    expect(summary.models.map((model) => model.line.id)).toEqual(['fable']);
    expect(summary.secondary.map((line) => line.id)).toEqual(['oauth']);
  });

  test('cloud session credits never headline beside an actual limit', () => {
    const credits = win({
      id: 'cloud-session-credits',
      remaining: 0,
      resetAtMs: NOW + HOUR_MS,
      scope: 'scoped',
    });
    const fable = win({
      id: 'seven-day-fable',
      remaining: 80,
      periodHours: 168,
      scope: 'scoped',
      model: 'Fable',
    });
    const both: LedgerSnapshot = { plan: 'Max', windows: [credits, fable] };
    expect(summarizeProvider([both, both], NOW).headline?.id).toBe('seven-day-fable');

    // With nothing else reported, the credits still headline.
    const only: LedgerSnapshot = { plan: 'Max', windows: [credits] };
    expect(summarizeProvider([only], NOW).headline?.id).toBe('cloud-session-credits');
  });

  test('model blocks count the credentials that could serve the model now', () => {
    const cycleStart = NOW - 4 * DAY_MS;
    const reset = cycleStart + 7 * DAY_MS;
    const credential = (fable: number, sevenDay: number, pauses?: LedgerSnapshot['pauses']) => ({
      plan: 'Max',
      // Claude's ledger order: account-wide 7-day first, then the session, then Fable.
      windows: [
        win({
          id: 'seven-day',
          remaining: sevenDay,
          resetAtMs: reset,
          periodHours: 168,
          scope: 'account',
        }),
        win({ id: 'five-hour', remaining: 90, periodHours: 5, scope: 'account' }),
        win({
          id: 'fable',
          remaining: fable,
          resetAtMs: reset,
          periodHours: 168,
          scope: 'scoped',
          model: 'Fable',
        }),
      ],
      ...(pauses ? { pauses } : {}),
    });
    const summary = summarizeProvider(
      [
        credential(80, 80),
        // Over pace: 4 of 7 days gone with only 10% left — runs out before the reset.
        credential(10, 80),
        credential(0, 80, [{ scope: 'model', modelKey: 'claude-fable-5-1', untilMs: reset }]),
        null,
      ],
      NOW
    );
    expect(summary.headline?.id).toBe('seven-day');
    const [fable] = summary.models;
    expect(fable.model).toBe('Fable');
    expect(fable.carrying).toBe(3);
    expect(fable.serving).toBe(2);
    expect(fable.short).toBe(1);
    expect(fable.firstStopMs).not.toBeNull();
    expect(fable.firstStopMs as number).toBeLessThan(reset);
    expect(fable.line.capacity).toBe(400);
    expect(fable.line.totalRemaining).toBe(90);
  });

  test('reports no headline when nothing is loaded', () => {
    const summary = summarizeProvider([null, null], NOW);
    expect(summary.headline).toBeNull();
    expect(summary.models).toEqual([]);
    expect(summary.secondary).toEqual([]);
    expect(summary.loadedCount).toBe(0);
  });

  test('leaves the total unknown when no credential reports a figure', () => {
    const summary = summarizeProvider(
      [{ plan: null, windows: [win({ id: 'weekly', remaining: null })] }],
      NOW
    );
    expect(summary.headline?.totalRemaining).toBeNull();
    expect(summary.headline?.segments).toEqual([null]);
  });

  describe('weighted windows', () => {
    // Claude's ledger shape: the 7-day headline, the weighted session, a scoped extra.
    const credential = (
      sevenDay: number,
      session: number | null,
      weight: number,
      weightAssumed = false
    ): LedgerSnapshot => ({
      plan: null,
      windows: [
        win({ id: 'seven-day', remaining: sevenDay, periodHours: 168, scope: 'account' }),
        win({
          id: 'five-hour',
          remaining: session,
          resetAtMs: NOW + HOUR_MS,
          periodHours: 5,
          scope: 'account',
          weight,
          ...(weightAssumed ? { weightAssumed } : {}),
        }),
        win({ id: 'oauth', remaining: 90, periodHours: 168, scope: 'scoped' }),
      ],
    });
    /**
     * A Max 20x out of its 7-day limit, its 5-hour session reading untouched —
     * or, with `sevenDay` given, the same account with that much of the week left.
     */
    const gatedMax20 = (
      sevenDayResetAtMs: number | null,
      session: number | null = 100,
      sessionResetAtMs: number | null = null,
      sevenDay = 0
    ): LedgerSnapshot => ({
      plan: null,
      windows: [
        win({
          id: 'seven-day',
          remaining: sevenDay,
          resetAtMs: sevenDayResetAtMs,
          periodHours: 168,
          scope: 'account',
        }),
        win({
          id: 'five-hour',
          remaining: session,
          resetAtMs: sessionResetAtMs,
          periodHours: 5,
          scope: 'account',
          weight: 20,
        }),
      ],
    });
    // Pro, Team, Max 5x and Max 20x, plus one credential not loaded yet.
    const pool = [
      credential(80, 50, 1),
      credential(60, 80, 1.25),
      credential(40, 40, 5),
      credential(20, 90, 20),
      null,
    ];

    test('pools remaining × weight against 100 × weight per loaded credential', () => {
      const [session] = summarizeProvider(pool, NOW).weighted;
      expect(session.id).toBe('five-hour');
      // 50 + 80 × 1.25 + 40 × 5 + 90 × 20
      expect(session.totalRemaining).toBe(2150);
      // 100 + 125 + 500 + 2000. The unloaded credential's plan is unknown, so it is
      // left out of the pool — no capacity, and no segment the bar would draw.
      expect(session.capacity).toBe(2725);
      expect(session.segments).toEqual([50, 80, 40, 90]);
      expect(session.weighting).toEqual({ weights: [1, 1.25, 5, 20], assumed: 0 });
      expect('gated' in session).toBe(false);
      expect(session.coverage).toBe(4);
      expect(session.nextResetMs).toBe(NOW + HOUR_MS);
    });

    test('lists the weighted line apart from the folded secondary lines', () => {
      const summary = summarizeProvider(pool, NOW);
      expect(summary.headline?.id).toBe('seven-day');
      expect(summary.weighted.map((line) => line.id)).toEqual(['five-hour']);
      expect(summary.secondary.map((line) => line.id)).toEqual(['oauth']);
    });

    test('leaves unweighted lines exactly as they were', () => {
      const summary = summarizeProvider(pool, NOW);
      expect(summary.headline).toEqual({
        id: 'seven-day',
        label: 'seven-day',
        totalRemaining: 200,
        capacity: 500,
        segments: [80, 60, 40, 20, null],
        nextResetMs: null,
        coverage: 4,
        pace: { over: 0, on: 0, under: 0 },
      });
      expect('weighting' in summary.secondary[0]).toBe(false);
      expect(summary.secondary[0].capacity).toBe(500);
      expect(summarizeProvider(snapshots, NOW).weighted).toEqual([]);

      // Gating touches weighted and model-scoped lines only: with the weights
      // stripped, every line that is neither (the 5-hour one included) pools
      // exactly as an unweighted line always has.
      const gated = gatedMax20(NOW + 2 * DAY_MS);
      const fable = win({
        id: 'fable',
        remaining: 80,
        resetAtMs: NOW + 3 * DAY_MS,
        periodHours: 168,
        scope: 'scoped',
        model: 'Fable',
      });
      const withGate = [...pool, { ...gated, windows: [...gated.windows, fable] }];
      const unweighted = withGate.map((snapshot) =>
        snapshot === null
          ? null
          : {
              ...snapshot,
              windows: snapshot.windows.map(
                ({ weight: _weight, weightAssumed: _assumed, ...window }) => window
              ),
            }
      );
      const weightedSummary = summarizeProvider(withGate, NOW);
      const plain = summarizeProvider(unweighted, NOW);
      expect(weightedSummary.headline).toEqual(plain.headline);
      expect(weightedSummary.secondary).toEqual(
        plain.secondary.filter((l) => l.id !== 'five-hour')
      );
      const plainSession = plain.secondary.find((line) => line.id === 'five-hour');
      expect(plainSession?.totalRemaining).toBe(50 + 80 + 40 + 90 + 100);
      expect(plainSession?.capacity).toBe(600);
      // The model line is gated either way: it is model-scoped, weighted or not.
      expect(weightedSummary.models[0].line.gated).toBe(1);
      expect(plain.models[0].line.gated).toBe(1);
    });

    test('counts stand-in weights, and still pools a credential without a figure', () => {
      const [session] = summarizeProvider(
        [credential(80, 30, 20), credential(80, null, 1, true), credential(80, 70, 1, true)],
        NOW
      ).weighted;
      expect(session.totalRemaining).toBe(670);
      expect(session.capacity).toBe(2200);
      expect(session.segments).toEqual([30, null, 70]);
      expect(session.weighting?.assumed).toBe(2);
    });

    test('keeps segments and weights aligned past a credential without the window', () => {
      const withoutSession: LedgerSnapshot = {
        plan: null,
        windows: [win({ id: 'seven-day', remaining: 50, periodHours: 168, scope: 'account' })],
      };
      const summary = summarizeProvider(
        [credential(80, 40, 5), withoutSession, null, credential(80, 90, 20)],
        NOW
      );
      const [session] = summary.weighted;
      expect(session.segments).toEqual([40, 90]);
      expect(session.weighting?.weights).toEqual([5, 20]);
      expect(session.capacity).toBe(2500);
      expect(session.coverage).toBe(2);
      // The unweighted headline still keeps a blank segment for the unloaded credential.
      expect(summary.headline?.segments).toEqual([80, 50, null, 80]);
    });

    test('a weighted window headlines when nothing else is reported, still weighted', () => {
      const sessionOnly = (session: number, weight: number): LedgerSnapshot => ({
        plan: null,
        windows: [win({ id: 'five-hour', remaining: session, periodHours: 5, weight })],
      });
      const summary = summarizeProvider([sessionOnly(50, 1), sessionOnly(10, 20), null], NOW);
      expect(summary.headline?.id).toBe('five-hour');
      expect(summary.headline?.capacity).toBe(2100);
      expect(summary.headline?.totalRemaining).toBe(250);
      expect(summary.headline?.segments).toEqual([50, 10]);
      expect(summary.weighted).toEqual([]);
    });

    describe('a credential out of its 7-day limit', () => {
      const pro = (session: number, resetAtMs: number | null): LedgerSnapshot => ({
        plan: null,
        windows: [
          win({ id: 'seven-day', remaining: 60, periodHours: 168, scope: 'account' }),
          win({
            id: 'five-hour',
            remaining: session,
            resetAtMs,
            periodHours: 5,
            scope: 'account',
            weight: 1,
          }),
        ],
      });
      const sessionOf = (pooled: (LedgerSnapshot | null)[]) =>
        summarizeProvider(pooled, NOW).weighted[0];

      test('keeps its weight in capacity but counts none of its full session as left', () => {
        const session = sessionOf([pro(40, null), gatedMax20(NOW + 2 * DAY_MS)]);
        expect(session.capacity).toBe(2100);
        expect(session.totalRemaining).toBe(40);
        expect(session.segments).toEqual([40, 0]);
        expect(session.weighting).toEqual({ weights: [1, 20], assumed: 0 });
        expect(session.gated).toBe(1);
        // It next tops up when the 7-day limit resets…
        expect(session.nextResetMs).toBe(NOW + 2 * DAY_MS);
        // …unless another credential's session refills first.
        expect(sessionOf([pro(40, NOW + HOUR_MS), gatedMax20(NOW + 2 * DAY_MS)]).nextResetMs).toBe(
          NOW + HOUR_MS
        );
      });

      test('a 7-day reading whose reset has passed has already reset, so gates nothing', () => {
        const session = sessionOf([pro(40, null), gatedMax20(NOW - HOUR_MS)]);
        expect(session.totalRemaining).toBe(40 + 2000);
        expect(session.segments).toEqual([40, 100]);
        expect(session.gated).toBeUndefined();
      });

      test('an unknown 7-day reset still gates, with no top-up to report', () => {
        const session = sessionOf([pro(40, null), gatedMax20(null)]);
        expect(session.totalRemaining).toBe(40);
        expect(session.gated).toBe(1);
        expect(session.nextResetMs).toBeNull();
      });

      test('its own session neither paces nor names the next top-up', () => {
        // 90% used an hour into the session: over pace, were it not gated.
        const sessionReset = NOW + 4 * HOUR_MS;
        const open = sessionOf([gatedMax20(NOW + 2 * DAY_MS, 10, sessionReset, 50)]);
        expect(open.pace).toEqual({ over: 1, on: 0, under: 0 });
        expect(open.nextResetMs).toBe(sessionReset);
        const gated = sessionOf([gatedMax20(NOW + 2 * DAY_MS, 10, sessionReset)]);
        expect(gated.pace).toEqual({ over: 0, on: 0, under: 0 });
        expect(gated.nextResetMs).toBe(NOW + 2 * DAY_MS);
        expect(gated.totalRemaining).toBe(0);
      });

      test('with several used-up limits, it waits on the one that lifts last', () => {
        const twoGates: LedgerSnapshot = {
          ...gatedMax20(NOW + DAY_MS),
          windows: [
            ...gatedMax20(NOW + DAY_MS).windows,
            win({
              id: 'seven-day-other',
              remaining: 0,
              resetAtMs: NOW + 3 * DAY_MS,
              scope: 'account',
            }),
            // A scoped limit never gates the whole account.
            win({ id: 'scoped', remaining: 0, resetAtMs: NOW + 5 * DAY_MS, scope: 'scoped' }),
          ],
        };
        expect(sessionOf([twoGates]).nextResetMs).toBe(NOW + 3 * DAY_MS);
      });

      test('tops up when quota actually comes back, as the proxy reckons it', () => {
        const lift = NOW + HOUR_MS;
        const later = NOW + 4 * HOUR_MS;
        const topUp = (session: number | null, sessionResetAtMs: number | null) =>
          sessionOf([gatedMax20(lift, session, sessionResetAtMs)]).nextResetMs;
        // A spent session that resets after the lift: nothing is usable until it does.
        expect(topUp(0, later)).toBe(later);
        // …and with its reset unknown, nothing is known to come back at all.
        expect(topUp(0, null)).toBeNull();
        // A part-used session: its unused part comes back at the lift.
        expect(topUp(30, later)).toBe(lift);
        expect(topUp(30, null)).toBe(lift);
        // A session that resets before the lift, or is untouched, all comes back at the lift.
        expect(sessionOf([gatedMax20(later, 0, lift)]).nextResetMs).toBe(later);
        expect(topUp(100, later)).toBe(lift);
        // No session figure: the lift, as before.
        expect(topUp(null, later)).toBe(lift);
      });

      test('only an account-wide limit gates; one without a scope does not', () => {
        const unscoped: LedgerSnapshot = {
          plan: null,
          windows: gatedMax20(NOW + 2 * DAY_MS).windows.map((window) =>
            window.id === 'seven-day' ? { ...window, scope: undefined } : window
          ),
        };
        const session = sessionOf([unscoped]);
        expect(session.gated).toBeUndefined();
        expect(session.totalRemaining).toBe(2000);
      });
    });

    test('nothing loaded yet leaves no weighted line', () => {
      const summary = summarizeProvider([null, null], NOW);
      expect(summary.weighted).toEqual([]);
    });
  });
});

describe('summarizeProvider: model-scoped lines', () => {
  // Claude's ledger shape: the account-wide 7-day and 5-hour limits, then Fable.
  const claudeLike = ({
    sevenDay = 60,
    sevenDayReset = NOW + 2 * DAY_MS,
    session = 50,
    sessionReset = NOW + 2 * HOUR_MS,
    fable = 50,
    fableReset = NOW + 3 * DAY_MS,
  }: {
    sevenDay?: number;
    sevenDayReset?: number | null;
    session?: number;
    sessionReset?: number | null;
    fable?: number;
    fableReset?: number | null;
  } = {}): LedgerSnapshot => ({
    plan: null,
    windows: [
      win({
        id: 'seven-day',
        remaining: sevenDay,
        resetAtMs: sevenDayReset,
        periodHours: 168,
        scope: 'account',
      }),
      win({
        id: 'five-hour',
        remaining: session,
        resetAtMs: sessionReset,
        periodHours: 5,
        scope: 'account',
      }),
      win({
        id: 'fable',
        remaining: fable,
        resetAtMs: fableReset,
        periodHours: 168,
        scope: 'scoped',
        model: 'Fable',
      }),
    ],
  });
  const fableOf = (snapshots: (LedgerSnapshot | null)[]) =>
    summarizeProvider(snapshots, NOW).models[0].line;

  test('are unchanged when nothing is gated', () => {
    // An empty 5-hour session closes a lane for a while but takes no Fable from the pool.
    expect(
      fableOf([claudeLike({ fable: 70 }), claudeLike({ session: 0, fable: 80 }), null])
    ).toEqual({
      id: 'fable',
      label: 'fable',
      totalRemaining: 150,
      capacity: 300,
      segments: [70, 80, null],
      nextResetMs: NOW + 3 * DAY_MS,
      coverage: 2,
      pace: { over: 0, on: 0, under: 2 },
    });
  });

  test('count a credential out of its 7-day limit as empty, keeping its place in capacity', () => {
    const line = fableOf([
      claudeLike({ fable: 70, fableReset: NOW + 4 * DAY_MS }),
      claudeLike({ sevenDay: 0, fable: 80 }),
      null,
    ]);
    expect(line.totalRemaining).toBe(70);
    expect(line.capacity).toBe(300);
    expect(line.segments).toEqual([70, 0, null]);
    expect(line.gated).toBe(1);
    expect(line.coverage).toBe(2);
    // Its unused Fable comes back when the 7-day limit lifts, before either Fable reset.
    expect(line.nextResetMs).toBe(NOW + 2 * DAY_MS);
    expect(line.pace).toEqual({ over: 0, on: 0, under: 1 });
    expect('weighting' in line).toBe(false);
  });

  test('time the top-up as the proxy does', () => {
    const topUp = (fable: number, fableReset: number | null) =>
      fableOf([claudeLike({ sevenDay: 0, fable, fableReset })]).nextResetMs;
    // Part left, resetting after the lift: the unused part comes back at the lift.
    expect(topUp(80, NOW + 3 * DAY_MS)).toBe(NOW + 2 * DAY_MS);
    // Spent, resetting after the lift: nothing comes back until its own reset.
    expect(topUp(0, NOW + 3 * DAY_MS)).toBe(NOW + 3 * DAY_MS);
    expect(topUp(0, null)).toBeNull();
    // Resetting before the lift: all of it comes back at the lift.
    expect(topUp(0, NOW + DAY_MS)).toBe(NOW + 2 * DAY_MS);
  });

  test('an exhausted 5-hour session does not gate the weekly Fable line', () => {
    const line = fableOf([claudeLike({ session: 0, sessionReset: NOW + HOUR_MS, fable: 80 })]);
    expect(line.totalRemaining).toBe(80);
    expect(line.segments).toEqual([80]);
    expect(line.gated).toBeUndefined();
  });

  test('a stale 7-day reading gates nothing; an unknown reset gates with no top-up', () => {
    const stale = fableOf([claudeLike({ sevenDay: 0, sevenDayReset: NOW - HOUR_MS, fable: 80 })]);
    expect(stale.totalRemaining).toBe(80);
    expect(stale.gated).toBeUndefined();

    const unknown = fableOf([claudeLike({ sevenDay: 0, sevenDayReset: null, fable: 80 })]);
    expect(unknown.totalRemaining).toBe(0);
    expect(unknown.segments).toEqual([0]);
    expect(unknown.gated).toBe(1);
    expect(unknown.nextResetMs).toBeNull();
  });

  test('the gate leaves account-wide and scoped non-model lines as they were', () => {
    const summary = summarizeProvider([claudeLike({ sevenDay: 0, session: 100 })], NOW);
    expect(summary.headline?.totalRemaining).toBe(0);
    expect(summary.secondary.find((line) => line.id === 'five-hour')?.totalRemaining).toBe(100);
    expect(summary.headline?.gated).toBeUndefined();
  });
});

describe('provider ledger extractors', () => {
  test('every quota provider registers a ledger extractor', () => {
    for (const type of QUOTA_TAB_ORDER) {
      expect(typeof QUOTA_ADAPTERS[type].ledger).toBe('function');
    }
  });

  test('Claude leads with the account-wide 7-day limit and reads percent remaining', () => {
    const quota: ClaudeQuotaState = {
      status: 'success',
      planType: 'plan_max',
      windows: [
        {
          id: 'five-hour',
          label: '5-hour limit',
          labelKey: 'claude_quota.five_hour',
          scope: 'account',
          usedPercent: 0,
          resetLabel: '-',
          resetAtMs: null,
          periodHours: 5,
        },
        {
          id: 'seven-day',
          label: '7-day limit',
          labelKey: 'claude_quota.seven_day',
          scope: 'account',
          usedPercent: 21,
          resetLabel: '-',
          resetAtMs: NOW + DAY_MS,
          periodHours: 168,
        },
        {
          id: 'seven-day-fable',
          label: '7-day Fable',
          labelKey: 'claude_quota.seven_day_model',
          labelParams: { model: 'Fable 5.1' },
          scope: 'scoped',
          model: 'Fable 5.1',
          usedPercent: 42,
          resetLabel: '-',
          resetAtMs: NOW + DAY_MS,
          periodHours: 168,
        },
      ],
    };
    const ledger = buildClaudeLedger(quota, i18n.t);
    expect(ledger.plan).toBe('Max');
    expect(ledger.windows.map((window) => window.id)).toEqual([
      'seven-day',
      'five-hour',
      'seven-day-fable',
    ]);
    expect(ledger.windows.map((window) => window.remaining)).toEqual([79, 100, 58]);
    expect(ledger.windows[1].resetAtMs).toBeNull();
    // Scope and model survive into the ledger, and the label is the payload's model name.
    expect(ledger.windows.map((window) => window.scope)).toEqual(['account', 'account', 'scoped']);
    expect(ledger.windows[2]).toMatchObject({ model: 'Fable 5.1', label: '7-day Fable 5.1' });
  });

  test('Claude shows the Max size when the profile reports one', () => {
    const quota: ClaudeQuotaState = { status: 'success', planType: 'plan_max5', windows: [] };
    expect(buildClaudeLedger(quota, i18n.t).plan).toBe('Max 5x');
  });

  describe('Claude 5-hour and 7-day weights', () => {
    const claudeQuota = (planType: string | null, session = 50): ClaudeQuotaState => ({
      status: 'success',
      planType,
      windows: [
        {
          id: 'five-hour',
          label: '5-hour limit',
          labelKey: 'claude_quota.five_hour',
          scope: 'account',
          usedPercent: 100 - session,
          resetLabel: '-',
          resetAtMs: NOW + HOUR_MS,
          periodHours: 5,
        },
        {
          id: 'seven-day',
          label: '7-day limit',
          labelKey: 'claude_quota.seven_day',
          scope: 'account',
          usedPercent: 30,
          resetLabel: '-',
          resetAtMs: NOW + DAY_MS,
          periodHours: 168,
        },
      ],
    });

    test('weights the 5-hour window in Pro sessions and the 7-day in Pro weeks, by plan', () => {
      const cases: [string | null, number, number, boolean][] = [
        ['plan_pro', 1, 1, false],
        ['plan_team', 1.25, 1.25, false],
        ['plan_max5', 5, 5, false],
        // A Max 20x session is twenty Pro sessions, its week only ten Pro weeks.
        ['plan_max20', 20, 10, false],
        // Unsized plans and a failed profile request count as one Pro, flagged.
        ['plan_max', 1, 1, true],
        ['plan_free', 1, 1, true],
        ['plan_enterprise', 1, 1, true],
        [null, 1, 1, true],
      ];
      for (const [planType, sessionWeight, weeklyWeight, assumed] of cases) {
        const ledger = buildClaudeLedger(claudeQuota(planType), i18n.t);
        const [sevenDay, session] = ledger.windows;
        expect(session.id).toBe('five-hour');
        expect(session.weight).toBe(sessionWeight);
        expect(session.weightAssumed === true).toBe(assumed);
        expect(sevenDay.id).toBe('seven-day');
        expect(sevenDay.weight).toBe(weeklyWeight);
        expect(sevenDay.weightAssumed === true).toBe(assumed);
      }
    });

    test('weights the Fable limit in Pro weeks and leaves other model limits unweighted', () => {
      const modelWindow = (id: string, model: string) => ({
        id,
        label: `7-day ${model}`,
        scope: 'scoped' as const,
        model,
        usedPercent: 20,
        resetLabel: '-',
        resetAtMs: NOW + DAY_MS,
        periodHours: 168,
      });
      const quota = claudeQuota('plan_max20');
      quota.windows = [
        ...(quota.windows ?? []),
        modelWindow('seven-day-fable', 'Fable 5.1'),
        modelWindow('seven-day-opus', 'Opus'),
      ];
      const windows = buildClaudeLedger(quota, i18n.t).windows;
      const fable = windows.find((window) => window.id === 'seven-day-fable');
      const opus = windows.find((window) => window.id === 'seven-day-opus');
      // As the proxy's Fable figure: a Max 20x Fable allowance is ten Pro weeks.
      expect(fable?.weight).toBe(10);
      expect(opus && 'weight' in opus).toBe(false);
    });

    test('two Pro, a Max 5x and a Max 20x pool to 2700% of Pro sessions and 1700% of Pro weeks', () => {
      const summary = summarizeProvider(
        [
          buildClaudeLedger(claudeQuota('plan_pro', 40), i18n.t),
          buildClaudeLedger(claudeQuota('plan_pro', 60), i18n.t),
          buildClaudeLedger(claudeQuota('plan_max5', 20), i18n.t),
          buildClaudeLedger(claudeQuota('plan_max20', 75), i18n.t),
        ],
        NOW
      );
      // Each has 70% of its week left: 70 × (1 + 1 + 5 + 10).
      expect(summary.headline?.id).toBe('seven-day');
      expect(summary.headline?.capacity).toBe(1700);
      expect(summary.headline?.totalRemaining).toBe(1190);
      expect(summary.headline?.weighting).toEqual({ weights: [1, 1, 5, 10], assumed: 0 });
      expect(summary.secondary).toEqual([]);
      const [session] = summary.weighted;
      expect(session.capacity).toBe(2700);
      expect(session.totalRemaining).toBe(40 + 60 + 100 + 1500);
      expect(session.weighting?.weights).toEqual([1, 1, 5, 20]);
    });
  });

  test('Claude accounts without a Fable limit lead with the 7-day limit and get no Fable column', () => {
    const quota: ClaudeQuotaState = {
      status: 'success',
      planType: 'plan_max',
      windows: [
        {
          id: 'five-hour',
          label: '5-hour limit',
          usedPercent: 10,
          resetLabel: '-',
          resetAtMs: null,
          periodHours: 5,
        },
        {
          id: 'seven-day',
          label: '7-day limit',
          usedPercent: 30,
          resetLabel: '-',
          resetAtMs: NOW + DAY_MS,
          periodHours: 168,
        },
      ],
    };
    const ledger = buildClaudeLedger(quota, i18n.t);
    expect(ledger.windows.map((window) => window.id)).toEqual(['seven-day', 'five-hour']);
    const summary = summarizeProvider([ledger, ledger], NOW);
    expect(summary.headline?.id).toBe('seven-day');
    expect(summary.headline?.totalRemaining).toBe(140);
    expect(buildLedgerColumns([ledger]).map((column) => column.id)).not.toContain(
      'seven-day-fable'
    );
  });

  test('Codex leads with the weekly account window', () => {
    const quota: CodexQuotaState = {
      status: 'success',
      planType: 'plus',
      windows: [
        {
          id: 'five-hour',
          label: '5h',
          usedPercent: 10,
          resetLabel: '-',
          resetAtMs: NOW + HOUR_MS,
          periodHours: 5,
        },
        {
          id: 'weekly',
          label: 'weekly',
          usedPercent: 83,
          resetLabel: '-',
          resetAtMs: NOW + 2 * DAY_MS,
          periodHours: 168,
        },
      ],
    };
    const ledger = buildCodexLedger(quota, i18n.t);
    expect(ledger.plan).toBe(i18n.t('codex_quota.plan_plus'));
    expect(ledger.windows.map((window) => [window.id, window.remaining])).toEqual([
      ['weekly', 17],
      ['five-hour', 90],
    ]);
  });

  describe('Codex Plus-unit weights', () => {
    const codexWindow = (
      id: string,
      usedPercent: number,
      periodHours: number | null = 168
    ): CodexQuotaState['windows'][number] => ({
      id,
      label: id,
      usedPercent,
      resetLabel: '-',
      resetAtMs: NOW + DAY_MS,
      periodHours,
    });

    const codexQuota = (
      planType: string | null,
      windows: CodexQuotaState['windows'] = [codexWindow('weekly', 0)]
    ): CodexQuotaState => ({ status: 'success', planType, windows });

    test('weights each account window by plan, counting unsized plans as Plus', () => {
      const cases: [string | null, number, boolean][] = [
        ['plus', 1, false],
        ['team', 1, false],
        ['prolite', 5, false],
        ['self_serve_business_prolite', 1, false],
        ['pro', 10, false],
        ['promax', 25, false],
        // Free, an unknown tier and a failed profile request count as one Plus, flagged.
        ['free', 1, true],
        ['unknown-plan', 1, true],
        [null, 1, true],
      ];
      for (const [planType, weight, assumed] of cases) {
        const ledger = buildCodexLedger(
          codexQuota(planType, [
            codexWindow('weekly', 20, 168),
            codexWindow('five-hour', 20, 5),
            codexWindow('monthly', 20, 720),
          ]),
          i18n.t
        );
        expect(ledger.windows.map((window) => window.id)).toEqual([
          'weekly',
          'five-hour',
          'monthly',
        ]);
        for (const window of ledger.windows) {
          expect(window.weight).toBe(weight);
          expect(window.weightAssumed === true).toBe(assumed);
        }
      }
    });

    test('leaves code-review and model-scoped windows unweighted', () => {
      const ledger = buildCodexLedger(
        codexQuota('promax', [
          codexWindow('weekly', 10),
          codexWindow('code-review-weekly', 10),
          codexWindow('gpt-5-3-codex-spark-weekly-0', 10),
        ]),
        i18n.t
      );
      const byId = Object.fromEntries(ledger.windows.map((window) => [window.id, window]));
      expect(byId.weekly.weight).toBe(25);
      expect('weight' in byId['code-review-weekly']).toBe(false);
      expect('weight' in byId['gpt-5-3-codex-spark-weekly-0']).toBe(false);
    });

    test('pools a Pro 500 and a Pro 200 in Plus units', () => {
      const pro500 = (usedPercent: number) =>
        buildCodexLedger(codexQuota('promax', [codexWindow('weekly', usedPercent)]), i18n.t);
      const pro200 = (usedPercent: number) =>
        buildCodexLedger(codexQuota('pro', [codexWindow('weekly', usedPercent)]), i18n.t);

      const full = summarizeProvider([pro500(0), pro200(0)], NOW);
      expect(full.headline?.id).toBe('weekly');
      expect(full.headline?.capacity).toBe(3500);
      expect(full.headline?.totalRemaining).toBe(3500);
      expect(full.headline?.weighting).toEqual({ weights: [25, 10], assumed: 0 });
      expect(full.headline?.segments).toEqual([100, 100]);

      // Pro 500 at 80% left + Pro 200 at 50% left = 2000 + 500 of 2500 + 1000.
      const partial = summarizeProvider([pro500(20), pro200(50)], NOW);
      expect(partial.headline?.totalRemaining).toBe(2500);
      expect(partial.headline?.capacity).toBe(3500);
      expect(partial.headline?.segments).toEqual([80, 50]);
    });

    test('gates a credential out of the 5-hour pool when its weekly limit is exhausted', () => {
      const pro500Exhausted = buildCodexLedger(
        codexQuota('promax', [codexWindow('weekly', 100, 168), codexWindow('five-hour', 0, 5)]),
        i18n.t
      );
      const plusHealthy = buildCodexLedger(
        codexQuota('plus', [codexWindow('weekly', 50, 168), codexWindow('five-hour', 0, 5)]),
        i18n.t
      );
      const summary = summarizeProvider([pro500Exhausted, plusHealthy], NOW);
      expect(summary.headline?.id).toBe('weekly');
      expect(summary.headline?.totalRemaining).toBe(50);
      expect(summary.headline?.capacity).toBe(2600);

      const session = summary.weighted.find((line) => line.id === 'five-hour');
      expect(session?.capacity).toBe(2600);
      expect(session?.totalRemaining).toBe(100);
      expect(session?.segments).toEqual([0, 100]);
      expect(session?.gated).toBe(1);
    });

    test('formats the scale beside a pooled Codex card', () => {
      expect(formatCodexPlusUnitsScale(i18n.t)).toBe(
        'Plus 100% · Team 100% · Pro 100 500% · Pro 200 1000% · Pro 500 2500%'
      );
    });
  });

  const billing = (overrides: Partial<XaiBillingSummary>): XaiBillingSummary => ({
    mode: 'billing',
    periodType: 'weekly',
    usagePercent: 40,
    productUsage: [],
    monthlyLimitCents: null,
    usedCents: null,
    includedUsedCents: null,
    onDemandCapCents: null,
    onDemandUsedCents: null,
    onDemandUsedPercent: null,
    usedPercent: null,
    resetAtMs: NOW + DAY_MS,
    periodEnd: new Date(NOW + DAY_MS).toISOString(),
    ...overrides,
  });

  test('xAI exposes the weekly limit, and paid-health accounts expose only a plan', () => {
    const weekly: XaiQuotaState = { status: 'success', billing: billing({}) };
    const ledger = buildXaiLedger(weekly, i18n.t);
    expect(ledger.windows.map((window) => [window.id, window.remaining])).toEqual([['weekly', 60]]);

    const paid: XaiQuotaState = {
      status: 'success',
      billing: billing({ mode: 'paid-health', planLabel: 'SuperGrok Heavy' }),
    };
    expect(buildXaiLedger(paid, i18n.t)).toEqual({ plan: 'SuperGrok Heavy', windows: [] });
  });

  test('Antigravity prefixes bucket labels with the group only when there are several', () => {
    const bucket = {
      id: 'weekly',
      label: 'Weekly limit',
      remainingFraction: 0.25,
      periodHours: 168,
    };
    const single: AntigravityQuotaState = {
      status: 'success',
      groups: [{ id: 'gemini', label: 'Gemini models', buckets: [bucket] }],
    };
    const double: AntigravityQuotaState = {
      status: 'success',
      groups: [
        { id: 'gemini', label: 'Gemini models', buckets: [bucket] },
        { id: 'claude', label: 'Claude and GPT models', buckets: [bucket] },
      ],
    };
    const one = buildAntigravityLedger(single, i18n.t);
    expect(one.windows.map((window) => [window.label, window.remaining])).toEqual([
      [i18n.t('antigravity_quota.weekly_limit'), 25],
    ]);
    const two = buildAntigravityLedger(double, i18n.t);
    expect(two.windows.map((window) => window.id)).toEqual(['gemini:weekly', 'claude:weekly']);
    expect(two.windows[0].label).toContain(i18n.t('antigravity_quota.group_gemini_models'));
  });
});
