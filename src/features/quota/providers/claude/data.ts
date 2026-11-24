/**
 * Claude quota data: plan windows, extra usage, and independent dollar balances.
 * React-free and SCSS-free so fixture tests can consume the data layer directly.
 */

import type { TFunction } from 'i18next';
import type {
  AuthFileItem,
  ClaudeDollarWindow,
  ClaudeExtraUsage,
  ClaudeProfileResponse,
  ClaudeQuotaState,
  ClaudeQuotaWindow,
  ClaudeUsageLimit,
  ClaudeUsageWindow,
  ClaudeUsagePayload,
} from '@/types';
import { apiCallApi, getApiCallErrorMessage } from '@/services/api';
import { normalizeClaudeUsageSnapshot } from '@/services/api/claudeUsage';
import {
  CLAUDE_PROFILE_URL,
  CLAUDE_USAGE_URL,
  CLAUDE_REQUEST_HEADERS,
  CLAUDE_CLOUD_SESSION_CREDITS_ID,
  CLAUDE_USAGE_WINDOW_KEYS,
  claudePeriodHours,
  normalizeNumberValue,
  normalizeStringValue,
  parseClaudeUsagePayload,
  formatQuotaResetTime,
  resolveResetMs,
  createStatusError,
  isClaudeFile,
  isDisabledAuthFile,
} from '@/utils/quota';
import { normalizeAuthIndex } from '@/utils/authIndex';
import type { QuotaProviderData } from '../types';

export type ClaudeQuotaData = {
  windows: ClaudeQuotaWindow[];
  extraUsage?: ClaudeExtraUsage | null;
  planType?: string | null;
  dollarWindows: ClaudeDollarWindow[];
  observedAt: string;
};

export const hasClaudeUsageData = (quota?: ClaudeQuotaState): boolean =>
  Boolean(
    quota?.observedAt || quota?.windows?.length || quota?.extraUsage || quota?.dollarWindows?.length
  );

/**
 * A model's family is the first word of its display name, so a version bump
 * ("Fable" → "Fable 5" → "Fable 5.1") stays the same limit instead of
 * silently dropping out of the ledger.
 */
const modelFamily = (displayName: string) => displayName.split(/\s+/)[0].toLowerCase();

/** Stable window id per family; Fable keeps the id its legacy payload key used. */
const scopedWindowId = (family: string) =>
  `seven-day-${family.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'model'}`;

interface ScopedModelLimit {
  family: string;
  model: string;
  limit: ClaudeUsageLimit;
}

/**
 * Every model-scoped weekly limit in `limits[]`, one per model family, in
 * payload order. Within a family the active entry wins; entries without a
 * usable percent are skipped so a valid sibling can stand in.
 */
const findScopedModelLimits = (payload: ClaudeUsagePayload): ScopedModelLimit[] => {
  if (!Array.isArray(payload.limits)) return [];

  const families = new Map<string, ClaudeUsageLimit[]>();
  for (const limit of payload.limits) {
    const kind = (normalizeStringValue(limit?.kind) ?? '').trim().toLowerCase();
    const model = (normalizeStringValue(limit?.scope?.model?.display_name) ?? '').trim();
    if (kind !== 'weekly_scoped' || !model || normalizeNumberValue(limit?.percent) === null) {
      continue;
    }
    const family = modelFamily(model);
    families.set(family, [...(families.get(family) ?? []), limit]);
  }

  return [...families].map(([family, candidates]) => {
    const limit = candidates.find((candidate) => candidate.is_active === true) ?? candidates[0];
    const model = (normalizeStringValue(limit.scope?.model?.display_name) ?? '').trim();
    return { family, model, limit };
  });
};

const isDollarDenominatedWindow = (window: ClaudeUsageWindow) =>
  normalizeNumberValue(window.limit_dollars) !== null ||
  normalizeNumberValue(window.used_dollars) !== null ||
  normalizeNumberValue(window.remaining_dollars) !== null;

