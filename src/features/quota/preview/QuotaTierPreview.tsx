/**
 * DEV-ONLY preview: plan tiers (standard / premium=gold / flagship=Hetian jade with gold bezel).
 *
 * Registered in App.tsx only when `import.meta.env.DEV` is true, outside the
 * auth guard, so it can be opened without a backend or real accounts:
 *   http://localhost:5173/#/__preview/quota-tiers
 * Renders the real summary strip, KPI strip, ledger, cards and timeline with
 * mocked quota states, composed the way QuotaPage composes them (same ledger
 * snapshots, same health helpers, same filter).
 * Copy is intentionally not localized — this page never ships.
 */

import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CardLayoutSwitch } from '@/components/ui/CardLayoutSwitch';
import { StackedColumns } from '@/components/ui/StackedColumns';
import type { CardLayout } from '@/components/ui/cardLayout';
import { useNow } from '@/hooks/useNow';
import { useThemeStore } from '@/stores';
import type {
  AntigravityQuotaState,
  AuthFileItem,
  ClaudeQuotaState,
  CodexQuotaState,
  CodexQuotaWindow,
  KimiQuotaState,
  Theme,
  XaiBillingSummary,
  XaiQuotaState,
} from '@/types';
import { HOUR_MS, DAY_MS } from '@/utils/time/durations';
import { QuotaCard } from '../components/QuotaCard';
import { QuotaLedger } from '../components/QuotaLedger';
import { QuotaSummaryStrip, type QuotaSummaryGroup } from '../components/QuotaSummaryStrip';
import { QuotaKpiStrip } from '../components/QuotaKpiStrip';
import { QuotaTimeline } from '../components/QuotaTimeline';
import {
  QUOTA_COMPACT_COLUMNS,
  QUOTA_STACKED_COLUMNS,
  QUOTA_TAB_ORDER,
  QUOTA_VIEW_MODES,
  type QuotaViewMode,
} from '../constants';
import {
  countQuotaHealth,
  matchesHealthFilter,
  resolveQuotaHealth,
  type QuotaHealth,
  type QuotaHealthFilter,
} from '../health';
import { credentialBlockFromAuthFile, ledgerPausesFromCooldowns } from '../laneModel';
import { summarizeProvider, type LedgerSnapshot } from '../ledgerModel';
import type { QuotaFileEntry } from '../logic';
import { maskEmailsInText } from '../maskEmail';
import { QUOTA_ADAPTERS, type QuotaCardState } from '../providers';
import pageStyles from '../QuotaPage.module.scss';
import styles from './QuotaTierPreview.module.scss';

interface MockAccount {
  entry: QuotaFileEntry;
  quota: QuotaCardState;
}

const THEMES: { value: Theme; label: string }[] = [
  { value: 'light', label: '羊毛纸' },
  { value: 'white', label: '纯白' },
  { value: 'dark', label: '暗色' },
];

const CARD_STAGGER_MS = 50;
const SIMULATED_REFRESH_MS = 1200;

const file = (name: string, type: string, extra: Partial<AuthFileItem> = {}): AuthFileItem => ({
  name,
  type,
  provider: type,
  ...extra,
});

const codexWindow = (
  id: string,
  label: string,
  usedPercent: number,
  resetInMs: number,
  periodHours: number
): CodexQuotaWindow => ({
  id,
  label,
  usedPercent,
  resetLabel: '',
  resetAtMs: Date.now() + resetInMs,
  periodHours,
});

const codexQuota = (planType: string, used: [number, number], soon = false): CodexQuotaState => ({
  status: 'success',
  planType,
  subscriptionActiveUntil: new Date(Date.now() + 26 * DAY_MS).toISOString(),
  windows: [
    codexWindow('five-hour', '5-hour limit', used[0], soon ? 0.4 * HOUR_MS : 3 * HOUR_MS, 5),
    codexWindow('weekly', 'Weekly limit', used[1], 4 * DAY_MS, 168),
  ],
});

const xaiBilling = (
  planLabel: string,
  planTier: XaiBillingSummary['planTier'],
  usedPercent: number,
  limitCents = 150_000
): XaiBillingSummary => ({
  mode: 'billing',
  periodType: 'monthly',
  usagePercent: null,
  productUsage: [],
  monthlyLimitCents: limitCents,
  usedCents: limitCents * (usedPercent / 100),
  includedUsedCents: limitCents * (usedPercent / 100),
  onDemandCapCents: null,
  onDemandUsedCents: null,
  onDemandUsedPercent: null,
  usedPercent,
  planLabel,
  planTier,
  billingPeriodEnd: new Date(Date.now() + 6 * DAY_MS).toISOString(),
});

