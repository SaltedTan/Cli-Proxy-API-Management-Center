import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  apiKeyNameFingerprint,
  applyApiKeyEdit,
  clearSavedApiKeyNames,
  areApiKeyNamesEqual,
  parseServerApiKeyNames,
  pruneDeletedApiKeyName,
  readApiKeyNames,
  removeApiKeyAt,
  resolveServerApiKeyName,
  saveApiKeyName,
  setServerApiKeyName,
} from '../src/features/config/apiKeyNames';
import { ApiKeysCardEditor } from '../src/features/config/components/blocks/ApiKeysCardEditor';
import { obfuscatedStorage } from '../src/services/storage/secureStorage';
import { clientKeyId } from '../src/utils/clientKeyId';

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
let values: Map<string, string>;

beforeEach(() => {
  values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
});

afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
});

describe('local API key names', () => {
  test('persists optional names by server and key, not list position', () => {
    expect(saveApiKeyName('https://one.test', 'fixture-key-a', ' Alice ')).toBe(true);
    saveApiKeyName('https://one.test', 'fixture-key-b', 'Bob');
    saveApiKeyName('https://two.test', 'fixture-key-a', 'Other');
    expect(readApiKeyNames('https://one.test')).toEqual({
      [apiKeyNameFingerprint('https://one.test', 'fixture-key-a')]: 'Alice',
      [apiKeyNameFingerprint('https://one.test', 'fixture-key-b')]: 'Bob',
    });
    expect(
      readApiKeyNames('https://two.test')[
        apiKeyNameFingerprint('https://two.test', 'fixture-key-a')
      ]
    ).toBe('Other');
    expect([...values.values()].join('')).not.toContain('fixture-key-a');
  });

  test('clears names without removing other entries', () => {
    saveApiKeyName('server', 'one', 'First');
    saveApiKeyName('server', 'two', 'Second');
    saveApiKeyName('server', 'one', '  ');
    expect(readApiKeyNames('server')).toEqual({
      [apiKeyNameFingerprint('server', 'two')]: 'Second',
    });
    saveApiKeyName('server', 'two', '');
    expect(values.size).toBe(0);
  });

  test('handles special property names', () => {
    saveApiKeyName('server', '__proto__', 'Special');
    expect(readApiKeyNames('server')[apiKeyNameFingerprint('server', '__proto__')]).toBe('Special');
    expect(Object.hasOwn(readApiKeyNames('server'), '__proto__')).toBe(false);
  });

  test('ignores malformed data and invalid entries', () => {
    values.set('api-key-names:v1:server', '{invalid');
    expect(readApiKeyNames('server')).toEqual({});
    const fingerprint = apiKeyNameFingerprint('server', 'valid');
    obfuscatedStorage.setItem('api-key-names:v1:server', {
      [fingerprint]: 'Name',
      ['a'.repeat(64)]: 4,
      ['b'.repeat(64)]: '',
      'not-a-fingerprint': 'Invalid',
    });
    expect(readApiKeyNames('server')).toEqual({ [fingerprint]: 'Name' });
    obfuscatedStorage.setItem('api-key-names:v1:server', ['Name']);
    expect(readApiKeyNames('server')).toEqual({});
  });

  test('stores only SHA-256 fingerprints even after reversing storage obfuscation', () => {
    const apiBase = 'https://one.test';
    const apiKey = 'sk-fixture-not-a-real-credential';
    saveApiKeyName(apiBase, apiKey, 'Fixture');
    const stored = obfuscatedStorage.getItem<Record<string, string>>(`api-key-names:v1:${apiBase}`);
    const expected = createHash('sha256')
      .update(JSON.stringify(['api-key-name', apiBase, apiKey]))
      .digest('hex');
    expect(stored).toEqual({ [expected]: 'Fixture' });
    expect(JSON.stringify(stored)).not.toContain(apiKey);
    expect(Object.keys(stored!)).toEqual([apiKeyNameFingerprint(apiBase, apiKey)]);
    expect(apiKeyNameFingerprint('https://two.test', apiKey)).not.toBe(expected);
  });

  test('matches by the entire key rather than its masked display', () => {
    const keys = ['sk-same-first-middle-a-last', 'sk-same-first-middle-b-last'];
    saveApiKeyName('server', keys[0], 'First');
    saveApiKeyName('server', keys[1], 'Second');
    const names = readApiKeyNames('server');
    expect(names[apiKeyNameFingerprint('server', keys[0])]).toBe('First');
    expect(names[apiKeyNameFingerprint('server', keys[1])]).toBe('Second');
  });

  test('does not need Web Crypto or a secure context', () => {
    const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    try {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
      expect(saveApiKeyName('http://lan.test', 'fixture-key', 'LAN')).toBe(true);
      expect(
        readApiKeyNames('http://lan.test')[apiKeyNameFingerprint('http://lan.test', 'fixture-key')]
      ).toBe('LAN');
    } finally {
      if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
      else Reflect.deleteProperty(globalThis, 'crypto');
    }
  });

  test('reports unavailable storage instead of throwing', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('Storage blocked');
      },
    });
    expect(readApiKeyNames('server')).toEqual({});
    expect(saveApiKeyName('server', 'key', 'Name')).toBe(false);
  });
});

