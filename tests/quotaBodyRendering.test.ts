/**
 * Provider bodies rendered end-to-end.
 *
 * Bodies receive their class map as a prop and import no stylesheet, so unlike
 * QuotaCard they can be rendered directly here — which is the only place the
 * "absolute plus countdown" pairing is checked as actual markup rather than as
 * a formatter's return value.
 */

import { beforeAll, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '@/i18n';
import type { TFunction } from 'i18next';
import { CodexQuotaBody } from '@/features/quota/providers/codex/CodexQuotaBody';
import { ClaudeQuotaBody } from '@/features/quota/providers/claude/ClaudeQuotaBody';
import { KimiQuotaBody } from '@/features/quota/providers/kimi/KimiQuotaBody';
import { AntigravityQuotaBody } from '@/features/quota/providers/antigravity/AntigravityQuotaBody';
import { PluginQuotaBody } from '@/features/quota/providers/plugin/PluginQuotaBody';
import { QuotaPaceProvider } from '@/features/quota/components/QuotaPace';
import { buildClaudeLedger } from '@/features/quota/providers/claude/ledger';
import { QUOTA_CLASS_KEYS, bindPaceClasses, bindQuotaClasses } from '@/features/quota/types';
import { formatInstantShort } from '@/utils/quota';
import { DAY_MS, HOUR_MS } from '@/utils/time/durations';
import type {
  AntigravityQuotaState,
  ClaudeQuotaState,
  CodexQuotaState,
  KimiQuotaState,
  PluginQuotaState,
} from '@/types';

const classes = bindQuotaClasses(
  Object.fromEntries(QUOTA_CLASS_KEYS.map((key) => [key, key])),
  'test-host'
);

/**
 * useNow() freezes to module-load time under renderToStaticMarkup (it reads
 * getServerSnapshot), so instants are placed relative to the real clock.
 */
const now = Date.now();

// The i18n fallback is zh-CN; pin English so the countdown assertions read.
beforeAll(async () => {
  await i18n.changeLanguage('en');
});

describe('CodexQuotaBody', () => {
  const quota: CodexQuotaState = {
    status: 'success',
    planType: 'pro',
    windows: [
      {
        id: 'primary',
        label: '5-hour limit',
        usedPercent: 38,
        resetLabel: '08-02 18:00',
        resetAtMs: now + 3 * HOUR_MS,
        periodHours: 5,
      },
    ],
    rateLimitResetCredits: [
      {
        id: 'credit-1',
        status: 'available',
        grantedAt: new Date(now - DAY_MS).toISOString(),
        expiresAt: new Date(now + 11 * DAY_MS).toISOString(),
      },
    ],
    rateLimitResetCreditsAvailableCount: 1,
  };

  test.each(['en', 'zh-CN', 'zh-TW', 'ru'])(
    'renders Business Premium as a plain plan in %s',
    async (language) => {
      await i18n.changeLanguage(language);
      try {
        for (const planType of ['self_serve_business_prolite', '  SELF_SERVE_BUSINESS_PROLITE  ']) {
          const markup = renderToStaticMarkup(
            createElement(CodexQuotaBody, { quota: { ...quota, planType }, classes })
          );
          expect(markup).toContain('<span class="codexPlanValue">Business Premium</span>');
          expect(markup).not.toContain('self_serve_business_prolite');
        }
      } finally {
        await i18n.changeLanguage('en');
      }
    }
  );

  test.each([
    ['promax', 'Pro 500', 'elitePlanValue'],
    ['pro', 'Pro 200', 'premiumPlanValue'],
    ['prolite', 'Pro 100', 'premiumPlanValue'],
    ['team', 'Team', 'codexPlanValue'],
    ['self_serve_business_usage_based', 'self_serve_business_usage_based', 'codexPlanValue'],
  ])('preserves the label and badge for %s', (planType, label, className) => {
    const markup = renderToStaticMarkup(
      createElement(CodexQuotaBody, { quota: { ...quota, planType }, classes })
    );
    expect(markup).toContain(`<span class="${className}">${label}</span>`);
  });

  test.each([
    ['en', 'Credit balance', 'Unlimited'],
    ['zh-CN', 'Credit 余额', '无限额'],
    ['zh-TW', 'Credit 餘額', '無限額'],
    ['ru', 'Остаток кредитов', 'Без ограничений'],
  ])(
    'renders account credits independently of manual resets in %s',
    async (language, label, unlimited) => {
      await i18n.changeLanguage(language);
      try {
        const balance = renderToStaticMarkup(
          createElement(CodexQuotaBody, { quota: { ...quota, creditBalance: '0' }, classes })
        );
        expect(balance).toContain(label);
        expect(balance).toContain('<span class="codexPlanValue">0</span>');
        const infinite = renderToStaticMarkup(
          createElement(CodexQuotaBody, {
            quota: { ...quota, creditBalance: null, creditsUnlimited: true },
            classes,
          })
        );
        expect(infinite).toContain(label);
        expect(infinite).toContain(unlimited);
        const absent = renderToStaticMarkup(createElement(CodexQuotaBody, { quota, classes }));
        expect(absent).not.toContain(label);
      } finally {
        await i18n.changeLanguage('en');
      }
    }
  );

  test('renders a window reset as absolute plus countdown', () => {
    const markup = renderToStaticMarkup(createElement(CodexQuotaBody, { quota, classes }));

    expect(markup).toContain('08-02 18:00');
    expect(markup).toContain('quotaResetRelative');
    expect(markup).toMatch(/3 hours/);
  });

  test('renders reset-credit expiry in local time with a countdown', () => {
    const markup = renderToStaticMarkup(createElement(CodexQuotaBody, { quota, classes }));

    expect(markup).toContain(formatInstantShort(now + 11 * DAY_MS));
    expect(markup).toMatch(/11 days/);
  });

  test('highlights a credit expiring within the final hour', () => {
    const creditFirst: CodexQuotaState = {
      ...quota,
      windows: [{ ...quota.windows[0], resetAtMs: now + 5 * DAY_MS }],
      rateLimitResetCredits: [
        {
          id: 'credit-1',
          status: 'available',
          grantedAt: new Date(now - DAY_MS).toISOString(),
          expiresAt: new Date(now + 30 * 60_000).toISOString(),
        },
      ],
    };
    const markup = renderToStaticMarkup(
      createElement(CodexQuotaBody, { quota: creditFirst, classes })
    );

    expect(markup).toContain('codexResetCreditRowSoon');
    expect(markup).not.toContain('quotaRowSoon');
  });

  test('does not emphasize a reset countdown more than one hour away', () => {
    const markup = renderToStaticMarkup(createElement(CodexQuotaBody, { quota, classes }));

    expect(markup).not.toContain('quotaRowSoon');
    expect(markup).not.toContain('quotaResetRelativeSoon');
    expect(markup).not.toContain('codexResetCreditRowSoon');
  });

  test('emphasizes a reset countdown within the final hour', () => {
    const urgent: CodexQuotaState = {
      ...quota,
      windows: [{ ...quota.windows[0], resetAtMs: now + 30 * 60_000 }],
    };
    const markup = renderToStaticMarkup(createElement(CodexQuotaBody, { quota: urgent, classes }));

    expect(markup).toContain('quotaResetRelativeSoon');
  });

  test('highlights nothing once every instant is in the past', () => {
    const stale: CodexQuotaState = {
      ...quota,
      windows: [{ ...quota.windows[0], resetAtMs: now - HOUR_MS }],
      rateLimitResetCredits: [],
      rateLimitResetCreditsAvailableCount: null,
    };
    const markup = renderToStaticMarkup(createElement(CodexQuotaBody, { quota: stale, classes }));

    expect(markup).not.toContain('Soon');
  });

  test('keeps the baked label alone when the store entry predates resetAtMs', () => {
    const stale: CodexQuotaState = {
      ...quota,
      windows: [{ ...quota.windows[0], resetAtMs: undefined, periodHours: undefined }],
      rateLimitResetCredits: [],
      rateLimitResetCreditsAvailableCount: null,
    };
    const markup = renderToStaticMarkup(createElement(CodexQuotaBody, { quota: stale, classes }));

    expect(markup).toContain('08-02 18:00');
    expect(markup).not.toContain('quotaResetRelative');
  });
});

describe('KimiQuotaBody', () => {
  test('renders the concrete reset time alongside its countdown', () => {
    const resetAtMs = now + 3 * HOUR_MS;
    const quota: KimiQuotaState = {
      status: 'success',
      rows: [
        {
          id: 'summary',
          label: 'Weekly limit',
          used: 34,
          limit: 100,
          resetHint: '3h',
          resetAtMs,
          periodHours: 168,
        },
      ],
    };
    const markup = renderToStaticMarkup(createElement(KimiQuotaBody, { quota, classes }));

    expect(markup).toContain(formatInstantShort(resetAtMs));
    expect(markup).toContain('quotaResetRelative');
    expect(markup).toMatch(/3 hours/);
    expect(markup).not.toContain('resets in 3h');
  });
});

describe('ClaudeQuotaBody', () => {
  test('pairs each window reset with a countdown', () => {
    const quota: ClaudeQuotaState = {
      status: 'success',
      windows: [
        {
          id: 'five_hour',
          label: '5-hour',
          usedPercent: 12,
          resetLabel: '08-02 17:00',
          resetAtMs: now + 2 * HOUR_MS,
          periodHours: 5,
        },
        {
          id: 'seven_day',
          label: '7-day',
          usedPercent: 60,
          resetLabel: '08-06 04:00',
          resetAtMs: now + 4 * DAY_MS,
          periodHours: 168,
        },
      ],
    };
    const markup = renderToStaticMarkup(createElement(ClaudeQuotaBody, { quota, classes }));

    expect(markup).toContain('08-02 17:00');
    expect(markup).toContain('08-06 04:00');
    expect(markup).toMatch(/2 hours/);
    expect(markup).toMatch(/4 days/);
  });
});

describe('window hierarchy and pace', () => {
  const paceClasses = bindPaceClasses(
    new Proxy({}, { get: (_, key) => String(key) }) as Record<string, string>,
    'test-host'
  );
  const t = i18n.t.bind(i18n) as TFunction;

  /** Real Claude ids: the 5-hour and 7-day windows gate the account, the rest are per model. */
  const claudeSubscription = (fiveHourUsed: number, opusUsed = 20): ClaudeQuotaState => ({
    status: 'success',
    planType: 'plan_max5',
    windows: [
      {
        id: 'five-hour',
        label: '5-hour',
        usedPercent: fiveHourUsed,
        resetLabel: '08-02 17:00',
        resetAtMs: now + 3 * HOUR_MS, // 2 of 5 hours gone: 40% elapsed
        periodHours: 5,
      },
      {
        id: 'seven-day',
        label: '7-day',
        usedPercent: 40,
        resetLabel: '08-06 04:00',
        resetAtMs: now + 4 * DAY_MS, // 3 of 7 days gone: ~43% elapsed
        periodHours: 168,
      },
      {
        id: 'seven-day-opus',
        label: 'Opus',
        usedPercent: opusUsed,
        resetLabel: '08-06 04:00',
        resetAtMs: now + 4 * DAY_MS,
        periodHours: 168,
      },
    ],
  });
  /** The body inside its host's pace provider, as a card or ledger detail renders it. */
  const renderClaude = (quota: ClaudeQuotaState) =>
    renderToStaticMarkup(
      createElement(QuotaPaceProvider, {
        snapshot: buildClaudeLedger(quota, t),
        classes: paceClasses,
        children: createElement(ClaudeQuotaBody, { quota, classes }),
      })
    );
  /** Each quota row as { tier, markup }, in document order. */
  const rows = (markup: string) =>
    markup
      .split('<div class="quotaRow"')
      .slice(1)
      .map((row) => ({ tier: row.match(/^ data-quota-tier="([^"]+)"/)?.[1], markup: row }));

  test('Claude leads with the account windows and sets per-model windows apart', () => {
    const markup = renderClaude(claudeSubscription(60));

    expect(rows(markup).map((row) => row.tier)).toEqual(['primary', 'primary', 'scoped']);
    // The per-model group is titled, and comes after both account windows.
    const title = i18n.t('claude_quota.section_scoped');
    expect(markup).toContain(`<span class="antigravityQuotaGroupTitle">${title}</span>`);
    expect(markup.indexOf(title)).toBeGreaterThan(markup.indexOf('7-day'));
    expect(markup.indexOf(title)).toBeLessThan(markup.indexOf('Opus'));
  });

  test('Claude reads the scope its payload states, ahead of the window id', () => {
    const quota = claudeSubscription(60);
    const markup = renderClaude({
      ...quota,
      windows: [
        { ...quota.windows[2], id: 'seven-day-fable', scope: 'scoped', model: 'Fable' },
        { ...quota.windows[0], scope: 'account' },
        { ...quota.windows[1], scope: 'account' },
      ],
    });

    // Payload order put the model window first; the account windows still lead.
    expect(rows(markup).map((row) => row.tier)).toEqual(['primary', 'primary', 'scoped']);
  });

  test('Claude omits the per-model title when no account window is reported', () => {
    const quota = claudeSubscription(60);
    const markup = renderClaude({ ...quota, windows: quota.windows.slice(2) });

    expect(rows(markup).map((row) => row.tier)).toEqual(['scoped']);
    expect(markup).not.toContain(i18n.t('claude_quota.section_scoped'));
  });

  test('Claude keeps cloud session credits with the money rows, after every limit', () => {
    const quota = claudeSubscription(60);
    const markup = renderClaude({
      ...quota,
      windows: [
        {
          id: 'cloud-session-credits',
          label: 'Cloud session credits',
          scope: 'scoped',
          usedPercent: 12,
          resetLabel: '',
          resetAtMs: null,
          periodHours: null,
        },
        ...quota.windows,
      ],
    });

    expect(rows(markup).map((row) => row.tier)).toEqual(['primary', 'primary', 'scoped', 'scoped']);
    expect(markup.indexOf('Cloud session credits')).toBeGreaterThan(markup.indexOf('Opus'));
  });

  test('puts the pace tick where an even spend would leave the fill', () => {
    // 40% of the 5-hour window has elapsed, so an even spend would have 60% left.
    const [fiveHour] = rows(renderClaude(claudeSubscription(60)));

    expect(fiveHour.markup).toMatch(
      /<span class="paceMark" style="left:(59\.9\d*|60(\.0\d*)?)%" aria-hidden="true">/
    );
  });

  test('says an over-pace window in words, with when it runs dry', () => {
    // 60% used at 40% elapsed: 20 points ahead; at 30%/hour it empties 80 minutes from now.
    const [fiveHour] = rows(renderClaude(claudeSubscription(60)));

    expect(fiveHour.markup).toContain('<div class="pace paceOver"');
    expect(fiveHour.markup).toContain('<span class="paceText">20% over pace</span>');
    expect(fiveHour.markup).toContain('<span class="paceDetail">empty in 1 hour</span>');
    expect(fiveHour.markup).toContain('title="60% used with 40% of the window elapsed"');
  });

  test('reads on-pace and under-pace windows without a run-out time', () => {
    const [onPace] = rows(renderClaude(claudeSubscription(40)));
    const [under] = rows(renderClaude(claudeSubscription(15)));

    expect(onPace.markup).toContain('<div class="pace paceOn"');
    expect(onPace.markup).toContain('<span class="paceText">On pace</span>');
    expect(under.markup).toContain('<div class="pace paceUnder"');
    expect(under.markup).toContain('<span class="paceText">25% under pace</span>');
    for (const row of [onPace, under]) {
      expect(row.markup).not.toContain('paceDetail');
      expect(row.markup).not.toContain('empty in');
    }
  });

  test('a used-up window says so and adds nothing else', () => {
    const [fiveHour] = rows(renderClaude(claudeSubscription(100)));

    expect(fiveHour.markup).toContain('<div class="pace paceUsedUp"');
    expect(fiveHour.markup).toContain('<span class="paceText">Used up</span>');
    expect(fiveHour.markup).not.toContain('paceDetail');
  });

  test('a window with no period or a passed reset gets neither tick nor pace line', () => {
    const quota = claudeSubscription(60);
    const noPeriod = renderClaude({
      ...quota,
      windows: [{ ...quota.windows[0], periodHours: null }],
    });
    const passed = renderClaude({
      ...quota,
      windows: [{ ...quota.windows[0], resetAtMs: now - HOUR_MS }],
    });

    for (const markup of [noPeriod, passed]) {
      expect(markup).toContain('quotaBarFill');
      expect(markup).not.toContain('paceMark');
      expect(markup).not.toContain('class="pace ');
    }
  });

  test('other providers mark the windows that gate the whole account', () => {
    const codex = renderToStaticMarkup(
      createElement(CodexQuotaBody, {
        classes,
        quota: {
          status: 'success',
          planType: 'pro',
          windows: [
            {
              id: 'five-hour',
              label: '5-hour limit',
              usedPercent: 80,
              resetLabel: '',
              resetAtMs: now + 4 * HOUR_MS,
              periodHours: 5,
            },
            {
              id: 'code-review-weekly',
              label: 'Code review',
              usedPercent: 10,
              resetLabel: '',
              resetAtMs: now + 4 * DAY_MS,
              periodHours: 168,
            },
          ],
        },
      })
    );

    expect(rows(codex).map((row) => row.tier)).toEqual(['primary', 'scoped']);
  });

  test('the pace line is localized', async () => {
    await i18n.changeLanguage('zh-CN');
    try {
      const [fiveHour] = rows(renderClaude(claudeSubscription(60)));
      expect(fiveHour.markup).toContain('<span class="paceText">超出节奏 20%</span>');
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});

describe('quota group notes', () => {
  const bucket = { id: 'b1', label: 'Daily', remainingFraction: 0.6 };

  test('Antigravity puts "models in this group" behind an InfoTip after the group title', () => {
    const quota: AntigravityQuotaState = {
      status: 'success',
      groups: [
        {
          id: 'g1',
          label: 'Custom group',
          description: 'Models within this group: model-a, model-b',
          buckets: [bucket],
        },
        { id: 'g2', label: 'Bare group', buckets: [{ ...bucket, id: 'b2' }] },
      ],
    };
    const markup = renderToStaticMarkup(createElement(AntigravityQuotaBody, { quota, classes }));
    const note = i18n.t('antigravity_quota.group_models_description', {
      models: 'model-a, model-b',
    });
    // Title, then the InfoTip as its sibling; no visible description line under the title.
    expect(markup).toContain(
      '<span class="antigravityQuotaGroupTitle">Custom group</span><button type="button" data-info-tip=""'
    );
    expect(markup).toContain(
      `aria-label="${i18n.t('common.more_info_about', { label: 'Custom group' })}"`
    );
    expect(markup).toContain(`hidden="">${note}</span>`);
    expect(markup).not.toContain('antigravityQuotaGroupDescription');
    // A group without a description gets no icon.
    expect(markup.match(/data-info-tip=""/g)).toHaveLength(1);
  });

  test('plugin groups carry their description the same way', () => {
    const quota: PluginQuotaState = {
      status: 'success',
      summary: [],
      groups: [
        { id: 'g1', label: 'Credits', description: 'Shared by every model', buckets: [bucket] },
      ],
    };
    const markup = renderToStaticMarkup(createElement(PluginQuotaBody, { quota, classes }));
    expect(markup).toContain(
      '<span class="antigravityQuotaGroupTitle">Credits</span><button type="button" data-info-tip=""'
    );
    expect(markup).toContain('hidden="">Shared by every model</span>');
    expect(markup).not.toContain('antigravityQuotaGroupDescription');
  });
});
