import { isAlias, isMap as isYamlMap, isScalar, isSeq, parseDocument, visit } from 'yaml';
import {
  clientKeyNamesPath,
  sourceApiKeyNames,
  configYamlError,
  sourceStringList,
  oauthRulesPath,
  rebindModelsPath,
  parseConfigDocument,
  serializeConfigHead,
  splitConfigStream,
} from './configYaml';
import { apiClient } from './client';

export interface ConfigPatchPlan {
  patch: Record<string, unknown>;
  deletions: string[][];
  /** Explicit empty maps require PUT at that map, since DELETE prunes empty ancestors. */
  emptyMaps?: string[][];
  /** Maps written whole with PUT because an entry being removed cannot go in a URL. */
  replaceMaps?: { path: string[]; value: Record<string, unknown> }[];
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// Null-prototype records preserve literal keys such as __proto__ and constructor.
const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const record = (): Record<string, unknown> => Object.create(null);

function parseConfig(source: string): Record<string, unknown> {
  const doc = parseDocument(splitConfigStream(source).first, { intAsBigInt: true });
  if (doc.errors.length || doc.warnings.length) {
    throw configYamlError(doc.errors[0] ?? doc.warnings[0]);
  }
  const names = sourceApiKeyNames(doc);
  const active = new Set<object>();
  function convert(value: unknown, path: (string | number)[]): unknown {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'bigint') {
      const number = Number(value);
      if (!Number.isSafeInteger(number)) throw new Error('Configuration integer is not JSON-safe');
      return number;
    }
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'object' || value === null || active.has(value)) {
      throw new Error('Configuration must contain only JSON-representable values');
    }
    active.add(value);
    try {
      if (Array.isArray(value)) {
        const oauthTerms =
          path.length === 5 &&
          path[0] === oauthRulesPath[0] &&
          path[1] === oauthRulesPath[1] &&
          typeof path[3] === 'number' &&
          (path[4] === 'match' || path[4] === 'match-regexr');
        const clientKeys = path.length === 2 && path[0] === 'access' && path[1] === 'api-keys';
        const models = path.length === 2 && rebindModelsPath.every((key, i) => path[i] === key);
        return (
          clientKeys || oauthTerms || models ? sourceStringList(doc, path, value) : value
        ).map((item, i) => convert(item, [...path, i]));
      }
      if (value instanceof Map) {
        if (names && path.length === 2 && clientKeyNamesPath.every((key, i) => path[i] === key)) {
          return Object.assign(record(), Object.fromEntries(names));
        }
        const result = record();
        for (const [key, child] of value) {
          if (typeof key !== 'string') throw new Error('Configuration map keys must be strings');
          result[key] = convert(child, [...path, key]);
        }
        return result;
      }
      throw new Error('Configuration must contain only JSON-representable values');
    } finally {
      active.delete(value);
    }
  }
  let raw: unknown;
  try {
    raw = doc.toJS({ mapAsMap: true, maxAliasCount: 100 });
  } catch {
    throw configYamlError();
  }
  const result = convert(raw, []);
  if (!isMap(result)) throw new Error('Configuration root must be a map');
  return result;
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => equal(value, b[index]));
  }
  if (isMap(a) && isMap(b)) {
    return (
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((key) => hasOwn(b, key) && equal(a[key], b[key]))
    );
  }
  return false;
}

function fieldUrl(path: string[]): string {
  // Gin splits decoded paths on '/'; encoding a slash cannot make it a literal key.
  // Dot segments are normalized by URL clients before the request reaches the server.
  if (
    !path.length ||
    isClientKeyEntryPath(path) ||
    path.some(
      (key) =>
        !key ||
        key === '.' ||
        key === '..' ||
        key.includes('/') ||
        key.includes('\\') ||
        Array.from(key).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    )
  ) {
    throw new Error('Configuration field path cannot be safely represented');
  }
  return `/config/${path.map((key) => encodeURIComponent(key)).join('/')}`;
}

const isClientKeyEntryPath = (path: readonly string[]) =>
  path.length > 2 &&
  path[0] === 'access' &&
  (path[1] === 'api-key-names' || path[1] === 'api-key-limits');
