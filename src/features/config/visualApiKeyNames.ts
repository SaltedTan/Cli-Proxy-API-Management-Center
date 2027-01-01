import { isAlias, isMap, isNode, isScalar, visit } from 'yaml';
import type { Pair, YAMLMap, parseDocument } from 'yaml';
import { ConfigDraftConflictError } from '@/services/api/configPatch';
import { clientKeyEntryMatches, clientKeyId } from '@/utils/clientKeyId';
import { clientKeyNamesPath as PATH, sourceApiKeyNames } from '@/services/api/configYaml';
import { prepareParents } from './visualYamlStructure';

type YamlDocument = ReturnType<typeof parseDocument>;

const KEY_ID = /^[a-f0-9]{16}$/;

const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

/** Dropping an anchor would leave aliases elsewhere in the document dangling. */
function assertNoAnchor(node: unknown) {
  if (!isNode(node)) return;
  visit(node, {
    Node: (_, child) => {
      if (!isAlias(child) && child.anchor) {
        throw new ConfigDraftConflictError(PATH, 'unsafe_yaml_structure');
      }
    },
  });
}

/** A string node taking over the comments, and for quoted strings the style, of `previous`. */
function replaceNode(doc: YamlDocument, previous: unknown, text: string) {
  assertNoAnchor(previous);
  const next = doc.createNode(text);
  if (isNode(previous)) {
    next.comment = previous.comment;
    next.commentBefore = previous.commentBefore;
    next.spaceBefore = previous.spaceBefore;
    if (
      isScalar(previous) &&
      isScalar(next) &&
      (previous.type === 'QUOTE_DOUBLE' || previous.type === 'QUOTE_SINGLE')
    ) {
      next.type = previous.type;
    }
  }
  return next;
}

/**
 * Applies only the entries that differ between `baseline` and `desired`, so names another
 * client changed meanwhile, and the formatting of unedited entries, survive. Must run
 * before the key list is rewritten: an entry may be keyed by an alias to a listed key.
 */
export function writeApiKeyNames(
  doc: YamlDocument,
  baseline: Record<string, string>,
  desired: Record<string, string>,
  originalKeys: readonly string[]
): void {
  const changed = Object.keys(desired).filter(
    (key) => !hasOwn(baseline, key) || baseline[key] !== desired[key]
  );
  const removedIds = Object.keys(baseline)
    .filter((key) => !hasOwn(desired, key))
    .map((key) => (KEY_ID.test(key) && !originalKeys.includes(key) ? key : clientKeyId(key)));
  if (!changed.length && !removedIds.length) return;

  sourceApiKeyNames(doc); // Validate the fresh server document before modifying any entries.
  prepareParents(doc, PATH, changed.length > 0);
  const node = doc.getIn(PATH, true);
  if (!isMap(node)) return;
  const map = node as YAMLMap;
  const textOf = (pair: Pair): string => {
    const key = isAlias(pair.key) ? pair.key.resolve(doc) : pair.key;
    return isScalar(key) ? (key.source ?? String(key.value)) : String(key);
  };

  for (const key of changed) {
    const matches = map.items.filter((pair) => clientKeyEntryMatches(textOf(pair), key));
    // Reuse the entry being replaced, full-key or not, to keep its place and comments.
    const kept = matches.find((pair) => textOf(pair) === key) ?? matches[0];
    if (!kept) {
      map.items.push(doc.createPair(key, desired[key]));
      continue;
    }
    if (textOf(kept) !== key) kept.key = replaceNode(doc, kept.key, key);
    kept.value = replaceNode(doc, kept.value, desired[key]);
    map.items = map.items.filter((pair) => pair === kept || !matches.includes(pair));
    matches.forEach((pair) => {
      if (pair === kept) return;
      assertNoAnchor(pair.key);
      assertNoAnchor(pair.value);
    });
  }

  map.items = map.items.filter((pair) => {
    const text = textOf(pair);
    if (hasOwn(desired, text) || !removedIds.some((id) => clientKeyEntryMatches(text, id))) {
      return true;
    }
    assertNoAnchor(pair.key);
    assertNoAnchor(pair.value);
    return false;
  });

  if (map.items.length > 0) return;
  doc.deleteIn(PATH);
  const access = doc.getIn(PATH.slice(0, 1), true);
  if (isMap(access) && access.items.length === 0) doc.deleteIn(PATH.slice(0, 1));
}
