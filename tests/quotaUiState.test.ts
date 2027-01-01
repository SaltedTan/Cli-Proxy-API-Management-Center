/**
 * Session-scoped quota page preferences.
 *
 * The merge-on-write case is the one that matters: the tab strip and the sort
 * control each write a single field and know nothing about the other, so a
 * whole-object write would make changing a tab silently reset the sort.
 */

import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  isQuotaViewMode,
  readQuotaAutoLoad,
  readQuotaUiState,
  writeQuotaAutoLoad,
  writeQuotaUiState,
} from '@/features/quota/uiState';
import { readCardLayout, writeCardLayout } from '@/components/ui/cardLayout';
import {
  QUOTA_CARD_LAYOUT_KEY,
  QUOTA_DEFAULT_CARD_LAYOUT,
  QUOTA_VIEW_MODES,
} from '@/features/quota/constants';

const KEY = 'quotaPage.uiState';

/** Test files share one process — leaving a fake `window` behind would leak. */
const originalWindow = (globalThis as { window?: unknown }).window;

/** bun's global has no sessionStorage; a Map-backed stub is enough here. */
function installSessionStorage() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
  // The card layout lives in localStorage; give it a separate store so a test can
  // tell the two apart.
  const local = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => void local.set(key, value),
  };
  (globalThis as unknown as { window: unknown }).window = { sessionStorage: storage, localStorage };
  return Object.assign(storage, { local });
}

let storage: ReturnType<typeof installSessionStorage>;

beforeEach(() => {
  storage = installSessionStorage();
});

afterAll(() => {
  if (originalWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    (globalThis as { window?: unknown }).window = originalWindow;
  }
});

describe('quota ui state', () => {
  test('round-trips both preferences', () => {
    writeQuotaUiState({ tab: 'codex', sortMode: 'soonest' });
    expect(readQuotaUiState()).toEqual({ tab: 'codex', sortMode: 'soonest' });
  });

  test('writing one preference preserves the other', () => {
    writeQuotaUiState({ sortMode: 'soonest' });
    writeQuotaUiState({ tab: 'kimi' });

    expect(readQuotaUiState()).toEqual({ tab: 'kimi', sortMode: 'soonest' });
  });

  test('rejects values that are not part of the current contract', () => {
    storage.setItem(KEY, JSON.stringify({ tab: 'not-a-tab', sortMode: 'by-vibes' }));
    expect(readQuotaUiState()).toEqual({ tab: undefined, sortMode: undefined });
  });

  test('round-trips the view and email visibility alongside the other preferences', () => {
    writeQuotaUiState({ tab: 'claude' });
    writeQuotaUiState({ view: 'cards' });
    writeQuotaUiState({ showEmails: true });

    expect(readQuotaUiState()).toEqual({ tab: 'claude', view: 'cards', showEmails: true });
  });

  test('rejects an unknown view and a non-boolean email flag', () => {
    storage.setItem(KEY, JSON.stringify({ view: 'spreadsheet', showEmails: 'yes' }));
    expect(readQuotaUiState()).toEqual({ view: undefined, showEmails: undefined });
  });

  test('survives absent, malformed, and non-object payloads', () => {
    expect(readQuotaUiState()).toBeNull();

    storage.setItem(KEY, '{not json');
    expect(readQuotaUiState()).toBeNull();

    storage.setItem(KEY, '"a string"');
    expect(readQuotaUiState()).toBeNull();
  });
});

describe('quota view preference', () => {
  test('the ledger leads the views, and all three round-trip', () => {
    expect(QUOTA_VIEW_MODES).toEqual(['ledger', 'cards', 'timeline']);
    // Nothing stored: the page falls back to the first view, the ledger.
    expect(readQuotaUiState()?.view ?? QUOTA_VIEW_MODES[0]).toBe('ledger');

    for (const view of QUOTA_VIEW_MODES) {
      writeQuotaUiState({ view });
      expect(readQuotaUiState()?.view).toBe(view);
      expect(isQuotaViewMode(view)).toBe(true);
    }
  });

  test('changing the view keeps the tab, sort and email preferences', () => {
    writeQuotaUiState({ tab: 'claude', sortMode: 'soonest', showEmails: true });
    writeQuotaUiState({ view: 'timeline' });

    expect(readQuotaUiState()).toEqual({
      tab: 'claude',
      sortMode: 'soonest',
      view: 'timeline',
      showEmails: true,
    });
  });

  test('a view from an older build that no longer exists falls back', () => {
    storage.setItem(KEY, JSON.stringify({ view: 'kanban', tab: 'codex' }));
    expect(readQuotaUiState()).toEqual({ tab: 'codex', view: undefined });
    expect(isQuotaViewMode('kanban')).toBe(false);
  });
});

describe('quota card layout preference', () => {
  test('defaults to stacked columns when no choice is stored', () => {
    expect(QUOTA_DEFAULT_CARD_LAYOUT).toBe('stacked');
    expect(readCardLayout(QUOTA_CARD_LAYOUT_KEY, QUOTA_DEFAULT_CARD_LAYOUT)).toBe('stacked');
  });

  test('honors a stored user choice over the stacked default', () => {
    writeCardLayout(QUOTA_CARD_LAYOUT_KEY, 'even');
    expect(readCardLayout(QUOTA_CARD_LAYOUT_KEY, QUOTA_DEFAULT_CARD_LAYOUT)).toBe('even');
  });
});

describe('quota auto-load preference', () => {
  test('only an explicit opt-in survives a new session', () => {
    expect(readQuotaAutoLoad()).toBe(false);
    writeQuotaUiState({ tab: 'codex', showEmails: true });
    writeQuotaAutoLoad(true);
    expect(storage.local.get('quotaPage.autoLoad')).toBe('true');
    expect(readQuotaUiState()).toEqual({ tab: 'codex', showEmails: true });

    storage.clear();
    expect(readQuotaAutoLoad()).toBe(true);
    expect(readQuotaUiState()).toBeNull();
    writeQuotaAutoLoad(false);
    expect(readQuotaAutoLoad()).toBe(false);
  });

  test.each(['1', 'false', '"true"', 'on', '{bad', 'TRUE'])('ignores %s', (value) => {
    storage.local.set('quotaPage.autoLoad', value);
    expect(readQuotaAutoLoad()).toBe(false);
  });

  test('defaults to off and tolerates writes without storage access', () => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new Error('Storage access denied');
      },
    });
    expect(readQuotaAutoLoad()).toBe(false);
    expect(() => writeQuotaAutoLoad(true)).not.toThrow();
  });
});
