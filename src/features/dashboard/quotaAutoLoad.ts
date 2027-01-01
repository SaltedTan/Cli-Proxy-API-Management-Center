import type { QuotaFileEntry } from '@/features/quota/logic';
import type { QuotaCardState } from '@/features/quota/providers';
import type { QuotaByType } from '@/features/quota/summaryGroups';
import { QUOTA_PAGE_SIZE } from '@/features/quota/constants';
import { entryKey, idleQuotaEntries } from '@/features/quota/uiState';
import { getQuotaCacheKey } from '@/utils/quota/identity';

/** Report errors across the summary, but only block checks that overlap our batch. */
export function quotaCheckStatus(entries: readonly QuotaFileEntry[], quotaByType: QuotaByType) {
  let failedCount = 0;
  let pending = false;
  entries.forEach(({ type, file }, index) => {
    const status = quotaByType[type][getQuotaCacheKey(file)]?.status;
    if (status === 'error') failedCount++;
    if (index < QUOTA_PAGE_SIZE && status === 'loading') pending = true;
  });
  return { failedCount, pending };
}

/** Entries already auto-loaded in one session; a new session starts over. */
export interface QuotaAutoAttempts {
  sessionGeneration: number;
  keys: Set<string>;
}

/**
 * Claims the entries the dashboard may load without being asked, each at most once per
 * session, so neither a failed request nor a re-render repeats an upstream call. Empty
 * unless `enabled`, which starts with the user's auto-load opt-in.
 */
export function claimAutoLoadTargets(
  attempts: QuotaAutoAttempts,
  {
    enabled,
    sessionGeneration,
    entries,
    getQuota,
  }: {
    enabled: boolean;
    sessionGeneration: number;
    entries: readonly QuotaFileEntry[];
    getQuota: (entry: QuotaFileEntry) => QuotaCardState | undefined;
  }
): QuotaFileEntry[] {
  if (attempts.sessionGeneration !== sessionGeneration) {
    attempts.sessionGeneration = sessionGeneration;
    attempts.keys = new Set();
  }
  if (!enabled) return [];
  const targets = idleQuotaEntries(entries, getQuota, attempts.keys);
  targets.forEach((entry) => attempts.keys.add(entryKey(entry)));
  return targets;
}
