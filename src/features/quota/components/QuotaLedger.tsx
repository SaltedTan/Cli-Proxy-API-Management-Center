/**
 * Ledger view: credentials as rows, grouped by provider, quota windows as
 * columns.
 *
 * Built for comparison — the same window sits in the same column on every row
 * of a group, so scanning down a column answers "which account still has
 * weekly headroom" without reading cards. Provider-specific detail (reset
 * credits, billing, reset actions) lives behind the row's disclosure, which
 * renders the same content as a card.
 *
 * A row reads left to right in three steps:
 * 1. who — name, plan badge, health chip, and any reason the proxy will not
 *    select the credential (disabled, unavailable, paused);
 * 2. how much, at what pace — one cell per window, every cell the same shape:
 *    the share left, the countdown to its reset, a meter with the even-spend
 *    tick, and the pace in words (`▲ 28% over pace · empty in 1 hour`);
 * 3. what it can serve — for a group whose credentials carry a model-scoped
 *    limit (Claude's Fable weekly), one line of lanes: per model, plus one for
 *    every other model, whether the credential can take a request now and what
 *    decides it (laneModel.ts).
 *
 * Column titles appear once above the rows; each cell keeps its own title for
 * assistive tech and for narrow containers, where the head row is hidden.
 *
 * Loading stays click-to-fetch, exactly as on the cards.
 */

import { useId, useMemo, useState, type CSSProperties } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ProviderArtwork } from '@/components/common/ProviderArtwork';
import { IconChevronDown, IconRefreshCw } from '@/components/ui/icons';
import type { ResolvedTheme } from '@/types';
import {
  buildResetDisplay,
  formatInstantWeekday,
  formatRelativeInstant,
  resolveQuotaErrorMessage,
} from '@/utils/quota';
import {
  getQuotaAccountLabel,
  getQuotaCacheKey,
  getQuotaDisplayName,
} from '@/utils/quota/identity';
import { HOUR_MS } from '@/utils/time/durations';
import {
  getAuthFileIcon,
  getThemeSurfaceIconBackground,
  getTypeLabel,
  isThemeSurfaceIconProvider,
} from '@/features/authFiles/constants';
import { planValueClassForTier, resolveQuotaCardTier } from '../cardTier';
import { LEDGER_MAX_COLUMNS, LEDGER_MAX_LANE_COLUMNS } from '../constants';
import type { QuotaHealth } from '../health';
import {
  approximateInstant,
  buildLaneColumns,
  buildQuotaLanes,
  credentialBlockFromAuthFile,
  hasModelLanes,
  ledgerPausesFromCooldowns,
  type LaneColumn,
  type QuotaLane,
} from '../laneModel';
import {
  buildLedgerRowColumns,
  displayPercent,
  type LedgerColumn,
  type LedgerSnapshot,
  type LedgerWindow,
} from '../ledgerModel';
import { isQuotaRefreshDisabled, type QuotaFileEntry } from '../logic';
import { maskEmailsInText } from '../maskEmail';
import { computeWindowPace, isRunningShort } from '../paceModel';
import { QUOTA_ADAPTERS, type QuotaCardState } from '../providers';
import type { QuotaProviderType } from '../providers/types';
import { bindPaceClasses, bindQuotaClasses } from '../types';
import { QuotaCardContent } from './QuotaCard';
import { QuotaHealthChip } from './QuotaHealthChip';
import { QuotaMeter } from './QuotaMeter';
import { PaceMark, PaceVerdict } from './QuotaPace';
import bodyStyles from './QuotaBody.module.scss';
import styles from './QuotaLedger.module.scss';
import paceModule from './QuotaPace.module.scss';

const quotaClasses = bindQuotaClasses(bodyStyles, 'QuotaBody.module.scss');
const paceStyles = bindPaceClasses(paceModule, 'QuotaPace.module.scss');

export interface QuotaLedgerProps {
  entries: QuotaFileEntry[];
  quotaFor: (entry: QuotaFileEntry) => QuotaCardState | undefined;
  /** Ledger snapshot for loaded credentials; null otherwise. */
  snapshotFor: (entry: QuotaFileEntry) => LedgerSnapshot | null;
  /** The status the KPI strip counted this credential under. */
  healthFor: (entry: QuotaFileEntry) => QuotaHealth;
  resolvedTheme: ResolvedTheme;
  now: number;
  canUseActions: boolean;
  resettingName: string | null;
  maskEmails: boolean;
  onRefresh: (entry: QuotaFileEntry) => void;
  onReset: (entry: QuotaFileEntry) => void;
}