export const buildClaudeQuotaWindows = (
  payload: ClaudeUsagePayload,
  t: TFunction
): ClaudeQuotaWindow[] => {
  const windows: ClaudeQuotaWindow[] = [];
  const scopedLimits = findScopedModelLimits(payload);
  const scopedFamilies = new Set(scopedLimits.map(({ family }) => family));

  for (const { key, id, labelKey, scope, model } of CLAUDE_USAGE_WINDOW_KEYS) {
    const window = payload[key as keyof ClaudeUsagePayload];
    if (!window || typeof window !== 'object' || !('utilization' in window)) continue;
    const typedWindow = window as ClaudeUsageWindow;
    // The legacy Fable key can instead carry dollar-denominated cloud session
    // credits. Those are not a model limit, so a scoped Fable limit does not
    // supersede them, and they state no period. Scoped without a model keeps
    // them out of the account-wide windows that gate lanes.
    if (key === 'iguana_necktie' && isDollarDenominatedWindow(typedWindow)) {
      windows.push({
        id: CLAUDE_CLOUD_SESSION_CREDITS_ID,
        label: t('claude_quota.cloud_session_credits'),
        labelKey: 'claude_quota.cloud_session_credits',
        scope: 'scoped',
        usedPercent: normalizeNumberValue(typedWindow.utilization),
        resetLabel: formatQuotaResetTime(typedWindow.resets_at ?? undefined),
        resetAtMs: resolveResetMs([typedWindow.resets_at]),
        periodHours: null,
      });
      continue;
    }
    if (model && scopedFamilies.has(modelFamily(model))) continue;
    const usedPercent = normalizeNumberValue(typedWindow.utilization);
    const resetLabel = formatQuotaResetTime(typedWindow.resets_at ?? undefined);
    const labelParams = model ? { model } : undefined;
    windows.push({
      id,
      label: t(labelKey, labelParams),
      labelKey,
      ...(labelParams ? { labelParams } : {}),
      scope,
      ...(model ? { model } : {}),
      usedPercent,
      resetLabel,
      // Claude states the period nowhere in the payload, so it comes from the
      // key: `five_hour` is the rolling window, everything else is weekly.
      resetAtMs: resolveResetMs([typedWindow.resets_at]),
      periodHours: claudePeriodHours(key),
    });
  }

  for (const { family, model, limit } of scopedLimits) {
    windows.push({
      id: scopedWindowId(family),
      label: t('claude_quota.seven_day_model', { model }),
      labelKey: 'claude_quota.seven_day_model',
      labelParams: { model },
      scope: 'scoped',
      model,
      usedPercent: normalizeNumberValue(limit.percent),
      resetLabel: formatQuotaResetTime(limit.resets_at ?? undefined),
      // `weekly_scoped` is a 7-day window by definition, so the timeline can
      // place this row alongside the ones derived from the named keys.
      resetAtMs: resolveResetMs([limit.resets_at]),
      periodHours: claudePeriodHours('seven_day'),
    });
  }

  return windows;
};

const normalizeFlagValue = (value: unknown): boolean | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'y', 'on'].includes(trimmed)) return true;
    if (['false', '0', 'no', 'n', 'off'].includes(trimmed)) return false;
  }
  return undefined;
};

const parseClaudeProfilePayload = (payload: unknown): ClaudeProfileResponse | null => {
  if (payload === undefined || payload === null) return null;
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) return null;
    try {
      return JSON.parse(trimmed) as ClaudeProfileResponse;
    } catch {
      return null;
    }
  }
  if (typeof payload === 'object') {
    return payload as ClaudeProfileResponse;
  }
  return null;
};

/**
 * The organization's rate-limit tier is the only field that separates Max 5x
 * from Max 20x (`default_claude_max_5x` / `default_claude_max_20x`); the account
 * flags only say "Max". Pro reports `default_claude_ai`, which Team/Free share,
 * so it is not used to identify Pro.
 */
const resolveClaudeMaxTier = (profile: ClaudeProfileResponse): string | null => {
  const organization = profile.organization as
    | (NonNullable<ClaudeProfileResponse['organization']> & { rateLimitTier?: string })
    | undefined;
  const tier = normalizeStringValue(
    organization?.rate_limit_tier ?? organization?.rateLimitTier
  )?.toLowerCase();
  if (!tier) return null;
  if (tier.endsWith('claude_max_20x')) return 'plan_max20';
  if (tier.endsWith('claude_max_5x')) return 'plan_max5';
  const tokens = tier.split(/[^a-z0-9]+/);
  if (tokens.includes('20x')) return 'plan_max20';
  if (tokens.includes('5x')) return 'plan_max5';
  return null;
};

