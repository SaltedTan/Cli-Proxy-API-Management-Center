import { useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { IconRefreshCw } from '@/components/ui/icons';
import { QuotaSummaryStrip } from '@/features/quota/components/QuotaSummaryStrip';
import { QUOTA_PAGE_SIZE } from '@/features/quota/constants';
import { useQuotaBatchLoader } from '@/features/quota/hooks/useQuotaBatchLoader';
import { useQuotaByType } from '@/features/quota/hooks/useQuotaByType';
import { classifyQuotaFiles } from '@/features/quota/logic';
import { buildQuotaSummaryGroups, countLoadedQuotas } from '@/features/quota/summaryGroups';
import { readQuotaAutoLoad } from '@/features/quota/uiState';
import { useNow } from '@/hooks/useNow';
import { useQuotaStore, useThemeStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { claimAutoLoadTargets, quotaCheckStatus, type QuotaAutoAttempts } from '../quotaAutoLoad';
import dash from '../dashboard.module.scss';
import styles from './DashboardQuotaSection.module.scss';

export interface DashboardQuotaSectionProps {
  /** Null until the listing loads. */
  authFiles: AuthFileItem[] | null;
  filesGeneration: number | null;
  connected: boolean;
}

/**
 * Remaining quota, pace and next reset per provider, from the same cache as the quota
 * page. Reading quota contacts upstream providers, so nothing loads until the user asks
 * or has opted in to auto-load; one batch covers the quota page's first page.
 */
export function DashboardQuotaSection({
  authFiles,
  filesGeneration,
  connected,
}: DashboardQuotaSectionProps) {
  const { t } = useTranslation();
  const isCurrentLayer = usePageTransitionLayer()?.isCurrentLayer ?? true;
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const sessionGeneration = useQuotaStore((state) => state.cacheGeneration);
  const quotaByType = useQuotaByType();
  const now = useNow();
  const { batchLoading, loadQuota } = useQuotaBatchLoader();
  const autoAttempts = useRef<QuotaAutoAttempts>({ sessionGeneration, keys: new Set() });

  // An old polled listing can still be visible before the parent resets its snapshot.
  const entries = useMemo(
    () => (filesGeneration === sessionGeneration ? classifyQuotaFiles(authFiles ?? []) : []),
    [authFiles, filesGeneration, sessionGeneration]
  );
  const firstPageEntries = useMemo(() => entries.slice(0, QUOTA_PAGE_SIZE), [entries]);
  const summaryGroups = useMemo(
    () => buildQuotaSummaryGroups({ entries, quotaByType, now, t }),
    [entries, quotaByType, now, t]
  );
  const loadedCount = useMemo(
    () => countLoadedQuotas(entries, quotaByType),
    [entries, quotaByType]
  );
  const { failedCount, pending } = useMemo(
    () => quotaCheckStatus(entries, quotaByType),
    [entries, quotaByType]
  );
  const checking = batchLoading || pending;

  useEffect(() => {
    const targets = claimAutoLoadTargets(autoAttempts.current, {
      // Read here, not at mount: the quota page can change it while this page stays mounted.
      enabled:
        readQuotaAutoLoad() &&
        isCurrentLayer &&
        connected &&
        !batchLoading &&
        sessionGeneration === useQuotaStore.getState().cacheGeneration,
      sessionGeneration,
      entries: firstPageEntries,
      getQuota: (entry) => quotaByType[entry.type][getQuotaCacheKey(entry.file)],
    });
    if (targets.length > 0) void loadQuota(targets);
  }, [
    batchLoading,
    connected,
    firstPageEntries,
    isCurrentLayer,
    loadQuota,
    quotaByType,
    sessionGeneration,
  ]);

  if (!connected || entries.length === 0) return null;

  return (
    <section className={dash.section}>
      <header className={styles.head}>
        <div className={styles.status}>
          <h2 className={`${dash.eyebrow} ${styles.title}`}>{t('nav.quota_management')}</h2>
          <span className={styles.loaded} role="status">
            {t('quota_management.kpi_loaded', { loaded: loadedCount, total: entries.length })}
            {failedCount > 0 && (
              <span className={styles.failed}>
                {' '}
                · {t('quota_management.health_error')} ({failedCount})
              </span>
            )}
          </span>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.refresh}
            onClick={() => {
              if (sessionGeneration === useQuotaStore.getState().cacheGeneration) {
                void loadQuota(firstPageEntries);
              }
            }}
            disabled={checking || !isCurrentLayer}
            aria-busy={checking}
          >
            <IconRefreshCw
              size={13}
              className={checking ? styles.spinning : undefined}
              aria-hidden="true"
            />
            {entries.length > QUOTA_PAGE_SIZE
              ? t('dashboard.capacity_refresh_first', { limit: QUOTA_PAGE_SIZE })
              : t('dashboard.capacity_refresh')}
          </button>
          <Link to="/quota" className={styles.openLink}>
            {t('dashboard.capacity_open_link')}{' '}
            <span className={styles.arrow} aria-hidden="true">
              →
            </span>
          </Link>
        </div>
      </header>
      <QuotaSummaryStrip groups={summaryGroups} resolvedTheme={resolvedTheme} now={now} />
    </section>
  );
}