interface LedgerGroup {
  provider: QuotaProviderType;
  entries: QuotaFileEntry[];
}

/** Group in order of first appearance, so a "soonest recovery" sort still leads. */
const groupByProvider = (entries: QuotaFileEntry[]): LedgerGroup[] => {
  const groups = new Map<QuotaProviderType, QuotaFileEntry[]>();
  for (const entry of entries) {
    const list = groups.get(entry.type);
    if (list) list.push(entry);
    else groups.set(entry.type, [entry]);
  }
  return [...groups].map(([provider, list]) => ({ provider, entries: list }));
};

export function QuotaLedger(props: QuotaLedgerProps) {
  const groups = useMemo(() => groupByProvider(props.entries), [props.entries]);
  return (
    <div className={styles.ledger}>
      {groups.map((group) => (
        <LedgerGroupSection key={group.provider} group={group} {...props} />
      ))}
    </div>
  );
}

function LedgerGroupSection({
  group,
  snapshotFor,
  resolvedTheme,
  ...rowProps
}: QuotaLedgerProps & { group: LedgerGroup }) {
  const { t } = useTranslation();
  const headingId = useId();
  const snapshots = useMemo(() => group.entries.map(snapshotFor), [group.entries, snapshotFor]);
  const laneColumns = useMemo(
    () => (snapshots.some(hasModelLanes) ? buildLaneColumns(snapshots) : null),
    [snapshots]
  );
  const { columns, hidden } = useMemo(
    () =>
      buildLedgerRowColumns(snapshots, laneColumns ? LEDGER_MAX_LANE_COLUMNS : LEDGER_MAX_COLUMNS),
    [snapshots, laneColumns]
  );
  const style = { '--ledger-cols': Math.max(columns.length, 1) } as CSSProperties;
  const typeLabel = getTypeLabel(t, group.provider);
  const iconSrc = getAuthFileIcon(group.provider, resolvedTheme);

  return (
    <section className={styles.group} aria-labelledby={headingId} style={style}>
      <h2 id={headingId} className={styles.groupTitle}>
        <span
          className={styles.groupIcon}
          style={
            isThemeSurfaceIconProvider(group.provider)
              ? { background: getThemeSurfaceIconBackground(resolvedTheme) }
              : undefined
          }
          aria-hidden="true"
        >
          <ProviderArtwork
            provider={group.provider}
            src={iconSrc}
            className={styles.groupIconImage}
          >
            <span className={styles.groupIconFallback}>{typeLabel.slice(0, 1).toUpperCase()}</span>
          </ProviderArtwork>
        </span>
        {typeLabel}
        <span className={styles.groupCount}>{group.entries.length}</span>
      </h2>
      <ul className={styles.rows}>
        {columns.length > 0 && <ColumnHeadRow columns={columns} />}
        {group.entries.map((entry, index) => (
          <LedgerRow
            key={getQuotaCacheKey(entry.file)}
            entry={entry}
            columns={columns}
            laneColumns={laneColumns}
            snapshot={snapshots[index]}
            hiddenWindows={hidden[index]}
            {...rowProps}
          />
        ))}
      </ul>
    </section>
  );
}

type LedgerRowProps = Omit<QuotaLedgerProps, 'entries' | 'snapshotFor' | 'resolvedTheme'> & {
  entry: QuotaFileEntry;
  columns: LedgerColumn[];
  /** Set when the group's credentials carry model-scoped limits, so rows state their lanes. */
  laneColumns: LaneColumn[] | null;
  snapshot: LedgerSnapshot | null;
  /** Windows of this credential that did not get a column. */
  hiddenWindows: number;
};

const laneTitle = (t: TFunction, model: string | null) =>
  model ?? t('quota_management.lane_other_models');

/**
 * Column titles for a group, once above the rows. Hidden from assistive tech:
 * each cell carries its own title (visually hidden on wide layouts). The
 * trailing copy of the row actions keeps the columns aligned with the rows,
 * which are separate grids.
 */