const isClientKeyNamePath = (path: readonly string[]): boolean =>
  path.length > clientKeyNamesPath.length && clientKeyNamesPath.every((key, i) => path[i] === key);

/**
 * `access.api-key-names` entries may be keyed by the raw client key. Deleting one by path
 * would put that secret in a request URL, and a key containing a slash has no path at all.
 * A raw key can itself look like a 16-digit hex id. Never put either form in a URL.
 */
function withoutClientKeyUrls(
  plan: ConfigPatchPlan,
  after: Record<string, unknown>
): ConfigPatchPlan {
  const removed = plan.deletions.filter(isClientKeyNamePath);
  if (!removed.length) return plan;
  const others = plan.deletions.filter((path) => !isClientKeyNamePath(path));
  const access = after[clientKeyNamesPath[0]];
  const names = isMap(access) ? access[clientKeyNamesPath[1]] : undefined;
  if (!isMap(names)) return { ...plan, deletions: [...others, [...clientKeyNamesPath]] };
  const patch = Object.assign(record(), plan.patch);
  if (isMap(patch.access)) {
    const accessPatch = Object.assign(record(), patch.access);
    delete accessPatch[clientKeyNamesPath[1]];
    if (Object.keys(accessPatch).length) patch.access = accessPatch;
    else delete patch.access;
  }
  return {
    ...plan,
    patch,
    deletions: others,
    replaceMaps: [{ path: [...clientKeyNamesPath], value: names }],
  };
}

export function buildConfigPatch(beforeYaml: string, afterYaml: string): ConfigPatchPlan {
  const after = parseConfig(afterYaml);
  return withoutClientKeyUrls(diffConfig(beforeYaml, afterYaml, after), after);
}

/** The change field by field, before client key names are made safe to send. */
function diffConfig(
  beforeYaml: string,
  afterYaml: string,
  after = parseConfig(afterYaml)
): ConfigPatchPlan {
  const before = parseConfig(beforeYaml);
  const deletions: string[][] = [];
  const emptyMaps: string[][] = [];
  function remove(value: unknown, path: string[]): void {
    if (isMap(value) && Object.keys(value).length) {
      for (const key of Object.keys(value)) remove(value[key], [...path, key]);
    } else {
      if (!isClientKeyNamePath(path)) fieldUrl(path);
      deletions.push(path);
    }
  }
  function diff(old: Record<string, unknown>, next: Record<string, unknown>, path: string[]) {
    const patch = record();
    for (const key of Object.keys(old)) {
      if (!hasOwn(next, key)) remove(old[key], [...path, key]);
    }
    for (const key of Object.keys(next)) {
      if (hasOwn(old, key) && equal(old[key], next[key])) continue;
      if (hasOwn(old, key) && isMap(old[key]) && isMap(next[key])) {
        if (Object.keys(next[key]).length === 0) {
          // This is an intentional reset of the entire map, not deletion of the map.
          const target = [...path, key];
          fieldUrl(target);
          emptyMaps.push(target);
          continue;
        }
        const child = diff(old[key], next[key], [...path, key]);
        if (Object.keys(child).length) patch[key] = child;
      } else {
        patch[key] = next[key];
      }
    }
    return patch;
  }
  const patch = diff(before, after, []);
  assertSensitiveWordCommentsPreserved(patch, afterYaml);
  return { patch, deletions, ...(emptyMaps.length ? { emptyMaps } : {}) };
}

export class ConfigDraftConflictError extends Error {
  constructor(
    readonly path: readonly string[],
    readonly reason:
      | 'concurrent_list_conflict'
      | 'unsafe_yaml_structure'
      | 'sensitive_word_comments' = 'concurrent_list_conflict'
  ) {
    if (isClientKeyEntryPath(path)) path = path.slice(0, 2);
    super(
      reason === 'concurrent_list_conflict'
        ? `Configuration list changed concurrently: ${path.join('.')}`
        : reason === 'sensitive_word_comments'
          ? `Saving this list as JSON would discard YAML comments: ${path.join('.')}`
          : `Cannot safely edit YAML structure: ${path.join('.')}`
    );
    this.name = 'ConfigDraftConflictError';
  }
}

