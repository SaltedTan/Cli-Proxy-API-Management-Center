import type { TFunction } from 'i18next';
import type { GoogleUltraQuotaState } from '@/types';
import { clampPercent, usableMs } from '../../ledgerModel';
import type { LedgerSnapshot } from '../../ledgerModel';

/** A billing month taken as 30 days: enough to order columns, not to pace against. */
const ESTIMATED_MONTH_HOURS = 24 * 30;

/**
 * Google AI Ultra reports one monthly bucket as the fraction remaining, with
 * the same label key GoogleUltraQuotaBody renders. The payload carries no
 * period start, so the month's length is estimated and the window gets no pace.
 */
export function buildGoogleUltraLedger(quota: GoogleUltraQuotaState, t: TFunction): LedgerSnapshot {
  return {
    plan: null,
    windows: (quota.groups ?? []).flatMap((group) =>
      group.buckets.map((bucket) => ({
        id: `${group.id}:${bucket.id}`,
        label: t(bucket.label),
        // Unrounded: 0.004 is not used up.
        remaining: clampPercent(bucket.remainingFraction * 100),
        resetAtMs: usableMs(bucket.resetAtMs),
        resetLabel: null,
        periodHours: ESTIMATED_MONTH_HOURS,
        periodEstimated: true,
      }))
    ),
  };
}