function ColumnHeadRow({ columns }: { columns: LedgerColumn[] }) {
  return (
    <li className={`${styles.row} ${styles.columnHead}`} aria-hidden="true">
      <span />
      <div className={styles.cells}>
        {columns.map((column) => (
          <span key={column.id} className={styles.columnHeadLabel} title={column.label}>
            {column.label}
          </span>
        ))}
      </div>
      <span className={`${styles.actions} ${styles.columnHeadSpacer}`}>
        <span className={styles.iconAction} />
        <span className={styles.iconAction} />
      </span>
    </li>
  );
}

function LedgerRow({
  entry,
  columns,
  laneColumns,
  snapshot,
  hiddenWindows,
  quotaFor,
  healthFor,
  now,
  canUseActions,
  resettingName,
  maskEmails,
  onRefresh,
  onReset,
}: LedgerRowProps) {
  const { t, i18n } = useTranslation();
  const detailId = useId();
  const [expanded, setExpanded] = useState(false);
  const adapter = QUOTA_ADAPTERS[entry.type];
  const file = entry.file;
  const quota = quotaFor(entry);
  const health = healthFor(entry);
  const status = quota?.status ?? 'idle';
  const loading = status === 'loading';
  const canRefresh = canUseActions && !file.disabled;
  const resetting = resettingName === getQuotaCacheKey(file);
  const rawName = getQuotaDisplayName(file);
  const displayName = maskEmails ? maskEmailsInText(rawName, file.email) : rawName;
  // An organization label replaces the filename, which stays reachable in the tooltip.
  const namedByAccount = getQuotaAccountLabel(file) !== null;
  const fileNameHint = maskEmails ? maskEmailsInText(file.name, file.email) : file.name;
  const lanes = useMemo(
    () => (laneColumns && snapshot ? buildQuotaLanes(snapshot, now) : null),
    [laneColumns, snapshot, now]
  );
  const canExpand = status === 'success' || status === 'error';
  const isExpanded = expanded && canExpand;
  const pauses = ledgerPausesFromCooldowns(file.cooldownSnapshot);
  const credentialPause = (pauses ?? [])
    .filter((pause) => pause.scope === 'credential' && pause.untilMs > now)
    .reduce<number | null>((latest, pause) => Math.max(latest ?? 0, pause.untilMs), null);
  const block = credentialBlockFromAuthFile(file, pauses);
  const blockText = !block
    ? null
    : block.reason === 'disabled'
      ? t('quota_management.ledger_disabled')
      : block.message
        ? t('quota_management.ledger_unavailable_message', { message: block.message })
        : t('quota_management.ledger_unavailable');
  const planClass = planValueClassForTier(resolveQuotaCardTier(entry.type, quota), quotaClasses);
  const detailLabel = t(
    isExpanded ? 'quota_management.ledger_hide_details' : 'quota_management.ledger_show_details'
  );
  const hasWindows = Boolean(snapshot && snapshot.windows.length > 0);

  return (
    <li
      className={lanes ? `${styles.row} ${styles.laneRow}` : styles.row}
      data-health={health.status}
      data-blocked={block ? '' : undefined}
    >
      <div className={styles.identity}>
        <span
          className={namedByAccount ? `${styles.name} ${styles.accountName}` : styles.name}
          title={namedByAccount ? `${displayName}\n${fileNameHint}` : displayName}
        >
          {displayName}
        </span>
        <div className={styles.identityMeta}>
          {snapshot?.plan && (
            <span className={`${planClass} ${styles.plan}`} data-quota-plan="">
              {snapshot.plan}
            </span>
          )}
          <QuotaHealthChip status={health.status} />
        </div>
        {blockText && (
          <span className={`${styles.gate} ${styles.gateBlocked}`} title={blockText}>
            {blockText}
          </span>
        )}
        {credentialPause !== null && (
          <span className={`${styles.gate} ${styles.gatePaused}`}>
            {t('quota_management.ledger_paused_until', {
              at: formatInstantWeekday(credentialPause, i18n.resolvedLanguage),
            })}
          </span>
        )}
      </div>

      {status === 'idle' ? (
        <button
          type="button"
          className={`${styles.span} ${styles.idle}`}
          onClick={() => onRefresh(entry)}
          disabled={!canRefresh}
        >
          <IconRefreshCw size={14} aria-hidden="true" />
          {t(`${adapter.i18nPrefix}.idle`)}
        </button>
      ) : loading ? (
        <div className={`${styles.span} ${styles.loading}`} aria-busy="true">
          <span className={styles.srOnly}>{t(`${adapter.i18nPrefix}.loading`)}</span>
          {Array.from({ length: Math.max(columns.length, 1) }, (_, index) => (
            <span key={index} className={styles.skeletonCell} aria-hidden="true">
              <span className={styles.skeletonLabel} />
              <span className={styles.skeletonTrack} />
            </span>
          ))}
        </div>
      ) : status === 'error' ? (
        <div className={`${styles.span} ${styles.error}`} role="alert">
          {t(`${adapter.i18nPrefix}.load_failed`, {
            message: resolveQuotaErrorMessage(
              t,
              quota?.errorStatus,
              quota?.error || t('common.unknown_error')
            ),
          })}
        </div>
      ) : snapshot && hasWindows ? (
        <div
          className={styles.cells}
          role="group"
          aria-label={t('quota_management.ledger_limits_label')}
        >
          {columns.map((column, index) => (
            <WindowCell
              key={column.id}
              window={snapshot.windows.find((window) => window.id === column.id) ?? null}
              index={index}
              now={now}
            />
          ))}
        </div>
      ) : (
        <div className={`${styles.span} ${styles.message}`}>
          {t('quota_management.ledger_no_windows')}
        </div>
      )}

      <div className={styles.actions}>
        {hiddenWindows > 0 && hasWindows && (
          <span className={styles.more}>
            {t('quota_management.ledger_more_windows', { count: hiddenWindows })}
          </span>
        )}
        {canExpand && (
          <button
            type="button"
            className={styles.iconAction}
            aria-expanded={isExpanded}
            aria-controls={detailId}
            aria-label={`${detailLabel}: ${displayName}`}
            title={detailLabel}
            onClick={() => setExpanded((value) => !value)}
          >
            <IconChevronDown
              size={15}
              className={isExpanded ? styles.chevronOpen : styles.chevron}
              aria-hidden="true"
            />
          </button>
        )}
        <button
          type="button"
          className={styles.iconAction}
          onClick={() => onRefresh(entry)}
          disabled={isQuotaRefreshDisabled(canRefresh, loading, resetting)}
          aria-label={`${t('auth_files.quota_refresh_single')}: ${displayName}`}
          title={t('auth_files.quota_refresh_hint')}
        >
          <IconRefreshCw
            size={14}
            className={loading ? styles.spinning : undefined}
            aria-hidden="true"
          />
        </button>
      </div>

      {lanes && laneColumns && status === 'success' && hasWindows && (
        <LaneStrip lanes={lanes} columns={laneColumns} now={now} />
      )}

      {canExpand && (
        <div id={detailId} className={styles.detail} hidden={!isExpanded}>
          {isExpanded && (
            <QuotaCardContent
              entry={entry}
              quota={quota}
              snapshot={snapshot}
              canRefresh={canRefresh}
              resetting={resetting}
              displayName={displayName}
              onRefresh={() => onRefresh(entry)}
              onReset={() => onReset(entry)}
              showRefresh={false}
            />
          )}
        </div>
      )}
    </li>
  );
}