const antigravityQuota = (plan: string, remaining: [number, number]): AntigravityQuotaState => ({
  status: 'success',
  subscription: { plan, tierName: null, tierId: null },
  groups: [
    {
      id: 'gemini',
      label: 'Gemini 3 Pro',
      buckets: [
        {
          id: 'gemini',
          label: 'Gemini 3 Pro',
          remainingFraction: remaining[0],
          resetTime: new Date(Date.now() + 6 * HOUR_MS).toISOString(),
        },
      ],
    },
    {
      id: 'claude',
      label: 'Claude Sonnet',
      buckets: [
        {
          id: 'claude',
          label: 'Claude Sonnet',
          remainingFraction: remaining[1],
          resetTime: new Date(Date.now() + 6 * HOUR_MS).toISOString(),
        },
      ],
    },
  ],
});

/**
 * `fiveHourLeftMs` / `weekLeftMs` place "now" inside each window, so a mock can
 * be over pace (much used, little elapsed) or under it (little used, much elapsed).
 * `fableUsed` adds the model-scoped weekly Fable limit, which gives the Claude
 * group its lanes in the ledger.
 */
const claudeQuota = (
  planType: string,
  used: [number, number],
  fiveHourLeftMs = 2 * HOUR_MS,
  weekLeftMs = 3 * DAY_MS,
  fableUsed: number | null = null,
  full = false
): ClaudeQuotaState => ({
  status: 'success',
  planType,
  observedAt: new Date().toISOString(),
  extraUsage: full
    ? {
        isEnabled: true,
        monthlyLimit: 5000,
        usedCredits: 1240,
        utilization: 24.8,
        currency: 'USD',
        disabledReason: null,
        userDisabled: false,
        spendLimitReached: false,
      }
    : null,
  windows: [
    {
      id: 'five-hour',
      label: '5-hour limit',
      labelKey: 'claude_quota.five_hour',
      scope: 'account',
      usedPercent: used[0],
      resetLabel: '',
      resetAtMs: Date.now() + fiveHourLeftMs,
      periodHours: 5,
    },
    {
      id: 'seven-day',
      label: 'Weekly limit',
      labelKey: 'claude_quota.seven_day',
      scope: 'account',
      usedPercent: used[1],
      resetLabel: '',
      resetAtMs: Date.now() + weekLeftMs,
      periodHours: 168,
    },
    ...(fableUsed === null
      ? []
      : [
          {
            id: 'seven-day-fable',
            label: '7-day Fable',
            labelKey: 'claude_quota.seven_day_model',
            labelParams: { model: 'Fable' },
            scope: 'scoped' as const,
            model: 'Fable',
            usedPercent: fableUsed,
            resetLabel: '',
            resetAtMs: Date.now() + weekLeftMs,
            periodHours: 168,
          },
        ]),
    ...(full
      ? [
          {
            id: 'seven-day-sonnet',
            label: 'Sonnet',
            labelKey: 'claude_quota.seven_day_sonnet',
            scope: 'scoped' as const,
            usedPercent: 22,
            resetLabel: '',
            resetAtMs: Date.now() + weekLeftMs,
            periodHours: 168,
          },
        ]
      : []),
  ],
});

/** The proxy's cooldowns on a credential, as the auth-file list reports them. */
const cooldowns = (
  ...records: { scope: 'credential' | 'model'; modelKey?: string; seconds: number }[]
): Pick<AuthFileItem, 'cooldownSnapshot'> => ({
  cooldownSnapshot: {
    receivedAtMs: Date.now(),
    records: records.map((record) => ({
      scope: record.scope,
      modelKey: record.modelKey,
      remainingSeconds: record.seconds,
    })) as NonNullable<AuthFileItem['cooldownSnapshot']>['records'],
  },
});

const NO_COOLDOWNS = cooldowns();