/** A v8 JSON PATCH replaces the entire sequence. Only block comments that the draft retains. */
function assertSensitiveWordCommentsPreserved(patch: Record<string, unknown>, yaml: string) {
  const providers = isMap(patch.oauth) ? patch.oauth.providers : undefined;
  if (!isMap(providers)) return;
  let doc: ReturnType<typeof parseDocument> | undefined;
  for (const provider of ['antigravity', 'devin']) {
    const changes = providers[provider];
    if (!isMap(changes) || !Array.isArray(changes['sensitive-words'])) continue;
    const path = ['oauth', 'providers', provider, 'sensitive-words'];
    doc ??= parseDocument(splitConfigStream(yaml).first);
    const seq = doc.getIn(path, true);
    if (!isSeq(seq)) continue;
    visit(seq, {
      Node: (_, node) => {
        if (node.comment != null || node.commentBefore != null) {
          throw new ConfigDraftConflictError(path, 'sensitive_word_comments');
        }
      },
    });
  }
}

/** Lists have no stable backend IDs: refuse an ambiguous three-way replacement. */
export function assertConfigListsUnchanged(
  beforeYaml: string,
  draftYaml: string,
  latestYaml: string,
  paths?: readonly (readonly string[])[]
): void {
  const before = parseConfig(beforeYaml);
  const draft = parseConfig(draftYaml);
  const latest = parseConfig(latestYaml);
  const readPath = (root: unknown, path: readonly string[]): unknown =>
    path.reduce<unknown>(
      (value, key) => (isMap(value) && hasOwn(value, key) ? value[key] : undefined),
      root
    );
  const check = (old: unknown, desired: unknown, current: unknown, path: readonly string[]) => {
    if (Array.isArray(old) || Array.isArray(desired)) {
      if (!equal(current, old) && !equal(current, desired)) {
        throw new ConfigDraftConflictError(path);
      }
      return;
    }
    const keys = new Set([
      ...Object.keys(isMap(old) ? old : {}),
      ...Object.keys(isMap(desired) ? desired : {}),
    ]);
    for (const key of keys) {
      const nextPath = [...path, key];
      const oldValue = readPath(before, nextPath);
      const desiredValue = readPath(draft, nextPath);
      if (!equal(oldValue, desiredValue)) {
        check(oldValue, desiredValue, readPath(latest, nextPath), nextPath);
      }
    }
  };
  if (paths) {
    for (const path of paths) {
      check(readPath(before, path), readPath(draft, path), readPath(latest, path), path);
    }
  } else {
    check(before, draft, latest, []);
  }
}