/**
 * One window, the same shape in every column: share left and countdown on the
 * first line, the meter with its even-spend tick, then the pace in words.
 */
function WindowCell({
  window,
  index,
  now,
}: {
  window: LedgerWindow | null;
  index: number;
  now: number;
}) {
  const { t, i18n } = useTranslation();
  // A column this credential does not report: keep the slot so columns align.
  if (!window) return <div className={`${styles.cell} ${styles.cellEmpty}`} aria-hidden="true" />;

  const locale = i18n.resolvedLanguage;
  const reset = buildResetDisplay(window.resetLabel, window.resetAtMs, now, locale);
  const pending = window.resetAtMs !== null && window.resetAtMs > now;
  const urgent = pending && (window.resetAtMs as number) - now < HOUR_MS;
  const pace = computeWindowPace(window, now);
  const knownPace = pace.status === 'unknown' ? null : pace;
  const usedUp = window.remaining !== null && window.remaining <= 0;
  // Weekday and time when the instant is known; the provider's own label otherwise.
  const absolute = pending
    ? formatInstantWeekday(window.resetAtMs as number, locale)
    : (reset?.absolute ?? null);
  // A window heading for an early stop spends the line on when it runs dry; its
  // reset instant stays on the countdown's tooltip.
  const showAbsolute = Boolean(absolute && reset?.relative) && !(!usedUp && isRunningShort(pace));

  return (
    <div className={usedUp ? `${styles.cell} ${styles.cellUsedUp}` : styles.cell}>
      <span className={styles.cellLabel} title={window.label}>
        {window.label}
      </span>
      <div className={styles.cellHead}>
        <span className={styles.cellFigure}>
          {window.remaining === null ? (
            '--'
          ) : (
            <>
              {displayPercent(window.remaining)}
              <span className={styles.cellUnit}>%</span>
              <span className={styles.cellLeft}>{t('quota_management.ledger_left')}</span>
            </>
          )}
        </span>
        {reset === null ? (
          <span className={styles.resetNone}>{t('quota_management.no_reset_pending')}</span>
        ) : (
          <span
            className={urgent ? styles.resetUrgent : styles.resetRelative}
            title={absolute ?? reset.absolute}
          >
            {reset.relative ?? reset.absolute}
          </span>
        )}
      </div>
      <div className={`${paceStyles.meter} ${styles.cellMeter}`}>
        <QuotaMeter percent={window.remaining} classes={quotaClasses} index={index} />
        {knownPace && <PaceMark pace={knownPace} classes={paceStyles} />}
      </div>
      <div className={styles.cellFoot}>
        {knownPace && window.remaining !== null ? (
          <PaceVerdict
            pace={knownPace}
            remaining={window.remaining}
            now={now}
            classes={paceStyles}
            className={styles.cellPace}
          />
        ) : (
          <span className={styles.cellPaceNone} />
        )}
        {showAbsolute && <span className={styles.resetAbsolute}>{absolute}</span>}
      </div>
    </div>
  );
}

