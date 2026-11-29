/**
 * Credential health: one status per credential, and the counts behind the KPI
 * strip.
 *
 * A row or card answers "how is this credential doing"; twenty of them do not
 * answer "how is the fleet doing" until someone has read all twenty. This
 * reduces each credential to one of five mutually exclusive statuses so the
 * page can count them, filter by them, and label every ledger row and card
 * with its own.
 *
 * It reads the same flat windows the ledger draws (ledgerModel.ts) and paces
 * them with the same model (paceModel.ts), so a chip, a KPI count and a ledger
 * cell can never disagree about one credential.
 *
 * Health is about quota. Whether the proxy will route to a credential at all —
 * a pause, a disabled or unavailable credential — is a separate fact with its
 * own model (laneModel.ts) and its own marks on a row.
 *
 * Pure and React-free: `nowMs` is passed in and nothing here imports the store
 * (tests/quotaHealth.test.ts).
 */

import { CLAUDE_CLOUD_SESSION_CREDITS_ID } from '@/utils/quota';
import type { QuotaWindowScope } from '@/types';
import type { LedgerWindow } from './ledgerModel';
import { computeWindowPace, isRunningShort } from './paceModel';
import type { QuotaProviderType } from './providers/types';

/** Mutually exclusive: every credential has exactly one. */
export const QUOTA_HEALTH_STATUSES = ['healthy', 'low', 'exhausted', 'error', 'unloaded'] as const;

export type QuotaHealthStatus = (typeof QUOTA_HEALTH_STATUSES)[number];

/**
 * Status filters, in display order. `over_pace` is not a health status: it
 * overlaps the others (a healthy credential can be burning fast), so it is
 * counted separately and never drawn in the proportion bar.
 */
export const QUOTA_HEALTH_FILTERS = ['all', ...QUOTA_HEALTH_STATUSES, 'over_pace'] as const;

export type QuotaHealthFilter = (typeof QUOTA_HEALTH_FILTERS)[number];

export const isQuotaHealthFilter = (value: unknown): value is QuotaHealthFilter =>
  typeof value === 'string' && (QUOTA_HEALTH_FILTERS as readonly string[]).includes(value);

/** Below this share remaining a limit counts as low; matches the meter's red band. */
export const QUOTA_LOW_THRESHOLD = 30;

/** Claude windows that gate every model, for a payload that does not tag its windows. */
export const CLAUDE_ACCOUNT_WINDOW_IDS: readonly string[] = ['five-hour', 'seven-day'];

/** Codex windows that apply to the whole account rather than one model or feature. */
export const CODEX_ACCOUNT_WINDOW_IDS: readonly string[] = ['five-hour', 'weekly', 'monthly'];

/**
 * What a used-up window stops. `account` limits gate the whole credential
 * (Claude's 5-hour and 7-day windows); `scoped` limits gate one model or pool,
 * so one of them running out narrows the credential rather than stopping it.
 *
 * Claude says which is which in its payload (older cached readings fall back to
 * the two account window ids). For the rest the answer follows from the
 * provider's shape: Codex's extra windows limit one model or feature,
 * Antigravity and plugin buckets are independent model pools, xAI's on-demand
 * cap only ends pay-as-you-go overflow, and everything else is one account
 * allowance.
 */
export function healthScope(
  provider: QuotaProviderType,
  window: Pick<LedgerWindow, 'id' | 'scope'>
): QuotaWindowScope {
  if (window.scope) return window.scope;
  const accountIds =
    provider === 'claude'
      ? CLAUDE_ACCOUNT_WINDOW_IDS
      : provider === 'codex'
        ? CODEX_ACCOUNT_WINDOW_IDS
        : null;
  if (accountIds) return accountIds.includes(window.id) ? 'account' : 'scoped';
  if (provider === 'antigravity' || provider === 'plugin') return 'scoped';
  if (provider === 'xai' && window.id === 'on-demand') return 'scoped';
  return 'account';
}

/** One limit that reports how much is left. */
interface Meter {
  window: LedgerWindow;
  remaining: number;
  scope: QuotaWindowScope;
}

/**
 * The windows that count as limits: they report a figure, and they are not a
 * balance. Claude's cloud session credits are money left to spend, not a rate
 * limit, so a spent balance neither exhausts nor lowers the credential.
 */