/** Replay the confirmed wire-level intent, not positional editor IDs, after a partial save. */
export function rebaseConfigDraft(
  beforeYaml: string,
  draftYaml: string,
  latestYaml: string
): string {
  const plan = diffConfig(beforeYaml, draftYaml);
  // Validate readback and reject ambiguous list mutations before advancing the baseline.
  assertConfigListsUnchanged(beforeYaml, draftYaml, latestYaml);
  const { first, tail } = splitConfigStream(latestYaml);
  const doc = parseConfigDocument(first);

  // YAML path lookup compares JS values. Resolve aliases before replacing their key list,
  // and use the source spelling for numeric keys, so a failed clear survives recovery.
  const access = plan.patch.access;
  if (
    plan.deletions.some(isClientKeyNamePath) ||
    (isMap(access) && hasOwn(access, 'api-key-names'))
  ) {
    const names = sourceApiKeyNames(doc);
    const node = doc.getIn(clientKeyNamesPath, true);
    if (names && isAlias(node)) {
      doc.setIn(clientKeyNamesPath, doc.createNode(Object.fromEntries(names)));
    } else if (names && isYamlMap(node)) {
      const keys = [...names.keys()];
      node.items.forEach((pair, i) => {
        if (isAlias(pair.key)) pair.key = doc.createNode(keys[i]);
        else if (isScalar(pair.key)) pair.key.value = keys[i];
      });
    }
  }

  const ensureParents = (path: string[]) => {
    for (let length = 1; length < path.length; length += 1) {
      const parent = path.slice(0, length);
      if (!isYamlMap(doc.getIn(parent, true))) doc.setIn(parent, doc.createNode({}));
    }
  };
  const merge = (patch: Record<string, unknown>, parent: string[]) => {
    for (const [key, value] of Object.entries(patch)) {
      const path = [...parent, key];
      ensureParents(path);
      if (isMap(value)) {
        if (!isYamlMap(doc.getIn(path, true))) doc.setIn(path, doc.createNode({}));
        merge(value, path);
      } else {
        doc.setIn(path, doc.createNode(value));
      }
    }
  };
  merge(plan.patch, []);
  for (const path of plan.emptyMaps ?? []) {
    ensureParents(path);
    doc.setIn(path, doc.createNode({}));
  }
  for (const path of plan.deletions) {
    if (!doc.hasIn(path)) continue;
    doc.deleteIn(path);
    // Match the backend's empty-ancestor pruning, without deleting concurrent siblings.
    for (let length = path.length - 1; length > 0; length -= 1) {
      const parent = path.slice(0, length);
      const node = doc.getIn(parent, true);
      if (!isYamlMap(node) || node.items.length > 0) break;
      doc.deleteIn(parent);
    }
  }
  return serializeConfigHead(doc, first) + tail;
}

export function hasConfigPatchChanges(plan: ConfigPatchPlan): boolean {
  return (
    Object.keys(plan.patch).length > 0 ||
    plan.deletions.length > 0 ||
    Boolean(plan.emptyMaps?.length) ||
    Boolean(plan.replaceMaps?.length)
  );
}

export async function applyConfigPatch(
  plan: ConfigPatchPlan,
  connectionRevision: number,
  etag?: string | null
): Promise<void> {
  const checkConnection = () => {
    if (apiClient.getConnectionRevision() !== connectionRevision) {
      throw new Error('Connection changed while saving configuration');
    }
  };
  // Validate every path before performing any mutations, including for caller-built plans.
  const urls = plan.deletions.map(fieldUrl);
  const mapWrites = [
    ...(plan.emptyMaps ?? []).map((path) => ({ url: fieldUrl(path), value: {} })),
    ...(plan.replaceMaps ?? []).map(({ path, value }) => ({ url: fieldUrl(path), value })),
  ];
  // A whole-map write must not overwrite names added since the confirmation read.
  // Run it directly after any PATCH and carry the backend's new ETag across the two.
  const namesUrl = fieldUrl([...clientKeyNamesPath]);
  const namesWrite = mapWrites.find(({ url }) => url === namesUrl);
  const guardNames = namesWrite || urls.includes(namesUrl);
  const condition = () => {
    if (!etag || !/^"[^"\s]*"$/.test(etag)) throw new Error('Missing or invalid config ETag');
    return { headers: { 'If-Match': etag } };
  };
  checkConnection();
  if (Object.keys(plan.patch).length) {
    try {
      if (guardNames) {
        const response = await apiClient.patchRaw('/config', plan.patch, condition());
        etag = response.headers.etag;
      } else {
        await apiClient.patch('/config', plan.patch);
      }
    } finally {
      checkConnection();
    }
  }
  if (guardNames) {
    checkConnection();
    try {
      if (namesWrite) await apiClient.put(namesUrl, namesWrite.value, condition());
      else await apiClient.delete(namesUrl, condition());
    } finally {
      checkConnection();
    }
  }
  for (const { url, value } of mapWrites) {
    if (url === namesUrl) continue;
    checkConnection();
    try {
      await apiClient.put(url, value);
    } finally {
      checkConnection();
    }
  }
  for (const url of urls) {
    if (url === namesUrl) continue;
    checkConnection();
    try {
      await apiClient.delete(url);
    } catch (error: unknown) {
      if (!error || typeof error !== 'object' || !('status' in error) || error.status !== 404) {
        throw error;
      }
    } finally {
      checkConnection();
    }
  }
}
