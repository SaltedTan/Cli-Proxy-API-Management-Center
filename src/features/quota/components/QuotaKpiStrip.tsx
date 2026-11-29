/**
 * Fleet health at a glance, and the status filter in one control.
 *
 * Each tile is a count and a toggle: pressing "Low" narrows the list to the
 * credentials it counted, pressing it again (or "All") clears the filter. The
 * bar under the tiles shows the same five statuses as shares of the list, so
 * the mix reads before any number does.
 *
 * Counts cover the list as scoped by the provider tab and the search box —
 * what a tile says is what pressing it shows.
 */

import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/components/ui/Tooltip';
import {
  QUOTA_HEALTH_STATUSES,
  type QuotaHealthCounts,
  type QuotaHealthFilter,
  type QuotaHealthStatus,
} from '../health';
import styles from './QuotaKpiStrip.module.scss';

/** Tiles in reading order; `over_pace` trails because it overlaps the statuses before it. */
const TILES: readonly QuotaHealthFilter[] = ['all', ...QUOTA_HEALTH_STATUSES, 'over_pace'];

export interface QuotaKpiStripProps {
  counts: QuotaHealthCounts;
  /** Credentials with a successful reading, for the "n/m loaded" note on the first tile. */
  loadedCount: number;
  value: QuotaHealthFilter;
  onChange: (next: QuotaHealthFilter) => void;
}

export function QuotaKpiStrip({ counts, loadedCount, value, onChange }: QuotaKpiStripProps) {
  const { t } = useTranslation();
  const label = t('quota_management.kpi_label');
  const segments = QUOTA_HEALTH_STATUSES.filter((status) => counts[status] > 0);
  const mix = segments
    .map((status) => `${t(`quota_management.health_${status}`)} ${counts[status]}`)
    .join(', ');

  return (
    <section className={styles.strip} aria-label={label}>
      <div className={styles.tiles} role="group" aria-label={t('quota_management.kpi_filter')}>
        {TILES.map((filter) => {
          const pressed = value === filter;
          return (
            <button
              key={filter}
              type="button"
              className={styles.tile}
              data-health={filter}
              data-empty={counts[filter] === 0 ? '' : undefined}
              aria-pressed={pressed}
              // Pressing the active tile clears the filter, so "All" is never the only way back.
              onClick={() => onChange(pressed ? 'all' : filter)}
            >
              <span className={styles.tileLabel}>
                <span className={styles.tileMark} aria-hidden="true" />
                {t(`quota_management.health_${filter}`)}
              </span>
              <span className={styles.tileValue}>{counts[filter]}</span>
              {filter === 'all' && (
                <span className={styles.tileNote}>
                  {t('quota_management.kpi_loaded', { loaded: loadedCount, total: counts.all })}
                </span>
              )}
            </button>
          );
        })}
        <span className={styles.tip}>
          <InfoTip content={t('quota_management.kpi_hint')} label={label} />
        </span>
      </div>

      {counts.all > 0 && (
        <div className={styles.mix} role="img" aria-label={mix}>
          {segments.map((status: QuotaHealthStatus) => (
            <span
              key={status}
              className={styles.mixSegment}
              data-health={status}
              style={{ flexGrow: counts[status] }}
              title={`${t(`quota_management.health_${status}`)} · ${counts[status]}`}
            />
          ))}
        </div>
      )}
    </section>
  );
}
