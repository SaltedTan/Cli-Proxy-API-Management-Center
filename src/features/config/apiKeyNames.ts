import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { obfuscatedStorage } from '@/services/storage/secureStorage';
import { clientKeyEntryMatches, clientKeyId, trimSpaceLikeGo } from '@/utils/clientKeyId';
import { isRecord } from '@/utils/helpers';

/*
 * Client API key names live in the server configuration (`access.api-key-names`) and are
 * edited as part of the config draft. Names that older panels kept in this browser's
 * localStorage are only a read fallback for keys the server has no name for: nothing
 * writes new ones, and updating such a key copies its name into the draft. The one
 * mutation left removes cleared fallback names after the draft saves successfully.
 */

const STORAGE_PREFIX = 'api-key-names:v1:';

/** Names persist across sessions, but the credentials used to identify them must not. */
export function apiKeyNameFingerprint(apiBase: string, apiKey: string): string {
  const input = JSON.stringify(['api-key-name', apiBase, apiKey]);
  // Pure JS hashing also works when the panel is served over non-localhost HTTP.
  return bytesToHex(sha256(new TextEncoder().encode(input)));
}

export function readApiKeyNames(apiBase: string): Record<string, string> {
  try {
    const stored = obfuscatedStorage.getItem<unknown>(STORAGE_PREFIX + apiBase);
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(
      Object.entries(stored).filter(
        (entry): entry is [string, string] =>
          /^[a-f0-9]{64}$/.test(entry[0]) && typeof entry[1] === 'string' && !!entry[1].trim()
      )
    );
  } catch {
    return {};
  }
}

/** Merge with current storage so edits do not discard names saved by another editor. */
export function saveApiKeyName(apiBase: string, apiKey: string, name: string): boolean {
  try {
    const names = new Map(Object.entries(readApiKeyNames(apiBase)));
    const fingerprint = apiKeyNameFingerprint(apiBase, apiKey);
    if (name.trim()) names.set(fingerprint, name.trim());
    else names.delete(fingerprint);
    if (names.size) {
      obfuscatedStorage.setItem(STORAGE_PREFIX + apiBase, Object.fromEntries(names));
    } else {
      obfuscatedStorage.removeItem(STORAGE_PREFIX + apiBase);
    }
    return true;
  } catch {
    return false;
  }
}

/** Commit only the pending removals, preserving other names from the latest browser state. */
export function clearSavedApiKeyNames(apiBase: string, fingerprints: readonly string[]): boolean {
  if (!fingerprints.length) return true;
  try {
    const stored = obfuscatedStorage.getItem<unknown>(STORAGE_PREFIX + apiBase);
    if (!isRecord(stored)) return true;
    for (const fingerprint of fingerprints) delete stored[fingerprint];
    if (Object.keys(stored).length) obfuscatedStorage.setItem(STORAGE_PREFIX + apiBase, stored);
    else obfuscatedStorage.removeItem(STORAGE_PREFIX + apiBase);
    return true;
  } catch {
    return false;
  }
}

const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

/**
 * `access.api-key-names` as configured, keyed by full key or key id. Entry keys and names
 * are kept verbatim so entries that are not edited are never rewritten.
 */
export function parseServerApiKeyNames(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && !!trimSpaceLikeGo(entry[0]) && !!trimSpaceLikeGo(entry[1])
    )
  );
}

/** The backend's `KeyName`: a full-key entry wins over a key-id entry; '' without a name. */
export function resolveServerApiKeyName(
  serverNames: Record<string, string>,
  apiKey: string
): string {
  const key = trimSpaceLikeGo(apiKey);
  if (!key) return '';
  const read = (entryKey: string) =>
    hasOwn(serverNames, entryKey) ? trimSpaceLikeGo(serverNames[entryKey]) : '';
  return read(key) || read(clientKeyId(key));
}

const withoutKeyId = (names: Record<string, string>, keyId: string): Record<string, string> =>
  Object.fromEntries(
    Object.entries(names).filter(([entryKey]) => !clientKeyEntryMatches(entryKey, keyId))
  );

/**
 * Names a key, or with a blank name removes its name. Writes by key id, so the raw key is
 * not repeated in the config file, and replaces every other entry for the same key.
 */
export function setServerApiKeyName(
  serverNames: Record<string, string>,
  apiKey: string,
  name: string
): Record<string, string> {
  if (!trimSpaceLikeGo(apiKey)) return serverNames;
  const id = clientKeyId(apiKey);
  const next = withoutKeyId(serverNames, id);
  const trimmedName = trimSpaceLikeGo(name);
  if (trimmedName) next[id] = trimmedName;
  return next;
}

/** Removes the name of a key that left the list, unless the list still contains that key. */
export function pruneDeletedApiKeyName(
  serverNames: Record<string, string>,
  removedKey: string,
  remainingKeys: readonly string[]
): Record<string, string> {
  if (!trimSpaceLikeGo(removedKey)) return serverNames;
  const id = clientKeyId(removedKey);
  if (remainingKeys.some((key) => clientKeyId(key) === id)) return serverNames;
  return withoutKeyId(serverNames, id);
}

export function areApiKeyNamesEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => hasOwn(b, key) && a[key] === b[key])
  );
}

export interface ApiKeysDraft {
  apiKeys: string[];
  apiKeyNames: Record<string, string>;
}

/**
 * Adds a key (`index` null) or updates the one at `index`. `previousName` is the name the
 * form opened with. A name left blank is not a request to clear one, so adding a key
 * without a name keeps a name the server already has for it, and an update that changes
 * nothing leaves the names as configured.
 */
export function applyApiKeyEdit(
  { apiKeys, apiKeyNames }: ApiKeysDraft,
  edit: { index: number | null; key: string; name: string; previousName: string }
): ApiKeysDraft {
  const { index, key } = edit;
  const name = trimSpaceLikeGo(edit.name);
  const nextKeys =
    index === null ? [...apiKeys, key] : apiKeys.map((old, i) => (i === index ? key : old));
  let nextNames = apiKeyNames;
  if (index !== null && apiKeys[index] !== key) {
    nextNames = pruneDeletedApiKeyName(nextNames, apiKeys[index], nextKeys);
  }
  if ((name || edit.previousName) && resolveServerApiKeyName(nextNames, key) !== name) {
    nextNames = setServerApiKeyName(nextNames, key, name);
  }
  return { apiKeys: nextKeys, apiKeyNames: nextNames };
}

export function removeApiKeyAt(
  { apiKeys, apiKeyNames }: ApiKeysDraft,
  index: number
): ApiKeysDraft {
  const nextKeys = apiKeys.filter((_, i) => i !== index);
  return {
    apiKeys: nextKeys,
    apiKeyNames: pruneDeletedApiKeyName(apiKeyNames, apiKeys[index] ?? '', nextKeys),
  };
}
