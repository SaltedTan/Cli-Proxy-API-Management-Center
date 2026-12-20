import type { TFunction } from 'i18next';
import type { CodexQuotaState } from '@/types';
import {
  BUSINESS_PREMIUM_CODEX_PLAN_TYPE,
  normalizePlanType,
  PRO_CODEX_PLAN_TYPE,
  PRO_LITE_CODEX_PLAN_TYPES,
  PRO_MAX_CODEX_PLAN_TYPES,
} from '@/utils/quota';
import { orderLedgerWindows, remainingFromUsed, usableMs } from '../../ledgerModel';
import type { LedgerSnapshot, LedgerWindow } from '../../ledgerModel';
import { resolveCodexPlanLabel } from './planLabel';

/** Account windows lead; model-scoped and code-review windows follow in payload order. */
const CODEX_HEADLINE_ORDER = ['weekly', 'five-hour', 'monthly'] as const;

/** Codex's 5-hour session window; the summary reads its pool in Plus 5-hour units. */
export const CODEX_SESSION_WINDOW_ID = 'five-hour';
/** Codex's monthly window (Team/Business); the summary reads its pool in Plus monthly units. */
export const CODEX_MONTHLY_WINDOW_ID = 'monthly';

/**
 * Account-wide windows, weighed in Plus units so a Pro 500 account pools as
 * twenty-five Plus accounts. Code-review and per-model windows stay unweighted.
 */
const CODEX_WEIGHTED_WINDOW_IDS: ReadonlySet<string> = new Set([
  'weekly',
  CODEX_SESSION_WINDOW_ID,
  CODEX_MONTHLY_WINDOW_ID,
]);

/**
 * Each plan's allowance in Plus units (Plus = 1), so the summary pools mixed
 * plans proportionally: a Pro 200 account holds ten Plus allowances, a Pro 500
 * twenty-five. Business Premium shares the Plus tier (see planTier.ts).
 */
const codexPlusUnits = (planType: string | null | undefined): number | undefined => {
  const normalized = normalizePlanType(planType);
  if (!normalized) return undefined;
  if (PRO_MAX_CODEX_PLAN_TYPES.has(normalized)) return 25;
  if (normalized === PRO_CODEX_PLAN_TYPE) return 10;
  if (PRO_LITE_CODEX_PLAN_TYPES.has(normalized)) return 5;
  if (
    normalized === 'plus' ||
    normalized === 'team' ||
    normalized === BUSINESS_PREMIUM_CODEX_PLAN_TYPE
  ) {
    return 1;
  }
  return undefined;
};

/**
 * A plan the table does not size — Free, an unknown tier, a failed profile
 * request — counts as one Plus, and says so.
 */
const planWeight = (
  planType: string | null | undefined
): Pick<LedgerWindow, 'weight' | 'weightAssumed'> => {
  const units = codexPlusUnits(planType);
  return units !== undefined ? { weight: units } : { weight: 1, weightAssumed: true };
};

/** Plans shown beside a weighted pool, in Plus units: `Plus 100% · Team 100% · …`. */
const CODEX_PLUS_UNIT_SCALE: ReadonlyArray<readonly [string, number]> = [
  ['plus', 1],
  ['team', 1],
  ['prolite', 5],
  ['pro', 10],
  ['promax', 25],
];

/**
 * A weighted pool's scale as shown beside it: `Plus 100% · Team 100% ·
 * Pro 100 500% · Pro 200 1000% · Pro 500 2500%`. Plan names stay untranslated
 * where the locale keeps them, so the scale reads the same everywhere.
 */
export const formatCodexPlusUnitsScale = (t: TFunction): string =>
  CODEX_PLUS_UNIT_SCALE.map(
    ([planType, units]) => `${t(`codex_quota.plan_${planType}`)} ${units * 100}%`
  ).join(' · ');

export function buildCodexLedger(quota: CodexQuotaState, t: TFunction): LedgerSnapshot {
  const weight = planWeight(quota.planType);
  return {
    plan: resolveCodexPlanLabel(t, quota.planType),
    windows: orderLedgerWindows(quota.windows ?? [], CODEX_HEADLINE_ORDER).map((window) => {
      const accountWide = CODEX_WEIGHTED_WINDOW_IDS.has(window.id);
      return {
        id: window.id,
        label: window.labelKey
          ? t(window.labelKey, window.labelParams as Record<string, string | number>)
          : window.label,
        remaining: remainingFromUsed(window.usedPercent),
        resetAtMs: usableMs(window.resetAtMs),
        resetLabel: window.resetLabel,
        periodHours: window.periodHours ?? null,
        ...(accountWide ? { scope: 'account' as const, ...weight } : {}),
      };
    }),
  };
}
