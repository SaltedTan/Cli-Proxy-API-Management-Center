import { useTranslation } from 'react-i18next';
import {
  IconCheckCircle2,
  IconDownload,
  IconEye,
  IconEyeOff,
  IconRefreshCw,
} from '@/components/ui/icons';
import { useCountUp } from '@/hooks/motion';
import styles from './QuotaHeader.module.scss';

export type QuotaHeaderProps = {
  totalCount: number;
  loadedCount: number;
  refreshing: boolean;
  disableControls: boolean;
  onRefreshPage: () => void;
  autoLoad: boolean;
  onToggleAutoLoad: () => void;
  /** 关闭时凭证名里的邮箱打码（截图 / 共享屏幕安全）。 */
  showEmails: boolean;
  onToggleEmails: () => void;
};

/**
 * 额度页头部：标题领衔 + ▍mono 遥测 meta 行 + 墨色药丸「刷新本页额度」。
 * 与凭证库头部同语汇（无 eyebrow —— ▍游标挂在 meta 行开头）。
 * meta 行只报全量规模（凭证数 / 已加载数）；按状态的细分在 KPI 条里。
 *
 * 入场：三处 `data-reveal` 交给页面壳的 useRevealGroup 统一编排
 * （标题 0ms → meta 70ms → 动作 140ms → tabs 210ms）。
 */
export function QuotaHeader(props: QuotaHeaderProps) {
  const {
    totalCount,
    loadedCount,
    refreshing,
    disableControls,
    onRefreshPage,
    autoLoad,
    onToggleAutoLoad,
    showEmails,
    onToggleEmails,
  } = props;
  const { t } = useTranslation();
  const emailLabel = t(
    showEmails ? 'quota_management.hide_emails' : 'quota_management.show_emails'
  );
  const refreshLabel = t('quota_management.refresh_page_quotas');
  const AutoLoadIcon = autoLoad ? IconCheckCircle2 : IconDownload;
  // 批量结果陆续落地时，「已加载」是页面上唯一滚动的数字
  const displayLoadedCount = useCountUp(loadedCount);

  return (
    <header className={styles.header}>
      <div className={styles.copy}>
        <h1 className={styles.title} data-reveal>
          {t('quota_management.title')}
        </h1>
        <p className={styles.meta} data-reveal>
          <span className={styles.metaTotal}>
            {t('quota_management.meta_credentials', { count: totalCount })}
          </span>
          <span className={styles.metaDot} aria-hidden="true">
            ·
          </span>
          <span className={loadedCount > 0 ? styles.metaLoaded : styles.metaMuted}>
            {t('quota_management.meta_loaded', { count: displayLoadedCount })}
          </span>
        </p>
      </div>
      <div className={styles.actions} data-reveal>
        <button
          type="button"
          className={styles.secondaryAction}
          aria-label={emailLabel}
          title={emailLabel}
          aria-pressed={showEmails}
          onClick={onToggleEmails}
        >
          {showEmails ? (
            <IconEyeOff size={14} aria-hidden="true" />
          ) : (
            <IconEye size={14} aria-hidden="true" />
          )}
          <span className={styles.emailLabel}>{emailLabel}</span>
        </button>
        <button
          type="button"
          className={styles.secondaryAction}
          aria-pressed={autoLoad}
          onClick={onToggleAutoLoad}
        >
          <AutoLoadIcon size={14} aria-hidden="true" />
          {t('quota_management.auto_load')}
        </button>
        <button
          type="button"
          className={styles.primaryAction}
          aria-label={refreshLabel}
          aria-keyshortcuts="r"
          title={refreshLabel}
          onClick={onRefreshPage}
          disabled={disableControls || refreshing}
        >
          <IconRefreshCw size={14} className={refreshing ? styles.spinning : undefined} />
          <span className={styles.refreshLabel}>{refreshLabel}</span>
          <span className={styles.shortRefresh}>{t('common.refresh')}</span>
        </button>
      </div>
    </header>
  );
}