const buildAccounts = (): MockAccount[] => [
  // Claude subscriptions across the pace range: over, on, under, exhausted — plus
  // the proxy-side states a ledger row has to keep apart from quota health.
  {
    entry: {
      type: 'claude',
      file: file('claude-ana.lopez@example.com.json', 'claude', NO_COOLDOWNS),
    },
    quota: claudeQuota('plan_max20', [58, 74], 3.5 * HOUR_MS, 4.2 * DAY_MS, 41, true),
  },
  {
    entry: {
      type: 'claude',
      file: file('claude-ben.osei@example.com.json', 'claude', NO_COOLDOWNS),
    },
    quota: claudeQuota('plan_max5', [44, 52], 2.6 * HOUR_MS, 3.3 * DAY_MS, 30),
  },
  {
    entry: {
      type: 'claude',
      file: file('claude-chen.wei@example.com.json', 'claude', NO_COOLDOWNS),
    },
    quota: claudeQuota('plan_pro', [9, 18], 1 * HOUR_MS, 1.5 * DAY_MS, 12),
  },
  {
    entry: {
      type: 'claude',
      file: file('claude-dana.kim@example.com.json', 'claude', NO_COOLDOWNS),
    },
    quota: claudeQuota('plan_max5', [100, 91], 2.2 * HOUR_MS, 0.8 * DAY_MS, 64),
  },
  {
    // One Fable id paused by the proxy: the Fable lane is partly paused.
    entry: {
      type: 'claude',
      file: file(
        'claude-eli.novak@example.com.json',
        'claude',
        cooldowns({ scope: 'model', modelKey: 'claude-fable-5-1', seconds: 2400 })
      ),
    },
    quota: claudeQuota('plan_max20', [22, 100], 3 * HOUR_MS, 2.4 * DAY_MS, 55),
  },
  {
    // A credential-wide pause: every lane waits on the proxy, whatever the quota says.
    entry: {
      type: 'claude',
      file: file(
        'claude-fay.adams@example.com.json',
        'claude',
        cooldowns({ scope: 'credential', seconds: 5400 })
      ),
    },
    quota: claudeQuota('plan_team', [31, 47], 4 * HOUR_MS, 5 * DAY_MS, 20),
  },
  {
    // The proxy will not select it at all: quota stays readable, lanes do not open.
    entry: {
      type: 'claude',
      file: file('claude-gus.meyer@example.com.json', 'claude', {
        ...NO_COOLDOWNS,
        unavailable: true,
        unavailable_reason: 'auth',
        status_message: 'token expired',
      }),
    },
    quota: claudeQuota('plan_pro', [0, 36], 4.4 * HOUR_MS, 6 * DAY_MS, 8),
  },
  {
    entry: {
      type: 'claude',
      file: file('claude-hana.sato@example.com.json', 'claude', NO_COOLDOWNS),
    },
    quota: { status: 'idle', windows: [] } as ClaudeQuotaState,
  },
  ...['Allegro', 'Allegretto', 'Moderato', 'Andante'].map((planName): MockAccount => ({
    entry: { type: 'kimi', file: file(`kimi-${planName.toLowerCase()}.json`, 'kimi') },
    quota: {
      status: 'success',
      planName,
      rows: [
        {
          id: 'five-hour',
          labelKey: 'kimi_quota.limit_window',
          labelParams: { duration: '5h' },
          used: 25,
          limit: 100,
          resetAtMs: Date.now() + 2 * HOUR_MS,
          periodHours: 5,
        },
      ],
    } as KimiQuotaState,
  })),
  {
    entry: { type: 'codex', file: file('codex-pro500.json', 'codex') },
    quota: codexQuota('promax', [6, 21]),
  },
  {
    entry: { type: 'xai', file: file('grok-heavy.json', 'xai') },
    quota: {
      status: 'success',
      billing: xaiBilling('SuperGrok Heavy', 'elite', 43),
    } as XaiQuotaState,
  },
  {
    entry: { type: 'antigravity', file: file('antigravity-ultra.json', 'antigravity') },
    quota: antigravityQuota('ultra', [0.91, 0.27]),
  },
  {
    entry: { type: 'codex', file: file('codex-pro200.json', 'codex') },
    quota: codexQuota('pro', [18, 54]),
  },
  {
    entry: { type: 'xai', file: file('grok-supergrok.json', 'xai') },
    quota: {
      status: 'success',
      billing: xaiBilling('SuperGrok', 'premium', 61, 15_000),
    } as XaiQuotaState,
  },
  {
    entry: { type: 'codex', file: file('codex-pro100.json', 'codex') },
    quota: codexQuota('prolite', [82, 48], true),
  },
  {
    entry: { type: 'antigravity', file: file('antigravity-ultra-lite.json', 'antigravity') },
    quota: antigravityQuota('ultra-lite', [0.64, 0.12]),
  },
  {
    entry: { type: 'codex', file: file('codex-plus.json', 'codex') },
    quota: codexQuota('plus', [0, 29]),
  },
  {
    entry: { type: 'codex', file: file('codex-business.json', 'codex') },
    quota: codexQuota('self_serve_business_prolite', [40, 33]),
  },
  {
    entry: { type: 'codex', file: file('codex-team.json', 'codex') },
    quota: { status: 'error', windows: [], error: 'HTTP 401' } as CodexQuotaState,
  },
  {
    // Idle card: no plan styling until quota data arrives.
    entry: {
      type: 'codex',
      file: file('codex-pro500-idle.json', 'codex', { plan_type: 'promax' }),
    },
    quota: { status: 'idle', windows: [] } as CodexQuotaState,
  },
];