export const resolveClaudePlanType = (profile: ClaudeProfileResponse | null): string | null => {
  if (!profile) return null;

  const organizationType = normalizeStringValue(
    profile.organization?.organization_type
  )?.toLowerCase();
  const subscriptionStatus = normalizeStringValue(
    profile.organization?.subscription_status
  )?.toLowerCase();

  if (organizationType === 'claude_team' && subscriptionStatus === 'active') {
    return 'plan_team';
  }

  // Account flags include personal subscriptions even for a Team-scoped token.
  // A Team-scoped token carries the Team organization's tier, so a personal
  // Max seen through it stays the undifferentiated 'plan_max'.
  const maxTier = resolveClaudeMaxTier(profile);
  if (maxTier) return maxTier;

  const hasClaudeMax = normalizeFlagValue(profile.account?.has_claude_max);
  if (hasClaudeMax) return 'plan_max';

  const hasClaudePro = normalizeFlagValue(profile.account?.has_claude_pro);
  if (hasClaudePro) return 'plan_pro';

  if (hasClaudeMax === false && hasClaudePro === false) return 'plan_free';

  return null;
};

const fetchClaudeQuota = async (file: AuthFileItem, t: TFunction): Promise<ClaudeQuotaData> => {
  const rawAuthIndex = file['auth_index'] ?? file.authIndex;
  const authIndex = normalizeAuthIndex(rawAuthIndex);
  if (!authIndex) {
    throw new Error(t('claude_quota.missing_auth_index'));
  }

  const [usageResult, profileResult] = await Promise.allSettled([
    apiCallApi.request({
      authIndex,
      method: 'GET',
      url: CLAUDE_USAGE_URL,
      header: { ...CLAUDE_REQUEST_HEADERS, Accept: 'application/json' },
    }),
    apiCallApi.request({
      authIndex,
      method: 'GET',
      url: CLAUDE_PROFILE_URL,
      header: { ...CLAUDE_REQUEST_HEADERS },
    }),
  ]);

  if (usageResult.status === 'rejected') {
    throw usageResult.reason;
  }

  const result = usageResult.value;

  if (result.statusCode < 200 || result.statusCode >= 300) {
    throw createStatusError(getApiCallErrorMessage(result), result.statusCode);
  }

  const payload = parseClaudeUsagePayload(result.body ?? result.bodyText);
  if (!payload) {
    throw new Error(t('claude_quota.empty_windows'));
  }

  const snapshot = normalizeClaudeUsageSnapshot(payload);
  if (!snapshot) {
    throw new Error(t('claude_quota.empty_windows'));
  }
  const dollarWindows = snapshot.dollarWindows;
  // Full dollar balances get their own amount/reset rows, not a second plan meter.
  const windows = buildClaudeQuotaWindows(payload, t).filter(
    (window) =>
      window.id !== 'cloud-session-credits' ||
      !dollarWindows.some((balance) => balance.key === 'iguana_necktie')
  );
  const planType =
    profileResult.status === 'fulfilled' &&
    profileResult.value.statusCode >= 200 &&
    profileResult.value.statusCode < 300
      ? resolveClaudePlanType(
          parseClaudeProfilePayload(profileResult.value.body ?? profileResult.value.bodyText)
        )
      : null;

  return {
    windows,
    extraUsage: snapshot.extraUsage,
    dollarWindows,
    observedAt: new Date().toISOString(),
    planType,
  };
};

export const CLAUDE_CONFIG: QuotaProviderData<ClaudeQuotaState, ClaudeQuotaData> = {
  type: 'claude',
  i18nPrefix: 'claude_quota',
  filterFn: (file) => isClaudeFile(file) && !isDisabledAuthFile(file),
  fetchQuota: fetchClaudeQuota,
  storeSelector: (state) => state.claudeQuota,
  storeSetter: 'setClaudeQuota',
  buildLoadingState: () => ({ status: 'loading', windows: [] }),
  buildSuccessState: (data) => ({
    status: 'success',
    windows: data.windows,
    extraUsage: data.extraUsage,
    planType: data.planType,
    dollarWindows: data.dollarWindows,
    observedAt: data.observedAt,
    stale: false,
  }),
  buildErrorState: (message, status) => ({
    status: 'error',
    windows: [],
    error: message,
    errorStatus: status,
  }),
};