const LANE_STATUS_CLASS = {
  open: styles.statusOpen,
  tight: styles.statusTight,
  partial: styles.statusPartial,
  closed: styles.statusClosed,
  unavailable: styles.statusClosed,
  unknown: styles.statusUnknown,
} as const;

/** One lane as the strip states it: its title, its status, and the clauses that explain it. */
interface LaneReading {
  id: string;
  title: string;
  /** Null when the credential carries no such limit. */
  status: QuotaLane['status'] | null;
  parts: string[];
}

/**
 * What decides a lane, most pressing first; each part is one short clause.
 * Module-level and pure so the strip can compare lanes before drawing them.
 */
function readLane(
  lane: QuotaLane | null,
  column: LaneColumn,
  now: number,
  t: TFunction,
  locale: string | undefined
): LaneReading {
  const title = laneTitle(t, column.model);
  if (!lane) {
    return {
      id: column.id,
      title,
      status: null,
      parts: [
        column.model
          ? t('quota_management.lane_no_limit', { model: column.model })
          : t('quota_management.ledger_no_windows'),
      ],
    };
  }

  const { gate, own } = lane;
  const at = (ms: number) => formatInstantWeekday(ms, locale);
  const parts: string[] = [];
  if (lane.runoutAtMs !== null) {
    parts.push(
      t('quota_management.lane_runs_out', { at: at(approximateInstant(lane.runoutAtMs)) })
    );
    if (gate.id !== own.id) {
      parts.push(`${gate.label} ${t('quota_management.lane_runs_out_before', { name: title })}`);
    } else if (gate.resetAtMs !== null) {
      parts.push(t('quota_management.lane_then_refills', { at: at(gate.resetAtMs) }));
    }
  } else if (lane.status === 'closed') {
    if (lane.reopenAtMs !== null) {
      parts.push(
        t('quota_management.lane_back', {
          relative: formatRelativeInstant(lane.reopenAtMs, now, locale),
        }),
        at(lane.reopenAtMs)
      );
    }
    if (gate.remaining !== null && gate.remaining <= 0) {
      parts.push(`${gate.label} ${t('quota_management.lane_used_up')}`);
    }
  } else if (lane.status !== 'unavailable' && own.resetAtMs !== null && own.resetAtMs > now) {
    // "Lasts" is a projection, so it waits until the cycle is far enough along to make one,
    // and an unknown lane makes none.
    const ownPace = computeWindowPace(own, now);
    if (
      (lane.status === 'open' || lane.status === 'partial') &&
      ownPace.status !== 'unknown' &&
      !ownPace.early
    ) {
      parts.push(t('quota_management.lane_lasts'), at(own.resetAtMs));
    } else {
      parts.push(t('quota_management.lane_refills', { at: at(own.resetAtMs) }));
    }
  }
  for (const pause of lane.modelPauses) {
    parts.push(
      t('quota_management.lane_model_paused', {
        model: pause.modelKey,
        relative: formatRelativeInstant(pause.untilMs, now, locale),
      })
    );
  }
  return { id: column.id, title, status: lane.status, parts };
}