describe('server API key names', () => {
  const laptop = 'fixture-laptop';
  const phone = 'fixture-phone';

  test('key ids are the first 16 hex characters of the SHA-256 of the trimmed key', () => {
    const expected = createHash('sha256').update(laptop).digest('hex').slice(0, 16);
    expect(Object.keys(setServerApiKeyName({}, ` ${laptop}\u0085`, 'Laptop'))).toEqual([expected]);
  });

  test('parses only usable string entries and keeps them verbatim', () => {
    expect(
      parseServerApiKeyNames({ [laptop]: ' Laptop ', [phone]: 4, blank: ' ', ' ': 'x', none: null })
    ).toEqual({ [laptop]: ' Laptop ' });
    for (const raw of [undefined, null, 'name', ['name'], 4]) {
      expect(parseServerApiKeyNames(raw)).toEqual({});
    }
  });

  test('resolves full-key entries before key-id entries, like the backend', () => {
    const id = clientKeyId(laptop);
    expect(resolveServerApiKeyName({ [id]: 'By id' }, ` ${laptop} `)).toBe('By id');
    expect(resolveServerApiKeyName({ [id]: 'By id', [laptop]: ' Full ' }, laptop)).toBe('Full');
    expect(resolveServerApiKeyName({ [id]: 'By id', [laptop]: ' ' }, laptop)).toBe('By id');
    expect(resolveServerApiKeyName({ [laptop]: 'Full' }, phone)).toBe('');
    expect(resolveServerApiKeyName({ anonymous: 'Nobody' }, ' ')).toBe('');
    expect(resolveServerApiKeyName({}, 'constructor')).toBe('');
  });

  test('writes by key id, replacing every entry for the key and nothing else', () => {
    const names = { [laptop]: 'Old', [clientKeyId(laptop)]: 'Older', [phone]: ' Phone ' };
    const next = setServerApiKeyName(names, laptop, ' New ');
    expect(next).toEqual({ [phone]: ' Phone ', [clientKeyId(laptop)]: 'New' });
    expect(names[laptop]).toBe('Old');
    expect(setServerApiKeyName(names, laptop, ' ')).toEqual({ [phone]: ' Phone ' });
  });

  test('prunes a deleted key unless the list still contains it', () => {
    const names = { [laptop]: 'Laptop', [clientKeyId(laptop)]: 'Laptop', [phone]: 'Phone' };
    expect(pruneDeletedApiKeyName(names, laptop, [phone])).toEqual({ [phone]: 'Phone' });
    expect(pruneDeletedApiKeyName(names, laptop, [phone, laptop])).toBe(names);
  });

  test('compares entries regardless of order', () => {
    expect(areApiKeyNamesEqual({ a: '1', b: '2' }, { b: '2', a: '1' })).toBe(true);
    expect(areApiKeyNamesEqual({ a: '1' }, { a: '2' })).toBe(false);
    expect(areApiKeyNamesEqual({ a: '1' }, { b: '1' })).toBe(false);
    expect(areApiKeyNamesEqual({ constructor: 'x' }, { a: '1' })).toBe(false);
  });
});