function collectMeters(provider: QuotaProviderType, windows: readonly LedgerWindow[]): Meter[] {
  return windows.flatMap((window): Meter[] =>
    window.remaining === null || window.id === CLAUDE_CLOUD_SESSION_CREDITS_ID
      ? []
      : [{ window, remaining: window.remaining, scope: healthScope(provider, window) }]
  );
}

export interface QuotaHealth {
  status: QuotaHealthStatus;
  /**
   * A request is in flight. Kept apart from `status` so a refresh does not
   * reclassify the credential: it stays wherever its last reading put it.
   */
  loading: boolean;
  /** Smallest share remaining across its limits; null when none report one. */
  lowestRemaining: number | null;
  /** At least one limit is projected to run dry before its reset (paceModel's `isRunningShort`). */
  overPace: boolean;
}

const UNLOADED: QuotaHealth = {
  status: 'unloaded',
  loading: false,
  lowestRemaining: null,
  overPace: false,
};

/** Status implied by the limits alone, ignoring whether the read succeeded. */
function statusFromMeters(meters: readonly Meter[]): 'healthy' | 'low' | 'exhausted' {
  if (meters.length === 0) return 'healthy';
  // Used up means nothing left, as it does for a ledger lane's empty gate: 0.4%
  // left still serves requests, and reads "<1%" rather than exhausted.
  const spent = (meter: Meter) => meter.remaining <= 0;
  // One spent account-wide limit stops the credential; scoped limits only do
  // so once every one of them is spent.
  if (meters.some((meter) => meter.scope === 'account' && spent(meter)) || meters.every(spent)) {
    return 'exhausted';
  }
  return meters.some((meter) => meter.remaining < QUOTA_LOW_THRESHOLD) ? 'low' : 'healthy';
}

/**
 * Health of one credential.
 *
 * `status` is the quota request's state; `windows` are the credential's ledger
 * windows, or null when no reading is held. Claude keeps its last observation
 * while refreshing and after a failed read, so windows can accompany any state.
 *
 * - never requested → `unloaded`;
 * - failed read → `error`, even when an earlier observation is still shown;
 * - otherwise by its limits: `exhausted`, `low` (under 30% on any limit), or
 *   `healthy`. A successful read with no measurable limit is `healthy`: the
 *   credential answered and reported nothing wrong.
 *
 * While a refresh is in flight the status comes from whatever reading is still
 * held, so a credential does not jump between statuses mid-refresh.
 */
export function resolveQuotaHealth(
  provider: QuotaProviderType,
  status: string | undefined,
  windows: readonly LedgerWindow[] | null,
  nowMs: number
): QuotaHealth {
  if (!status || status === 'idle') return UNLOADED;

  const meters = collectMeters(provider, windows ?? []);
  const lowestRemaining = meters.length
    ? Math.min(...meters.map((meter) => meter.remaining))
    : null;
  const overPace = meters.some(
    (meter) => meter.remaining > 0 && isRunningShort(computeWindowPace(meter.window, nowMs))
  );

  if (status === 'error') {
    return { status: 'error', loading: false, lowestRemaining, overPace };
  }
  if (status === 'loading') {
    return {
      status: meters.length > 0 ? statusFromMeters(meters) : 'unloaded',
      loading: true,
      lowestRemaining,
      overPace,
    };
  }
  return { status: statusFromMeters(meters), loading: false, lowestRemaining, overPace };
}

/**
 * Whether a credential belongs under a filter.
 *
 * A credential mid-refresh passes every filter: its new status is not known
 * yet, and dropping it from the list the moment "refresh" is pressed would
 * make the row being refreshed vanish from under the pointer.
 */
export function matchesHealthFilter(health: QuotaHealth, filter: QuotaHealthFilter): boolean {
  if (filter === 'all' || health.loading) return true;
  if (filter === 'over_pace') return health.overPace;
  return health.status === filter;
}

export type QuotaHealthCounts = Record<QuotaHealthFilter, number>;

/** Count of credentials under each filter; `all` is the size of the list. */
export function countQuotaHealth(healths: Iterable<QuotaHealth>): QuotaHealthCounts {
  const counts: QuotaHealthCounts = {
    all: 0,
    healthy: 0,
    low: 0,
    exhausted: 0,
    error: 0,
    unloaded: 0,
    over_pace: 0,
  };
  for (const health of healths) {
    counts.all += 1;
    counts[health.status] += 1;
    if (health.overPace) counts.over_pace += 1;
  }
  return counts;
}
