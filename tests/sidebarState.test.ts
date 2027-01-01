import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  SIDEBAR_AUTO_COLLAPSE_QUERY,
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  SIDEBAR_MOBILE_QUERY,
  createSidebarCollapseState,
  getSidebarViewport,
  isSidebarCollapsed,
  readSidebarPreference,
  toggleSidebarCollapsed,
  utilityMenuIndex,
  writeSidebarPreference,
  type SidebarCollapseState,
} from '@/utils/sidebarState';

const untouched: SidebarCollapseState = { widePreference: null, narrowOverride: null };

/** Evaluates a `(max-width: Npx)` query the way the browser would at `width`. */
const matchesAt = (query: string, width: number) => {
  const max = query.match(/^\(max-width: (\d+)px\)$/)?.[1];
  if (!max) throw new Error(`unexpected query ${query}`);
  return width <= Number(max);
};
const viewportAt = (width: number) =>
  getSidebarViewport(
    matchesAt(SIDEBAR_MOBILE_QUERY, width),
    matchesAt(SIDEBAR_AUTO_COLLAPSE_QUERY, width)
  );

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const stubStorage = (descriptor: PropertyDescriptor) =>
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...descriptor });

let stored: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  stubStorage({
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    },
  });
});

afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
});

describe('sidebar viewport', () => {
  test('splits mobile, narrow desktop and wide desktop at their boundaries', () => {
    expect([320, 768, 769, 1150, 1151, 1920].map(viewportAt)).toEqual([
      'mobile',
      'mobile',
      'narrow',
      'narrow',
      'wide',
      'wide',
    ]);
  });
});

describe('sidebar collapse resolution', () => {
  test('defaults to collapsed only in narrow desktop windows', () => {
    expect(isSidebarCollapsed(untouched, 'wide')).toBe(false);
    expect(isSidebarCollapsed(untouched, 'narrow')).toBe(true);
    expect(isSidebarCollapsed(untouched, 'mobile')).toBe(false);
  });

  test('applies the saved preference to wide windows only', () => {
    const expanded = { ...untouched, widePreference: false };
    const collapsed = { ...untouched, widePreference: true };
    expect(isSidebarCollapsed(expanded, 'wide')).toBe(false);
    expect(isSidebarCollapsed(expanded, 'narrow')).toBe(true);
    expect(isSidebarCollapsed(collapsed, 'wide')).toBe(true);
    expect(isSidebarCollapsed(collapsed, 'mobile')).toBe(false);
  });

  test('auto-collapses from wide to narrow and restores the preference on the way back', () => {
    for (const widePreference of [null, false, true]) {
      const state = { ...untouched, widePreference };
      expect(
        [1400, 900, 1400].map((width) => isSidebarCollapsed(state, viewportAt(width)))
      ).toEqual([widePreference ?? false, true, widePreference ?? false]);
    }
  });
});

describe('sidebar toggle', () => {
  test('a narrow toggle lasts across resizes without touching the wide preference', () => {
    const state = toggleSidebarCollapsed({ ...untouched, widePreference: true }, 'narrow');
    expect(state).toEqual({ widePreference: true, narrowOverride: false });
    expect(isSidebarCollapsed(state, 'narrow')).toBe(false);
    expect(isSidebarCollapsed(state, 'wide')).toBe(true);
    expect(isSidebarCollapsed(toggleSidebarCollapsed(state, 'narrow'), 'narrow')).toBe(true);
  });

  test('a wide toggle does not stop narrow windows from auto-collapsing', () => {
    const collapsed = toggleSidebarCollapsed(untouched, 'wide');
    expect(collapsed).toEqual({ widePreference: true, narrowOverride: null });
    const expanded = toggleSidebarCollapsed(collapsed, 'wide');
    expect(isSidebarCollapsed(expanded, 'wide')).toBe(false);
    expect(isSidebarCollapsed(expanded, 'narrow')).toBe(true);
  });

  test('does nothing on mobile, where the sidebar is a drawer', () => {
    expect(toggleSidebarCollapsed(untouched, 'mobile')).toBe(untouched);
  });
});

describe('sidebar preference storage', () => {
  test('round-trips both choices as plain booleans', () => {
    for (const collapsed of [true, false]) {
      writeSidebarPreference(collapsed);
      expect(stored.get(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe(String(collapsed));
      expect(readSidebarPreference()).toBe(collapsed);
      expect(createSidebarCollapseState()).toEqual({
        widePreference: collapsed,
        narrowOverride: null,
      });
    }
  });

  test('treats missing and unknown values as no preference', () => {
    expect(readSidebarPreference()).toBeNull();
    for (const value of ['', '1', 'null', 'TRUE']) {
      stored.set(SIDEBAR_COLLAPSED_STORAGE_KEY, value);
      expect(readSidebarPreference()).toBeNull();
    }
  });

  test('survives storage that is absent or throws', () => {
    const fail = () => {
      throw new Error('denied');
    };
    const unavailable: PropertyDescriptor[] = [
      { value: undefined },
      { get: fail },
      { value: { getItem: fail, setItem: fail } },
    ];
    for (const descriptor of unavailable) {
      Reflect.deleteProperty(globalThis, 'localStorage');
      stubStorage(descriptor);
      expect(createSidebarCollapseState()).toEqual(untouched);
      expect(() => writeSidebarPreference(true)).not.toThrow();
    }
  });
});

test('utility menu navigation wraps without intercepting dismissal or tabbing', () => {
  expect(utilityMenuIndex('Home', 2, 4)).toBe(0);
  expect(utilityMenuIndex('End', 0, 7)).toBe(6);
  expect(utilityMenuIndex('ArrowUp', 0, 7)).toBe(6);
  expect(utilityMenuIndex('ArrowDown', 6, 7)).toBe(0);
  expect(utilityMenuIndex('ArrowLeft', 0, 4)).toBe(3);
  expect(utilityMenuIndex('ArrowRight', 1, 4)).toBe(2);
  expect(utilityMenuIndex('Tab', 0, 4)).toBeNull();
  expect(utilityMenuIndex('Escape', 3, 4)).toBeNull();
});