describe('API key edits', () => {
  const draft = {
    apiKeys: ['one', 'two'],
    apiKeyNames: { one: 'First', [clientKeyId('two')]: '2' },
  };
  const edit = (index: number | null, key: string, name: string, previousName = '') =>
    applyApiKeyEdit(draft, { index, key, name, previousName });

  test('an update that changes nothing keeps the names as configured', () => {
    expect(edit(0, 'one', 'First', 'First')).toEqual(draft);
  });

  test('changing a key moves its name and drops the old entry', () => {
    expect(edit(0, 'new', 'First', 'First')).toEqual({
      apiKeys: ['new', 'two'],
      apiKeyNames: { [clientKeyId('new')]: 'First', [clientKeyId('two')]: '2' },
    });
  });

  test('a browser-only name is migrated by an update that leaves it unchanged', () => {
    expect(
      applyApiKeyEdit(
        { apiKeys: ['one'], apiKeyNames: {} },
        { index: 0, key: 'one', name: 'Local', previousName: 'Local' }
      ).apiKeyNames
    ).toEqual({ [clientKeyId('one')]: 'Local' });
  });

  test('clearing removes a name; adding without one does not', () => {
    expect(edit(0, 'one', ' ', 'First').apiKeyNames).toEqual({ [clientKeyId('two')]: '2' });
    expect(edit(null, 'one', '')).toEqual({ ...draft, apiKeys: ['one', 'two', 'one'] });
    expect(edit(null, 'three', 'Third').apiKeyNames[clientKeyId('three')]).toBe('Third');
  });

  test('deleting a key removes its name in the same change', () => {
    expect(removeApiKeyAt(draft, 1)).toEqual({ apiKeys: ['one'], apiKeyNames: { one: 'First' } });
  });
});

test('the editor shows the server name first, then the legacy browser name', () => {
  saveApiKeyName('', 'fixture-a', 'Browser A');
  saveApiKeyName('', 'fixture-b', 'Browser B');
  const markup = renderToStaticMarkup(
    createElement(ApiKeysCardEditor, {
      value: 'fixture-a\nfixture-b',
      names: { [clientKeyId('fixture-a')]: 'Server A' },
      clearedFingerprints: [],
      onChange: () => {},
    })
  );
  expect(markup).toContain('Server A');
  expect(markup).not.toContain('Browser A');
  expect(markup).toContain('Browser B');
});

test('clearing a fallback stays in the draft across remounts, and discard restores it', () => {
  saveApiKeyName('', 'fixture-a', 'Browser A');
  const fingerprint = apiKeyNameFingerprint('', 'fixture-a');
  const render = (clearedFingerprints: string[]) =>
    renderToStaticMarkup(
      createElement(ApiKeysCardEditor, {
        value: 'fixture-a',
        names: {},
        clearedFingerprints,
        onChange: () => {},
      })
    );
  expect(render([fingerprint])).not.toContain('Browser A');
  expect(readApiKeyNames('')[fingerprint]).toBe('Browser A');
  expect(render([])).toContain('Browser A');
  saveApiKeyName('', 'fixture-b', 'Browser B');
  expect(clearSavedApiKeyNames('', [fingerprint])).toBe(true);
  expect(render([])).not.toContain('Browser A');
  expect(readApiKeyNames('')).toEqual({ [apiKeyNameFingerprint('', 'fixture-b')]: 'Browser B' });
});
