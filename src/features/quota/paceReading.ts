/**
 * Pace in words: `28% over pace · empty in 1 hour`, `61% under pace`,
 * `On pace`, `Used up`.
 *
 * One reading for every surface that states pace — ledger cells, card rows and
 * timeline lanes — so the wording cannot drift between them. The verdict and
 * the projection come from paceModel.ts; this only chooses the words.
 */

import type { TFunction } from 'i18next';
import { formatRelativeInstant } from '@/utils/quota';
import { displayPercent } from './ledgerModel';
import { isRunningShort, paceGapPoints, type KnownPace } from './paceModel';

export type PaceTone = 'used_up' | 'over' | 'on' | 'under';

export interface PaceReading {
  tone: PaceTone;
  /** `28% over pace` / `61% under pace` / `On pace` / `Used up`. */
  label: string;
  /** `empty in 1 hour`, only when the window is projected to run dry before its reset. */
  runout: string | null;
  /** The arithmetic behind the label, for the tooltip and screen readers. */
  detail: string;
}

/**
 * The figure is the reserve (paceModel.ts): how many points the window leads or
 * trails an even spend. An over-pace window also says when it runs dry at its
 * cycle-average burn; early in a cycle that projection is left out, because a
 * single request can make it say "empty in minutes".
 */
export function buildPaceReading(
  t: TFunction,
  locale: string | undefined,
  pace: KnownPace,
  remaining: number,
  now: number
): PaceReading {
  const usedUp = remaining <= 0;
  // Early in a cycle (`pace.early`) the projection is withheld: see isRunningShort.
  const showRunout = !usedUp && isRunningShort(pace);
  const points = paceGapPoints(pace);
  return {
    tone: usedUp ? 'used_up' : pace.status,
    label: usedUp
      ? t('quota_management.pace_used_up')
      : pace.status === 'on'
        ? t('quota_management.pace_on')
        : t(`quota_management.pace_${pace.status}`, { points }),
    runout: showRunout
      ? t('quota_management.pace_runs_out', {
          when: formatRelativeInstant(pace.exhaustedAtMs as number, now, locale),
        })
      : null,
    detail: t('quota_management.pace_detail', {
      used: displayPercent(100 - remaining),
      elapsed: Math.round(pace.elapsedPercent),
    }),
  };
}
