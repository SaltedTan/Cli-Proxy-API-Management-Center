/**
 * Collapse state of the desktop sidebar.
 *
 * - wide: follows the saved preference (expanded by default).
 * - narrow (split screen): collapsed unless the user toggles it there. That choice lasts for the
 *   session and never replaces the saved wide-window preference.
 * - mobile: the sidebar is an off-canvas drawer, so it is never collapsed.
 */

export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'sidebar.collapsed';

/** Keep in sync with `$breakpoint-mobile` in `src/styles/variables.scss`. */
export const SIDEBAR_MOBILE_MAX_WIDTH = 768;
export const SIDEBAR_AUTO_COLLAPSE_MAX_WIDTH = 1150;

export const SIDEBAR_MOBILE_QUERY = `(max-width: ${SIDEBAR_MOBILE_MAX_WIDTH}px)`;
export const SIDEBAR_AUTO_COLLAPSE_QUERY = `(max-width: ${SIDEBAR_AUTO_COLLAPSE_MAX_WIDTH}px)`;

export type SidebarViewport = 'mobile' | 'narrow' | 'wide';

export interface SidebarCollapseState {
  /** Saved choice for wide windows; null until the user makes one. */
  widePreference: boolean | null;
  /** Choice made in a narrow window during this session; null until the user makes one. */
  narrowOverride: boolean | null;
}

/** Takes the results of `SIDEBAR_MOBILE_QUERY` and `SIDEBAR_AUTO_COLLAPSE_QUERY`. */
export const getSidebarViewport = (
  matchesMobile: boolean,
  matchesAutoCollapse: boolean
): SidebarViewport => {
  if (matchesMobile) return 'mobile';
  return matchesAutoCollapse ? 'narrow' : 'wide';
};

export const isSidebarCollapsed = (
  state: SidebarCollapseState,
  viewport: SidebarViewport
): boolean => {
  if (viewport === 'mobile') return false;
  return viewport === 'narrow' ? (state.narrowOverride ?? true) : (state.widePreference ?? false);
};

/** Flips what the user sees now, recording the choice only for the current kind of window. */
export const toggleSidebarCollapsed = (
  state: SidebarCollapseState,
  viewport: SidebarViewport
): SidebarCollapseState => {
  if (viewport === 'mobile') return state;
  const collapsed = !isSidebarCollapsed(state, viewport);
  return viewport === 'narrow'
    ? { ...state, narrowOverride: collapsed }
    : { ...state, widePreference: collapsed };
};

/** Null when nothing valid is stored or storage is unavailable. */
export const readSidebarPreference = (): boolean | null => {
  try {
    const stored = globalThis.localStorage?.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
    if (stored === 'true') return true;
    return stored === 'false' ? false : null;
  } catch {
    return null;
  }
};

export const writeSidebarPreference = (collapsed: boolean) => {
  try {
    globalThis.localStorage?.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed));
  } catch {
    // Storage can be denied or full; the choice still applies until reload.
  }
};

export const createSidebarCollapseState = (): SidebarCollapseState => ({
  widePreference: readSidebarPreference(),
  narrowOverride: null,
});

/** Arrow keys wrap in the language list and the row of theme cards. */
export function utilityMenuIndex(key: string, index: number, length: number): number | null {
  if (length < 1) return null;
  switch (key) {
    case 'Home':
      return 0;
    case 'End':
      return length - 1;
    case 'ArrowDown':
    case 'ArrowRight':
      return (index + 1) % length;
    case 'ArrowUp':
    case 'ArrowLeft':
      return (index + length - 1) % length;
    default:
      return null;
  }
}
