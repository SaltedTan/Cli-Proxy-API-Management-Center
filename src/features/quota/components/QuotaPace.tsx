/**
 * Pace on screen: the even-spend tick on a quota meter and the reading under
 * it (`▲ 28% over pace · empty in 1 hour`). Shared by the ledger cells, the
 * card bodies and — as words only — the timeline lanes.
 *
 * Card bodies draw provider-shaped rows rather than ledger windows, so the host
 * (QuotaCardContent) provides the credential's ledger snapshot and each row
 * looks its window up by ledger id. The host also provides the class names:
 * bodies import no stylesheet, and outside a provider — the auth-file cards —
 * rows simply stay unpaced.
 */

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNow } from '@/hooks/useNow';
import type { LedgerSnapshot, LedgerWindow } from '../ledgerModel';
import { computeWindowPace, type KnownPace } from '../paceModel';
import { buildPaceReading } from '../paceReading';
import type { PaceClassMap } from '../types';

interface PaceRowContext {
  windows: ReadonlyMap<string, LedgerWindow>;
  classes: PaceClassMap;
}

const QuotaPaceContext = createContext<PaceRowContext | null>(null);

export function QuotaPaceProvider({
  snapshot,
  classes,
  children,
}: {
  snapshot: LedgerSnapshot | null;
  classes: PaceClassMap;
  children: ReactNode;
}) {
  const value = useMemo(
    () =>
      snapshot
        ? { windows: new Map(snapshot.windows.map((window) => [window.id, window])), classes }
        : null,
    [snapshot, classes]
  );
  return <QuotaPaceContext.Provider value={value}>{children}</QuotaPaceContext.Provider>;
}

/** Known pace for a body row, or null outside a provider or without a trusted cycle. */
function useRowPace(paceId: string) {
  const context = useContext(QuotaPaceContext);
  const window = context?.windows.get(paceId) ?? null;
  const now = useNow(window !== null);
  if (!context || !window || window.remaining === null) return null;
  const pace = computeWindowPace(window, now);
  if (pace.status === 'unknown') return null;
  return { pace, remaining: window.remaining, now, classes: context.classes };
}

/**
 * The even-spend tick, drawn over a meter: fill past the tick has more quota than
 * time left, fill short of it is being spent too fast. Decorative: the reading
 * line carries the same fact in words.
 */
export function PaceMark({ pace, classes }: { pace: KnownPace; classes: PaceClassMap }) {
  return (
    <span
      className={classes.paceMark}
      style={{ left: `${Math.round(pace.expectedRemaining * 100) / 100}%` }}
      aria-hidden="true"
    />
  );
}

/** Wraps a body row's meter and adds the tick when the row's window has a known pace. */
export function PacedMeter({ paceId, children }: { paceId: string; children: ReactNode }) {
  const row = useRowPace(paceId);
  if (!row) return children;
  return (
    <div className={row.classes.meter}>
      {children}
      <PaceMark pace={row.pace} classes={row.classes} />
    </div>
  );
}

/** The verdict line for a body row; nothing when its pace is unknown. */
export function QuotaRowPace({ paceId }: { paceId: string }) {
  const row = useRowPace(paceId);
  return row ? <PaceVerdict {...row} /> : null;
}

/**
 * The pace reading as a line: a shape-coded glyph (▲ over, ▼ under, ● on pace,
 * ■ used up — drawn by the host stylesheet), the label, and the run-out clause.
 */
export function PaceVerdict({
  pace,
  remaining,
  now,
  classes,
  className,
}: {
  pace: KnownPace;
  remaining: number;
  now: number;
  classes: PaceClassMap;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const { tone, label, runout, detail } = buildPaceReading(
    t,
    i18n.resolvedLanguage,
    pace,
    remaining,
    now
  );
  const toneClass = {
    used_up: classes.paceUsedUp,
    over: classes.paceOver,
    on: classes.paceOn,
    under: classes.paceUnder,
  }[tone];

  return (
    <div className={[classes.pace, toneClass, className].filter(Boolean).join(' ')} title={detail}>
      <span className={classes.paceDot} aria-hidden="true" />
      <span className={classes.paceText}>{label}</span>
      {runout && <span className={classes.paceDetail}>{runout}</span>}
      <span className={classes.srOnly}>{detail}</span>
    </div>
  );
}