const entryKey = (entry: QuotaFileEntry) => `${entry.type}:${entry.file.name}`;

export function QuotaTierPreview() {
  const { t } = useTranslation();
  const theme = useThemeStore((state) => state.theme);
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const setTheme = useThemeStore((state) => state.setTheme);
  const [accounts] = useState(buildAccounts);
  const [refreshing, setRefreshing] = useState(false);
  const [replayKey, setReplayKey] = useState(0);
  const [view, setView] = useState<QuotaViewMode>('ledger');
  const [showEmails, setShowEmails] = useState(false);
  const [layout, setLayout] = useState<CardLayout>('stacked');
  const [healthFilter, setHealthFilter] = useState<QuotaHealthFilter>('all');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const now = useNow();

  const quotaByKey = useMemo(
    () =>
      new Map(
        accounts.map((account): [string, QuotaCardState] => [
          entryKey(account.entry),
          refreshing && account.quota.status === 'success' ? { status: 'loading' } : account.quota,
        ])
      ),
    [accounts, refreshing]
  );
  const quotaFor = useCallback(
    (entry: QuotaFileEntry) => quotaByKey.get(entryKey(entry)),
    [quotaByKey]
  );

  // Same join as QuotaPage: the ledger reading plus the proxy's pauses and availability.
  const snapshots = useMemo(() => {
    const map = new Map<string, LedgerSnapshot>();
    accounts.forEach(({ entry }) => {
      const quota = quotaByKey.get(entryKey(entry));
      if (quota?.status !== 'success') return;
      const pauses = ledgerPausesFromCooldowns(entry.file.cooldownSnapshot);
      map.set(entryKey(entry), {
        ...QUOTA_ADAPTERS[entry.type].ledger(quota, t),
        pauses,
        block: credentialBlockFromAuthFile(entry.file, pauses),
      });
    });
    return map;
  }, [accounts, quotaByKey, t]);
  const snapshotFor = useCallback(
    (entry: QuotaFileEntry) => snapshots.get(entryKey(entry)) ?? null,
    [snapshots]
  );

  const healthByKey = useMemo(
    () =>
      new Map(
        accounts.map(({ entry }): [string, QuotaHealth] => {
          const key = entryKey(entry);
          return [
            key,
            resolveQuotaHealth(
              entry.type,
              quotaByKey.get(key)?.status,
              snapshots.get(key)?.windows ?? null,
              now
            ),
          ];
        })
      ),
    [accounts, quotaByKey, snapshots, now]
  );
  const healthFor = useCallback(
    (entry: QuotaFileEntry) => healthByKey.get(entryKey(entry)) as QuotaHealth,
    [healthByKey]
  );
  const counts = useMemo(() => countQuotaHealth(healthByKey.values()), [healthByKey]);
  const visible = useMemo(
    () =>
      accounts
        .map((account) => account.entry)
        .filter((entry) => matchesHealthFilter(healthFor(entry), healthFilter))
        // Provider order, as the page's default sort gives it.
        .sort((a, b) => QUOTA_TAB_ORDER.indexOf(a.type) - QUOTA_TAB_ORDER.indexOf(b.type)),
    [accounts, healthFor, healthFilter]
  );

  const summaryGroups = useMemo<QuotaSummaryGroup[]>(
    () =>
      QUOTA_TAB_ORDER.flatMap((provider): QuotaSummaryGroup[] => {
        const entries = accounts
          .map((account) => account.entry)
          .filter((entry) => entry.type === provider);
        if (entries.length === 0) return [];
        return [
          {
            provider,
            summary: summarizeProvider(entries.map(snapshotFor), now),
            unavailable: entries.filter(
              (entry) =>
                credentialBlockFromAuthFile(
                  entry.file,
                  ledgerPausesFromCooldowns(entry.file.cooldownSnapshot)
                ) !== null
            ).length,
          },
        ];
      }),
    [accounts, snapshotFor, now]
  );

  const simulateRefresh = () => {
    setRefreshing(true);
    window.setTimeout(() => setRefreshing(false), SIMULATED_REFRESH_MS);
  };

  return (
    <div className={styles.page}>
      <header className={styles.toolbar}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>额度驾驶舱预览</h1>
          <p className={styles.subtitle}>
            开发环境预览，模拟数据。账本 / 卡片 / 时间线共用同一份快照、节奏与健康状态。
          </p>
        </div>
        <div className={styles.controls}>
          <div className={styles.segmented} role="group" aria-label="主题">
            {THEMES.map((option) => (
              <button
                key={option.value}
                type="button"
                className={styles.segment}
                aria-pressed={theme === option.value}
                onClick={() => setTheme(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className={styles.segmented} role="group" aria-label="视图">
            {QUOTA_VIEW_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                className={styles.segment}
                aria-pressed={view === mode}
                onClick={() => setView(mode)}
              >
                {t(`quota_management.view_${mode}`)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={styles.replay}
            aria-pressed={showEmails}
            onClick={() => setShowEmails((value) => !value)}
          >
            {t(showEmails ? 'quota_management.hide_emails' : 'quota_management.show_emails')}
          </button>
          <button
            type="button"
            className={styles.replay}
            onClick={simulateRefresh}
            disabled={refreshing}
          >
            模拟刷新（档位应保持）
          </button>
          <button
            type="button"
            className={styles.replay}
            onClick={() => setReplayKey((key) => key + 1)}
          >
            重播入场
          </button>
        </div>
      </header>

      <section className={styles.section}>
        <QuotaSummaryStrip groups={summaryGroups} resolvedTheme={resolvedTheme} now={now} />
        <QuotaKpiStrip
          counts={counts}
          loadedCount={counts.healthy + counts.low + counts.exhausted}
          value={healthFilter}
          onChange={setHealthFilter}
        />
        {view === 'ledger' ? (
          <QuotaLedger
            entries={visible}
            quotaFor={quotaFor}
            snapshotFor={snapshotFor}
            healthFor={healthFor}
            resolvedTheme={resolvedTheme}
            now={now}
            canUseActions
            resettingName={null}
            maskEmails={!showEmails}
            onRefresh={simulateRefresh}
            onReset={() => undefined}
          />
        ) : view === 'timeline' ? (
          <QuotaTimeline
            entries={visible}
            quotaFor={quotaFor}
            displayNameFor={(name) => (showEmails ? name : maskEmailsInText(name))}
            resolvedTheme={resolvedTheme}
          />
        ) : (
          <>
            <div className={styles.controls}>
              <CardLayoutSwitch value={layout} onChange={setLayout} />
            </div>
            <StackedColumns
              key={replayKey}
              stacked={layout !== 'even'}
              className={layout === 'even' ? pageStyles.grid : undefined}
              {...(layout === 'compact' ? QUOTA_COMPACT_COLUMNS : QUOTA_STACKED_COLUMNS)}
              items={visible.map((entry, index) => {
                const key = entryKey(entry);
                const quota = quotaFor(entry);
                return {
                  key,
                  settled: quota?.status !== 'loading',
                  node: (
                    <QuotaCard
                      key={key}
                      entry={entry}
                      quota={quota}
                      snapshot={snapshotFor(entry)}
                      health={healthFor(entry)}
                      resolvedTheme={resolvedTheme}
                      maskEmails={!showEmails}
                      canRefresh
                      resetting={false}
                      entranceDelayMs={index * CARD_STAGGER_MS}
                      glance={layout === 'compact' ? !expanded.has(key) : undefined}
                      onToggleGlance={() =>
                        setExpanded((previous) => {
                          const next = new Set(previous);
                          if (!next.delete(key)) next.add(key);
                          return next;
                        })
                      }
                      onRefresh={simulateRefresh}
                      onReset={() => undefined}
                    />
                  ),
                };
              })}
            />
          </>
        )}
      </section>
    </div>
  );
}
