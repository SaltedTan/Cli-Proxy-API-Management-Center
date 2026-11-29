/**
 * A credential's health as one chip: a shape-coded mark and the status word.
 *
 * Shared by ledger rows and card headers, and labelled with the same words as
 * the KPI strip's tiles — pressing "Low" there narrows the list to the rows
 * and cards that wear this chip saying "Low".
 */

import { useTranslation } from 'react-i18next';
import type { QuotaHealthStatus } from '../health';
import styles from './QuotaHealthChip.module.scss';

export interface QuotaHealthChipProps {
  status: QuotaHealthStatus;
  /** Mark only; the word stays for assistive tech and the tooltip. */
  compact?: boolean;
  className?: string;
}

export function QuotaHealthChip({ status, compact = false, className }: QuotaHealthChipProps) {
  const { t } = useTranslation();
  const label = t(`quota_management.health_${status}`);
  return (
    <span
      className={[styles.chip, compact ? styles.compact : '', className].filter(Boolean).join(' ')}
      data-health={status}
      title={label}
    >
      <span className={styles.mark} aria-hidden="true" />
      <span className={styles.label}>{label}</span>
    </span>
  );
}