/**
 * Neighbouring lanes that say exactly the same thing share one entry: a
 * credential out of its 5-hour limit pauses every lane for the same reason
 * until the same instant, and saying so once per model is noise.
 */
function groupLaneReadings(readings: LaneReading[]): LaneReading[][] {
  const groups: LaneReading[][] = [];
  for (const reading of readings) {
    const last = groups[groups.length - 1];
    const same =
      last !== undefined &&
      last[0].status !== null &&
      last[0].status === reading.status &&
      last[0].parts.join('\u0000') === reading.parts.join('\u0000');
    if (same) last.push(reading);
    else groups.push([reading]);
  }
  return groups;
}

/**
 * What the credential can serve right now, one lane per model plus one for
 * every other model. A lane is words, not a second meter: the windows above
 * already draw every figure, so the lane only says whether requests go through
 * and which window decides it.
 */
function LaneStrip({
  lanes,
  columns,
  now,
}: {
  lanes: QuotaLane[];
  columns: LaneColumn[];
  now: number;
}) {
  const { t, i18n } = useTranslation();
  const labelId = useId();
  const locale = i18n.resolvedLanguage;
  const groups = groupLaneReadings(
    columns.map((column) =>
      readLane(lanes.find((lane) => lane.id === column.id) ?? null, column, now, t, locale)
    )
  );
  // Facts about the credential, not about one lane: said once under the lanes.
  const unavailable = lanes.some((lane) => lane.status === 'unavailable');
  const pausesUnknown = lanes.some((lane) => lane.status === 'unknown' && lane.pausesUnknown);

  return (
    <div className={styles.lanes}>
      <span id={labelId} className={styles.lanesLabel}>
        {t('quota_management.ledger_lanes_label')}
      </span>
      <ul className={styles.laneList} aria-labelledby={labelId}>
        {groups.map((group) => (
          <LaneItem key={group[0].id} group={group} />
        ))}
      </ul>
      {unavailable && (
        <p className={styles.laneNote}>{t('quota_management.lane_unavailable_note')}</p>
      )}
      {pausesUnknown && (
        <p className={styles.laneNote}>{t('quota_management.lane_pauses_unknown')}</p>
      )}
    </div>
  );
}

function LaneItem({ group }: { group: LaneReading[] }) {
  const { t } = useTranslation();
  const { status, parts } = group[0];
  const titles = group.map(({ id, title }) => (
    <span key={id} className={styles.laneTitle}>
      {title}
    </span>
  ));
  if (status === null) {
    return (
      <li className={`${styles.lane} ${styles.laneMissing}`}>
        {titles}
        {parts.map((part) => (
          <span key={part} className={styles.laneAside}>
            {part}
          </span>
        ))}
      </li>
    );
  }

  // An open lane is the normal case: it states its status and keeps the outlook
  // on its tooltip, so the lanes that need attention are the ones with a sentence.
  const quiet = status === 'open';

  return (
    <li
      className={`${styles.lane} ${LANE_STATUS_CLASS[status]}`}
      title={quiet && parts.length > 0 ? parts.join(' · ') : undefined}
    >
      {titles}
      <span className={styles.laneStatus}>
        <span className={styles.statusMark} aria-hidden="true" />
        {t(`quota_management.lane_status_${status}`)}
      </span>
      {!quiet &&
        parts.map((part, index) => (
          <span key={index} className={styles.laneAside}>
            {part}
          </span>
        ))}
    </li>
  );
}
