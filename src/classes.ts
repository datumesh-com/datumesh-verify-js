/**
 * Classes (SPEC.md section 16, since spec-0.5.0): the class descriptor and its define-time
 * checks (16.1, 16.2), key normalisation (16.4, in normalisation.ts), object keys (16.5), describe
 * answers (16.8) and the define-time check of a function (2.5, the `define` vectors).
 *
 * Everything is synchronous and offline. Input is JSON text, UTF-8 bytes or a parsed value. A rule
 * break throws DatumeshError with its 10.2 code; a caller's misuse (a wrong argument type) throws
 * TypeError.
 */
import { DatumeshError, fail } from './errors.js';
import { has, isObject, memberPath, newObject, sortedKeys, toJson, type JsonObject, type JsonValue } from './json.js';
import { jcsBytes, jcsText } from './jcs.js';
import { sha256Hex } from './hash.js';
import { checkKeyNormalisation, isKeyRule } from './normalisation.js';
import { LIMITS, URL_RE, checkArgName, checkDate, checkDnsName, checkFunctionName, checkHex, checkInstant, checkName, checkNamespace, checkString, isDate, isInstant, isNumber, isHex, listedMeshOk, type TypeName } from './lexical.js';
import { canonUnit, structUnit } from './units.js';
import { validate } from './validate.js';
import { isUnrooted } from './licence.js';

/** The scalar types of a class key (16.1): the five of spec-0.5.0; `integer`, `year` and `month` are not keys. */
const KEY_TYPES: readonly string[] = ['boolean', 'date', 'instant', 'number', 'string'];
function isKeyType(t: unknown): t is TypeName {
  return typeof t === 'string' && KEY_TYPES.includes(t);
}

export { KEY_NORMALISATIONS, checkKeyNormalisation, type KeyNormalisation } from './normalisation.js';

/** The environment a class is defined in (the `env` of a `class` vector, SPEC 11). */
export interface ClassEnv {
  /** The namespace of the definer: a namespace defines classes under itself only (E_CLASS_OWNER). */
  definer?: string;
  /** Names of the `super_` methods the caller made for this class (16.3, the class layer, provisional); any other method
   * of the class as written whose name begins with `super_` is E_CLASS_MEMBER. */
  generated?: string[];
  /** Function descriptors known to define (JSON text, bytes or parsed), found by their hash. */
  functions: unknown[];
  /** Flattened class descriptors known to define (parents and interfaces), found by class hash. */
  classes: unknown[];
}

/** A defined class: the flattened descriptor's canonical text and the class hash. */
export interface ClassDefinition {
  /** Canonical bytes (6.2) of the flattened descriptor, as UTF-8 text. */
  flattened: string;
  /** SHA-256 of those bytes, lowercase hex. */
  classHash: string;
}

/** A decoded object key (16.5): the class name and its keys, each a typed scalar or a nested object. */
export interface DecodedObject {
  class: string;
  keys: { [name: string]: TypedScalar | DecodedObject };
}

/** A typed scalar of an object key (16.5): a boolean, date, instant, number or string key. */
export interface TypedScalar {
  type: 'boolean' | 'date' | 'instant' | 'number' | 'string';
  value: string | boolean;
}

/** Since spec-0.6.0 (16.8): a method's or a function's `tests`, the mesh's statement of the tests it holds for the hash. */
export interface DescribeTests {
  branches: number;
  count: number;
  counterexamples: number;
  covered: number;
}

/** Since spec-0.6.0 (16.8): a relayed function's `source`: the source's name, the mesh that relays it, and where it can take over. */
export interface DescribeSource {
  name: string;
  relayed_by: string;
  takeover: string;
}

/**
 * What `checkDescribe` found: the answer's kind (16.8). A class and an object answer are checked
 * as far as the held descriptors allow; since spec-0.6.0 a function answer (`kind` "function")
 * carries its `fn`, `fnHash`, and its `tests` and `source` when it has them (else null). Since
 * spec-0.6.1 a class or function answer carries its `publisher` (16.8), the host of its name, or null
 * when the answer has none.
 */
export type DescribeResult =
  | { kind: 'class'; publisher: string | null }
  | { kind: 'object' }
  | { kind: 'function'; fn: string; fnHash: string; publisher: string | null; tests: DescribeTests | null; source: DescribeSource | null; listed: boolean; mesh: string | null; lastSeen: string | null }
  | { kind: 'catalog'; host: string };

/**
 * Since spec-0.7.1 (16.8, 9.6): the listed checks of a function answer or a find result. `listed` is true for a name
 * this mesh lists from another mesh (`mesh` is its origin, `lastSeen` the date the listing was last seen); for a
 * name it holds, `listed` is false and `mesh` and `lastSeen` are null.
 */
export interface ListedResult {
  listed: boolean;
  mesh: string | null;
  lastSeen: string | null;
}

/**
 * Since spec-0.7.1 (16.8, S2): the members a describe answer of kind class or function, or a find result, defines (any
 * kind's). A member of such an answer outside this set is ignored; the set is checked by the exact shape of each kind.
 */
const DESCRIBE_DEFINED: readonly string[] = ['args', 'call', 'class', 'class_hash', 'descriptor', 'description', 'domains', 'extensions', 'facets', 'fn', 'fn_hash', 'host', 'kind', 'last_seen', 'listed', 'mesh', 'methods', 'object', 'object_id', 'publisher', 'resolved', 'returns', 'rule', 'same_as', 'short_id', 'source', 'tests'];

/** Since spec-0.7.1 (S2): the answer with the members outside DESCRIBE_DEFINED set aside (a class or function answer). */
function definedMembers(a: JsonObject): JsonObject {
  const out = newObject();
  for (const k of sortedKeys(a)) if (DESCRIBE_DEFINED.includes(k)) out[k] = a[k];
  return out;
}

/**
 * Since spec-0.7.1 (16.8, 9.6, S2): the listed checks, on a function answer or a find result of the name `name`. Absent
 * `listed`, `mesh` and `last_seen` are absent together; present, `listed` is true, and `mesh`, `publisher` and
 * `last_seen` are all there: `mesh` is the origin of the name's host (or a loopback origin, unrooted), and `last_seen`
 * a date (3.2). Every failure is E_DESCRIBE.
 */
function checkListed(a: JsonObject, name: unknown, path: string): ListedResult {
  if (!has(a, 'listed')) {
    if (has(a, 'mesh') || has(a, 'last_seen')) fail('E_DESCRIBE', 'mesh and last_seen are given with listed only', path);
    return { listed: false, mesh: null, lastSeen: null };
  }
  if (a.listed !== true) fail('E_DESCRIBE', 'listed is true when present', memberPath(path, 'listed'));
  for (const k of ['mesh', 'publisher', 'last_seen']) if (!has(a, k)) fail('E_DESCRIBE', `a listed result carries ${k}`, path);
  if (!listedMeshOk(a.mesh, name)) fail('E_DESCRIBE', "mesh is the origin of the listed name's host, https://<host>, or a loopback origin for an unrooted host", memberPath(path, 'mesh'));
  if (typeof a.last_seen !== 'string' || !isDate(a.last_seen)) fail('E_DESCRIBE', 'last_seen is a date, YYYY-MM-DD', memberPath(path, 'last_seen'));
  return { listed: true, mesh: a.mesh as string, lastSeen: a.last_seen };
}

/** Since the classes round (16.8, C2, D121): a facet of a catalogue entry, the facets it holds: each key a list of names. */
const FACETS: readonly string[] = ['domain', 'frequency', 'measure', 'region', 'thing'];

/** The describe check's integer rule (5.5): a JSON number written 0 or [1-9][0-9]* (the text decides when there is one). */
function integerMember(o: JsonObject, k: string, numbers: Map<string, string>, path: string): number {
  const v = o[k];
  const text = numbers.get(memberPath(path, k));
  const ok = typeof v === 'number' && (text !== undefined ? /^(0|[1-9][0-9]*)$/.test(text) : Number.isSafeInteger(v) && !Object.is(v, -0)) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
  if (!ok) fail('E_DESCRIBE', `${k} is a non-negative integer (5.5)`, memberPath(path, k));
  return v as number;
}

/** Since the classes round (16.8, C2): `facets`, an object of at most the five facet keys, each 1 to 8 names of at most 32 bytes, ascending and unique; not empty. */
function checkFacets(f: JsonValue, path: string): void {
  if (!isObject(f) || sortedKeys(f).length === 0) fail('E_DESCRIBE', 'facets is a non-empty object', path);
  for (const key of sortedKeys(f)) {
    const p = memberPath(path, key);
    if (!FACETS.includes(key)) fail('E_DESCRIBE', `facet ${JSON.stringify(key)} is not one of ${FACETS.join(', ')}`, p);
    const values = f[key];
    if (!Array.isArray(values) || values.length < 1 || values.length > 8) fail('E_DESCRIBE', 'a facet is a list of 1 to 8 names', p);
    for (const v of values) {
      if (typeof v !== 'string') fail('E_DESCRIBE', 'a facet value is a string', p);
      try {
        checkName(v, p);
      } catch (e) {
        if (e instanceof DatumeshError) fail('E_DESCRIBE', e.detail, p);
        throw e;
      }
      if (new TextEncoder().encode(v).length > 32) fail('E_DESCRIBE', 'a facet value is at most 32 bytes', p);
    }
    const vs = values as string[];
    if (!vs.every((x, i) => i === 0 || vs[i - 1] < x)) fail('E_DESCRIBE', "a facet's values are ascending and unique", p);
  }
}

/** Since the classes round (K9, 16.8): `extensions`, the functions that extend the object's class: ascending by fn and unique, each {fn, fn_hash, publisher}; at least one. */
function checkExtensions(ext: JsonValue, path: string): void {
  if (!Array.isArray(ext) || ext.length === 0) fail('E_DESCRIBE', 'extensions is a non-empty array of extensions', path);
  const names: string[] = [];
  ext.forEach((e, i) => {
    const p = `${path}[${i}]`;
    if (!isObject(e)) fail('E_DESCRIBE', 'an extension is an object', p);
    hasExactly(e, ['fn', 'fn_hash', 'publisher'], [], 'an extension');
    if (typeof e.fn !== 'string') fail('E_DESCRIBE', 'fn is a function name', memberPath(p, 'fn'));
    checkFunctionName(e.fn, memberPath(p, 'fn'));
    if (!isLowerHex64(e.fn_hash)) fail('E_DESCRIBE', 'fn_hash is 64 lowercase hex digits', memberPath(p, 'fn_hash'));
    checkPublisher(e, e.fn, p);
    names.push(e.fn);
  });
  if (!names.every((x, i) => i === 0 || names[i - 1] < x)) fail('E_DESCRIBE', 'extensions is ascending by fn, and unique', path);
}

/** Since the classes round (K8, 16.8): `resolved` of an object answer, the call of the object and its one lookup resolution, whose `to` is the object's key encoding. */
function checkResolvedAnswer(r: JsonValue, a: JsonObject, obj: JsonObject): void {
  if (!isObject(r)) fail('E_DESCRIBE', 'resolved is an object', '$.resolved');
  hasExactly(r, ['call', 'resolutions'], [], 'resolved');
  if (typeof r.call !== 'string') fail('E_DESCRIBE', 'resolved.call is a string', '$.resolved.call');
  if (r.call !== a.call) fail('E_DESCRIBE', "resolved.call is the object's call", '$.resolved.call');
  const res = r.resolutions;
  if (!Array.isArray(res) || res.length !== 1) fail('E_DESCRIBE', 'resolutions holds the lookup resolution only', '$.resolved.resolutions');
  const x = res[0];
  const p = '$.resolved.resolutions[0]';
  if (!isObject(x)) fail('E_DESCRIBE', 'a resolution is an object', p);
  hasExactly(x, ['asof', 'from', 'kind', 'to'], [], 'a resolution');
  for (const k of ['from', 'kind', 'to']) if (typeof x[k] !== 'string') fail('E_DESCRIBE', `${k} is a string`, memberPath(p, k));
  if (x.kind !== 'lookup') fail('E_DESCRIBE', 'the resolution is a lookup', memberPath(p, 'kind'));
  if (typeof x.asof !== 'string' || !isInstant(x.asof)) fail('E_DESCRIBE', 'asof is an instant', memberPath(p, 'asof'));
  const d = parseObjectKey(x.to as string);
  const dk = d.keys as unknown as JsonObject;
  const ok = obj.keys as JsonObject;
  const same =
    d.class === obj.class &&
    sortedKeys(dk).join() === sortedKeys(ok).join() &&
    sortedKeys(dk).every((k) => {
      const sc = ok[k] as JsonObject;
      const dv = dk[k] as unknown as DecodedObject | TypedScalar;
      if ('class' in dv) return formatObjectKey(dv) === sc.value;
      return dv.type === sc.type && dv.value === sc.value;
    });
  if (!same) fail('E_DESCRIBE', "the lookup's to is the key encoding of the object", memberPath(p, 'to'));
}

/** Since the classes round (C7, D122): the catalogue root: its host, its rule's URL, and the domains by subjects (descending), then by name. */
function checkCatalogAnswer(a: JsonObject, numbers: Map<string, string>): DescribeResult {
  hasExactly(a, ['kind', 'domains', 'host', 'rule'], [], 'a catalog answer');
  if (typeof a.host !== 'string') fail('E_DESCRIBE', 'host is a DNS name', '$.host');
  checkDnsName(a.host, '$.host');
  if (typeof a.rule !== 'string' || a.rule !== `https://${a.host}/catalog/rule`) fail('E_DESCRIBE', 'rule is the https url of /catalog/rule on this host', '$.rule');
  if (!Array.isArray(a.domains)) fail('E_DESCRIBE', 'domains is an array', '$.domains');
  let last: [number, string] | null = null;
  (a.domains as JsonValue[]).forEach((dv, i) => {
    const p = `$.domains[${i}]`;
    if (!isObject(dv)) fail('E_DESCRIBE', 'a domain is an object', p);
    hasExactly(dv, ['domain', 'label', 'names', 'subjects', 'top'], [], 'a domain');
    if (typeof dv.domain !== 'string') fail('E_DESCRIBE', 'domain is a name', memberPath(p, 'domain'));
    checkName(dv.domain, memberPath(p, 'domain'));
    if (typeof dv.label !== 'string') fail('E_DESCRIBE', 'label is a string', memberPath(p, 'label'));
    integerMember(dv, 'names', numbers, p);
    const subjects = integerMember(dv, 'subjects', numbers, p);
    if (!Array.isArray(dv.top) || dv.top.length < 1 || dv.top.length > 5) fail('E_DESCRIBE', 'top is a list of 1 to 5 subjects', memberPath(p, 'top'));
    (dv.top as JsonValue[]).forEach((t, j) => {
      const tp = `${memberPath(p, 'top')}[${j}]`;
      if (!isObject(t)) fail('E_DESCRIBE', 'a top subject is an object', tp);
      hasExactly(t, ['label', 'source', 'subject'], [], 'a top subject');
      if (typeof t.label !== 'string') fail('E_DESCRIBE', 'label is a string', memberPath(tp, 'label'));
      if (typeof t.subject !== 'string') fail('E_DESCRIBE', 'subject is a key encoding', memberPath(tp, 'subject'));
      parseObjectKey(t.subject);
      if (typeof t.source !== 'string') fail('E_DESCRIBE', 'source is a full name', memberPath(tp, 'source'));
      checkFunctionName(t.source, memberPath(tp, 'source'));
    });
    const key: [number, string] = [-subjects, dv.domain];
    if (last !== null && !(last[0] < key[0] || (last[0] === key[0] && last[1] < key[1]))) fail('E_DESCRIBE', 'domains by subjects, descending, then by name', p);
    last = key;
  });
  return { kind: 'catalog', host: a.host };
}

/**
 * Since the classes round (C2, 9.6): a find result. Its facets, publisher and source are checked as
 * a describe answer's are (E_DESCRIBE); its other members are the mesh's. Since spec-0.7.1 its listed checks
 * (`listed`, `mesh`, `publisher`, `last_seen`) are checked and returned. Throws DatumeshError:
 * the parse codes for text that is not strict JSON, E_DESCRIBE otherwise.
 */
export function checkFindResult(result: unknown): ListedResult {
  const numbers = new Map<string, string>();
  const a = toJson(result as JsonValue, numbers);
  try {
    if (!isObject(a)) fail('E_DESCRIBE', 'a find result is an object', '$');
    if (has(a, 'facets')) checkFacets(a.facets as JsonValue, '$.facets');
    if (has(a, 'publisher')) {
      if (typeof a.fn !== 'string') fail('E_DESCRIBE', 'a publisher needs its fn', '$.publisher');
      checkPublisher(a, a.fn, '$');
    }
    if (has(a, 'source')) checkSource(a.source as JsonValue, '$.source');
    // Since spec-0.7.1 (9.6, 16.8): a listed result, its listed checks on the name it names.
    return checkListed(a, a.fn, '$');
  } catch (e) {
    if (e instanceof DatumeshError && e.code !== 'E_DESCRIBE') fail('E_DESCRIBE', e.detail, e.path);
    throw e;
  }
}

// ---------------------------------------------------------------- helpers

const sha256 = (b: Uint8Array): string => sha256Hex(b);
const jcsOf = (v: JsonValue): string => jcsText(v);
const isLowerHex64 = (s: unknown): s is string => typeof s === 'string' && isHex(s, 64);

/** The namespace of a full name: everything before its last `/` (2.3). */
function namespaceOf(name: string): string {
  return name.slice(0, name.lastIndexOf('/'));
}

/** The lowercase class or function name check that 16.5 folds into E_KEY_ENCODING. */
function encodingFailure(detail: string): never {
  fail('E_KEY_ENCODING', detail, '$');
}

/** A scalar's canonical form (3.1, 3.2, 3.3, 3.5) for an object key; any failure is E_KEY_ENCODING. */
function checkKeyScalar(type: string, value: unknown): void {
  if (type === 'boolean') {
    if (typeof value !== 'boolean') encodingFailure('a boolean key is true or false');
    return;
  }
  if (typeof value !== 'string') encodingFailure(`a ${type} key is a string of its lexical form`);
  if (type === 'number') {
    if (!isNumber(value)) encodingFailure(`not a number in its lexical form: ${JSON.stringify(value)}`);
  } else if (type === 'date') {
    if (!isDate(value)) encodingFailure(`not a date: ${JSON.stringify(value)}`);
  } else if (type === 'instant') {
    if (!isInstant(value)) encodingFailure(`not an instant: ${JSON.stringify(value)}`);
  } else if (type === 'string') {
    try {
      checkString(value, '$');
    } catch (e) {
      if (e instanceof DatumeshError) encodingFailure(`not a string: ${e.detail}`);
      throw e;
    }
  } else encodingFailure(`a ${type} is not an object key type`);
}

// ---------------------------------------------------------------- class descriptors: structure (E_SCHEMA)

const CLASS_MEMBERS = ['extent', 'final', 'implements', 'inverse', 'keys', 'lookup', 'maps', 'methods', 'open', 'order', 'parent', 'steward'] as const;
const CLASS_REQUIRED = ['keys', 'methods', 'order', 'steward'] as const;

function structMembers(o: JsonObject, required: readonly string[], optional: readonly string[], path: string): void {
  for (const n of [...new Set([...Object.keys(o), ...required])].sort()) {
    if (!has(o, n)) fail('E_SCHEMA', `missing member ${JSON.stringify(n)}`, path);
    if (!required.includes(n) && !optional.includes(n)) fail('E_SCHEMA', `unexpected member ${JSON.stringify(n)}`, path);
  }
}

function structStringArray(v: JsonValue, path: string, nonEmpty: boolean): void {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) fail('E_SCHEMA', 'expected an array of strings', path);
  if (nonEmpty && v.length === 0) fail('E_SCHEMA', 'an optional member is absent rather than empty', path);
}

function structObject(v: JsonValue, path: string, required: readonly string[], optional: readonly string[]): JsonObject {
  if (!isObject(v)) fail('E_SCHEMA', 'expected an object', path);
  structMembers(v, required, optional, path);
  return v;
}

/** SPEC 16.1, the structure over the whole descriptor (E_SCHEMA), before any canonical rule. */
function structClass(d: JsonValue): JsonObject {
  const o = structObject(d, '$', CLASS_REQUIRED, CLASS_MEMBERS.filter((m) => !(CLASS_REQUIRED as readonly string[]).includes(m)));
  const keys = o.keys;
  if (!isObject(keys)) fail('E_SCHEMA', 'keys is an object', '$.keys');
  for (const k of sortedKeys(keys)) {
    const p = memberPath('$.keys', k);
    const decl = keys[k];
    if (!isObject(decl)) fail('E_SCHEMA', 'a key declaration is an object', p);
    if (has(decl, 'class')) {
      structMembers(decl, ['class'], [], p);
      if (typeof decl.class !== 'string') fail('E_SCHEMA', 'class is a string', memberPath(p, 'class'));
    } else {
      structMembers(decl, ['type'], ['key_normalisation', 'unit'], p);
      if (typeof decl.type !== 'string') fail('E_SCHEMA', 'type is a string', memberPath(p, 'type'));
      if (has(decl, 'unit')) structUnit(decl.unit, memberPath(p, 'unit'));
      if (has(decl, 'key_normalisation') && typeof decl.key_normalisation !== 'string') fail('E_SCHEMA', 'key_normalisation is a string', memberPath(p, 'key_normalisation'));
    }
  }
  structStringArray(o.order, '$.order', false);
  const methods = o.methods;
  if (!isObject(methods)) fail('E_SCHEMA', 'methods is an object', '$.methods');
  for (const m of sortedKeys(methods)) if (typeof methods[m] !== 'string') fail('E_SCHEMA', 'a method is a function hash', memberPath('$.methods', m));
  structObject(o.steward, '$.steward', ['namespace', 'process'], []);
  const s = o.steward as JsonObject;
  if (typeof s.namespace !== 'string' || typeof s.process !== 'string') fail('E_SCHEMA', 'steward has a namespace and a process', '$.steward');
  if (has(o, 'parent') && typeof o.parent !== 'string') fail('E_SCHEMA', 'parent is a class hash', '$.parent');
  if (has(o, 'final') && o.final !== true) fail('E_SCHEMA', 'final is true when present', '$.final');
  if (has(o, 'open')) structStringArray(o.open, '$.open', true);
  if (has(o, 'maps')) structStringArray(o.maps, '$.maps', true);
  if (has(o, 'inverse')) structStringArray(o.inverse, '$.inverse', true);
  if (has(o, 'implements')) structStringArray(o.implements, '$.implements', true);
  if (has(o, 'lookup') && typeof o.lookup !== 'string') fail('E_SCHEMA', 'lookup is a method name', '$.lookup');
  if (has(o, 'extent')) {
    const e = structObject(o.extent, '$.extent', [], ['exists', 'keys', 'from']);
    if (sortedKeys(e).length === 0) fail('E_SCHEMA', 'an optional member is absent rather than empty', '$.extent');
    for (const k of sortedKeys(e)) {
      if (k === 'from') structStringArray(e[k], '$.extent.from', true); // the class layer (16.1, provisional)
      else if (typeof e[k] !== 'string') fail('E_SCHEMA', 'an extent function is a hash', memberPath('$.extent', k));
    }
  }
  return o;
}

// ---------------------------------------------------------------- class descriptors: the 16.1 member rules

/** A URL of an unrooted or rooted host's change process: an https URL by the licence rule of 8.1. */
function checkStewardProcess(v: string, path: string): void {
  if (!URL_RE.test(v) || v.length > LIMITS.licence_url) fail('E_CLASS_MEMBER', 'steward.process is an https URL', path);
}

/** A key of a class: a scalar key (type, unit for number, key_normalisation for string) or a class-typed key. */
function checkKeyDecl(decl: JsonObject, path: string): void {
  if (has(decl, 'class')) {
    checkFunctionName(decl.class as string, memberPath(path, 'class'));
    return;
  }
  const t = decl.type as string;
  if (!isKeyType(t)) fail('E_CANON_TYPE', `a key is a scalar type but blob: ${JSON.stringify(t)}`, memberPath(path, 'type'));
  if (t === 'number') {
    if (!has(decl, 'unit')) fail('E_CANON_UNIT', 'a number key declares its unit', path);
    canonUnit(decl.unit as JsonValue, {}, memberPath(path, 'unit'));
  } else if (has(decl, 'unit')) {
    fail('E_CANON_UNIT', 'only a number key has a unit', memberPath(path, 'unit'));
  }
  if (t === 'string') {
    // label_fold is a label's rule (K8, 16.4): a class key is never folded, so it is no key's rule (E_CLASS_MEMBER).
    if (!has(decl, 'key_normalisation') || !isKeyRule(decl.key_normalisation, true) || decl.key_normalisation === 'label_fold') {
      fail('E_CLASS_MEMBER', 'a string key declares one of the rules of 16.4 as key_normalisation', path);
    }
  } else if (has(decl, 'key_normalisation')) {
    fail('E_CLASS_MEMBER', 'only a string key has a key_normalisation', memberPath(path, 'key_normalisation'));
  }
}

/**
 * SPEC 16.1: the members' canonical rules, in the check order given there. Structure is checked
 * before (structClass). Parents, methods' functions and the interfaces are 16.2's, not here.
 */
function checkClassMembers(o: JsonObject): void {
  const keys = o.keys as JsonObject;
  if (Object.keys(keys).length > 32) fail('E_CANON_LIMIT', 'more than 32 keys', '$.keys');
  for (const k of sortedKeys(keys)) {
    const p = memberPath('$.keys', k);
    checkArgName(k, p);
    checkKeyDecl(keys[k] as JsonObject, p);
  }
  const order = o.order as string[];
  const keyNames = Object.keys(keys);
  if (order.length !== keyNames.length || new Set(order).size !== order.length || order.some((n) => !has(keys, n))) {
    fail('E_CANON_SET', 'order lists every key exactly once', '$.order');
  }
  const methods = o.methods as JsonObject;
  for (const m of sortedKeys(methods)) {
    const p = memberPath('$.methods', m);
    checkName(m, p);
    checkHex(methods[m] as string, 64, p);
  }
  const steward = o.steward as JsonObject;
  checkNamespace(steward.namespace as string, '$.steward.namespace');
  checkStewardProcess(steward.process as string, '$.steward.process');
  if (has(o, 'parent')) checkHex(o.parent as string, 64, '$.parent');
  if (has(o, 'open')) {
    const open = o.open as string[];
    if (!open.every((x, i) => i === 0 || open[i - 1] < x)) fail('E_CANON_SET', 'open is ascending and unique', '$.open');
    if (!has(o, 'final')) fail('E_CLASS_MEMBER', 'open is for a final class', '$.open');
    for (const m of open) if (!has(methods, m)) fail('E_CLASS_MEMBER', `open names no method: ${JSON.stringify(m)}`, '$.open');
  }
  if (has(o, 'maps')) {
    const maps = o.maps as string[];
    for (const [i, u] of maps.entries()) {
      if (!/^[a-z][a-z0-9+.-]*:[\x21-\x7e]*$/.test(u) || u.length > LIMITS.licence_url) fail('E_CLASS_MEMBER', 'maps holds URIs: a scheme and printable ASCII, at most 512 characters', `$.maps[${i}]`);
    }
    if (!maps.every((x, i) => i === 0 || maps[i - 1] < x)) fail('E_CANON_SET', 'maps is ascending and unique', '$.maps');
  }
  if (has(o, 'inverse')) {
    const inv = o.inverse as string[];
    if (!inv.every((x, i) => i === 0 || inv[i - 1] < x)) fail('E_CANON_SET', 'inverse is ascending and unique', '$.inverse');
    for (const a of inv) {
      checkName(a, '$.inverse');
      if (!has(methods, `by_${a}`)) fail('E_CLASS_MEMBER', `inverse ${a} needs the method by_${a}`, '$.inverse');
    }
  }
  if (has(o, 'lookup') && !has(methods, o.lookup as string)) fail('E_CLASS_MEMBER', 'lookup names a method of the class', '$.lookup');
  if (has(o, 'extent')) {
    const e = o.extent as JsonObject;
    for (const k of sortedKeys(e)) if (k !== 'from') checkHex(e[k] as string, 64, memberPath('$.extent', k));
    if (has(e, 'from')) {
      // The class layer (16.1, provisional): names of the class's methods, ascending and unique.
      const from = e.from as string[];
      for (const m of from) checkName(m, '$.extent.from');
      if (!from.every((x, i) => i === 0 || from[i - 1] < x)) fail('E_CANON_SET', 'extent.from is ascending and unique', '$.extent.from');
      if (has(e, 'keys')) fail('E_CLASS_MEMBER', 'from and keys are two lists of the same objects', '$.extent.from');
      // A class with a parent may name an inherited method, which its own source does not have: define looks at the flattened ones.
      if (!has(o, 'parent')) for (const m of from) if (!has(methods, m)) fail('E_CLASS_MEMBER', `from names a method of the class: ${m}`, '$.extent.from');
    }
  }
  if (has(o, 'implements')) {
    const impl = o.implements as string[];
    for (const h of impl) checkHex(h, 64, '$.implements');
    if (!impl.every((x, i) => i === 0 || impl[i - 1] < x)) fail('E_CANON_SET', 'implements is ascending and unique', '$.implements');
  }
}

/** Structure and the 16.1 member rules of a flattened or written descriptor (no env). */
function checkClassDescriptor(v: JsonValue): JsonObject {
  const o = structClass(v);
  checkClassMembers(o);
  return o;
}

// ---------------------------------------------------------------- env indexes

/** Function descriptors of an env by their hash; a descriptor that is not valid has no hash here. */
function indexFunctions(list: unknown[]): Map<string, JsonObject> {
  const m = new Map<string, JsonObject>();
  for (const f of list) {
    let v: JsonValue;
    try {
      v = toJson(f);
      validate(v, 'function');
    } catch (e) {
      if (e instanceof DatumeshError) continue;
      throw e;
    }
    m.set(sha256(jcsBytes(v)), v as JsonObject);
  }
  return m;
}

/** Flattened class descriptors of an env by their class hash; an invalid one is left out. */
function indexClasses(list: unknown[]): Map<string, JsonObject> {
  const m = new Map<string, JsonObject>();
  for (const c of list) {
    let v: JsonValue;
    try {
      v = toJson(c);
      checkClassDescriptor(v);
    } catch (e) {
      if (e instanceof DatumeshError) continue;
      throw e;
    }
    m.set(sha256(jcsBytes(v)), v as JsonObject);
  }
  return m;
}

// ---------------------------------------------------------------- 16.2 define

/** Compare two JSON values by their canonical form. */
const same = (a: JsonValue | undefined, b: JsonValue | undefined): boolean => (a === undefined || b === undefined ? a === b : jcsOf(a) === jcsOf(b));

/** The keys a method of a class takes: the class keys, or the parent's for a method the parent had (16.2). */
function keyCount(name: string, parent: JsonObject | null, flat: JsonObject): number {
  return parent && has(parent.methods as JsonObject, name) ? (parent.order as string[]).length : (flat.order as string[]).length;
}

/** Whether a function's first arguments are the class keys in class order, with each key's declaration (16.2 step 6). */
function takesKeys(fn: JsonObject, flat: JsonObject, count: number, exact: boolean, what: string, rules: boolean, code: 'E_CLASS_METHOD' | 'E_CLASS_MEMBER' = 'E_CLASS_METHOD'): void {
  function bad(detail: string): never {
    return fail(code, detail, '$');
  }
  const sig = fn.signature as JsonObject;
  const args = sig.args as JsonObject;
  const order = sig.order as string[] | undefined;
  if (!order) bad(`${what} has no order`);
  const keys = flat.keys as JsonObject;
  const classOrder = flat.order as string[];
  if (order.length < count || (exact && order.length !== count) || Object.keys(args).length < count) bad(`${what} does not take the class keys`);
  for (let i = 0; i < count; i++) {
    const k = classOrder[i];
    if (order[i] !== k) bad(`${what} takes the class keys in class order`);
    const decl = keys[k] as JsonObject;
    const arg = has(args, k) ? (args[k] as JsonObject) : null;
    if (!arg) bad(`${what} takes the key ${k}`);
    if (has(decl, 'class')) {
      if (arg.type !== 'string' || !same(arg.classes, [decl.class as string]) || has(arg, 'key_normalisation')) bad(`${what}: key ${k} is an object key of ${decl.class as string}`);
    } else {
      if (arg.type !== decl.type) bad(`${what}: key ${k} has the key's type`);
      if (decl.type === 'number' && !same(arg.unit, decl.unit)) bad(`${what}: key ${k} has the key's unit`);
      if (rules && decl.type === 'string' && ((arg.key_normalisation as string | undefined) ?? 'none') !== (decl.key_normalisation as string)) {
        bad(`${what}: key ${k} carries the key's normalisation`);
      }
    }
  }
}

/** The lookup method (16.1, 16.2 step 6): exactly one string argument label, returning a key of this class. */
function checkLookup(fn: JsonObject, name: string): void {
  const sig = fn.signature as JsonObject;
  const args = sig.args as JsonObject;
  const ok =
    sortedKeys(args).join() === 'label' &&
    same(sig.order as JsonValue, ['label']) &&
    isObject(args.label) &&
    (args.label as JsonObject).type === 'string' &&
    (args.label as JsonObject).valid === false &&
    !has(args.label as JsonObject, 'classes') &&
    isObject(sig.returns) &&
    sortedKeys(sig.returns as JsonObject).join() === 'classes,type' &&
    (sig.returns as JsonObject).type === 'string' &&
    same((sig.returns as JsonObject).classes, [name]);
  if (!ok) fail('E_CLASS_MEMBER', 'lookup takes exactly one string argument label and returns a key of this class', '$.lookup');
}

/** A returned key of the named classes (16.2 step 6, same_as and by_<attribute>). */
function returnsKeyOf(fn: JsonObject, classes: JsonValue | null): boolean {
  const r = (fn.signature as JsonObject).returns;
  if (!isObject(r) || r.type !== 'string' || !has(r, 'classes')) return false;
  if (classes === null) return true;
  return same(r.classes, classes);
}

/** The prefix of the method names reserved for the methods define makes for `super` (16.3, the class layer). */
const RESERVED_PREFIX = 'super_';

/**
 * Define a class (16.2): check `descriptor` (the author's JSON text, bytes or parsed object) under
 * the class `name`, flatten it onto its parent from `env.classes`, check methods against
 * `env.functions`, and return the flattened descriptor and class hash. Throws DatumeshError with
 * the first failure in 16.1/16.2 check order.
 */
export function defineClass(descriptor: unknown, name: string, env: ClassEnv): ClassDefinition {
  if (typeof name !== 'string') throw new TypeError('defineClass(descriptor, name, env): name is a string');
  if (!env || typeof env !== 'object' || (env.definer !== undefined && typeof env.definer !== 'string') || !Array.isArray(env.functions) || !Array.isArray(env.classes)) {
    throw new TypeError('defineClass(descriptor, name, env): env is {definer?, functions, classes, generated?}');
  }
  const written = toJson(descriptor);
  // 1. The name (2.3), then the owner (E_CLASS_OWNER: the definer's namespace is the class's).
  checkFunctionName(name, '$name');
  if (env.definer !== undefined && !name.startsWith(`${env.definer}/`)) fail('E_CLASS_OWNER', `${env.definer} defines classes under itself only, not ${name}`, '$name');
  // 2. The descriptor as written (16.1).
  const own = checkClassDescriptor(written);
  const made = new Set(env.generated ?? []);
  for (const m of sortedKeys(own.methods as JsonObject)) {
    if (m.startsWith(RESERVED_PREFIX) && !made.has(m)) fail('E_CLASS_MEMBER', `${m}: names beginning with super_ are reserved for the methods define makes (16.3)`, memberPath('$.methods', m));
  }
  const fns = indexFunctions(env.functions);
  const classes = indexClasses(env.classes);
  // 3. The parent: known, no key redeclared; flatten.
  let parent: JsonObject | null = null;
  let flat: JsonObject;
  if (has(own, 'parent')) {
    parent = classes.get(own.parent as string) ?? null;
    if (!parent) fail('E_CLASS_PARENT', 'the parent class descriptor is not known to define', '$.parent');
    for (const k of Object.keys(own.keys as JsonObject)) {
      if (has(parent.keys as JsonObject, k)) fail('E_CLASS_INHERIT', `key ${k} is inherited, not declared again`, '$.keys');
    }
    // 4. Overrides: a method of a final parent not listed in its open is not overridden; an override
    // keeps the signature of the method it overrides.
    const ownMethods = own.methods as JsonObject;
    const parentMethods = parent.methods as JsonObject;
    for (const m of sortedKeys(ownMethods)) {
      if (!has(parentMethods, m) || parentMethods[m] === ownMethods[m]) continue;
      if (parent.final === true && !((parent.open as string[] | undefined) ?? []).includes(m)) fail('E_CLASS_FINAL', `${m} is final in the parent`, `$.methods.${m}`);
      const a = fns.get(parentMethods[m] as string);
      const b = fns.get(ownMethods[m] as string);
      if (a && b && (!same((a.signature as JsonObject).args, (b.signature as JsonObject).args) || !same((a.signature as JsonObject).returns, (b.signature as JsonObject).returns) || !same((a.signature as JsonObject).order, (b.signature as JsonObject).order))) {
        fail('E_CLASS_OVERRIDE', `${m} keeps the signature of the method it overrides`, `$.methods.${m}`);
      }
    }
    flat = flatten(own, parent);
  } else {
    flat = own;
  }
  // 5. The flattened descriptor, as a class descriptor again.
  checkClassMembers(flat);
  // 6. Methods, in JCS order of names.
  const methods = flat.methods as JsonObject;
  const inverse = (flat.inverse as string[] | undefined) ?? [];
  for (const m of sortedKeys(methods)) {
    const fn = fns.get(methods[m] as string);
    if (!fn) fail('E_CLASS_METHOD', `no function descriptor for method ${m}`, `$.methods.${m}`);
    if (has(flat, 'lookup') && flat.lookup === m) {
      checkLookup(fn, name);
      continue;
    }
    takesKeys(fn, flat, keyCount(m, parent, flat), false, `method ${m}`, true);
    if (m === 'same_as' && !returnsKeyOf(fn, null)) fail('E_CLASS_METHOD', 'same_as returns a key of another class', `$.methods.${m}`);
    if (m === 'same_as' && returnsKeyOf(fn, [name])) fail('E_CLASS_METHOD', 'same_as returns a key of another class, not this one', `$.methods.${m}`);
    if (m.startsWith('by_') && inverse.includes(m.slice(3)) && !returnsKeyOf(fn, [name])) fail('E_CLASS_METHOD', `${m} returns a key of this class`, `$.methods.${m}`);
  }
  // 7. Extent: functions taking exactly the class keys and returning a boolean.
  if (has(flat, 'extent')) {
    const e = flat.extent as JsonObject;
    for (const m of (e.from as string[] | undefined) ?? []) {
      // The class layer (16.1): the methods its list is made from are stored, take exactly the class keys, and are no lookup.
      const fn = fns.get(methods[m] as string);
      if (!fn || (has(flat, 'lookup') && flat.lookup === m)) fail('E_CLASS_MEMBER', `extent.from: ${m} is a method of the class that is not the lookup`, '$.extent.from');
      if ((fn.code as JsonObject).lang !== 'stored') fail('E_CLASS_MEMBER', `extent.from: ${m} is not a stored method`, '$.extent.from');
      takesKeys(fn, flat, (flat.order as string[]).length, true, `extent.from ${m}`, true, 'E_CLASS_MEMBER');
    }
    for (const k of sortedKeys(e)) {
      if (k === 'from') continue;
      const fn = fns.get(e[k] as string);
      if (!fn) fail('E_CLASS_MEMBER', `no function descriptor for extent.${k}`, `$.extent.${k}`);
      takesKeys(fn, flat, (flat.order as string[]).length, true, `extent.${k}`, false, 'E_CLASS_MEMBER');
      if ((fn.signature as JsonObject).returns !== 'boolean') fail('E_CLASS_MEMBER', `extent.${k} returns a boolean`, `$.extent.${k}`);
    }
  }
  // 8. Interfaces: keyless classes whose methods the class has, with the same signature once the keys are taken away.
  for (const h of (flat.implements as string[] | undefined) ?? []) {
    const iface = classes.get(h);
    if (!iface || sortedKeys(iface.keys as JsonObject).length !== 0) fail('E_CLASS_INTERFACE', 'implements names a keyless class the define knows', '$.implements');
    const imethods = iface.methods as JsonObject;
    for (const im of sortedKeys(imethods)) {
      if (!has(methods, im)) fail('E_CLASS_INTERFACE', `the class has the interface method ${im}`, '$.implements');
      const want = fns.get(imethods[im] as string);
      const got = fns.get(methods[im] as string);
      if (!want || !got) fail('E_CLASS_INTERFACE', `no function descriptor for ${im}`, '$.implements');
      const n = keyCount(im, parent, flat);
      const gs = got.signature as JsonObject;
      const ws = want.signature as JsonObject;
      const rest = (gs.order as string[]).slice(n);
      const restArgs = newObject();
      for (const a of rest) restArgs[a] = (gs.args as JsonObject)[a];
      if (!same(rest as unknown as JsonValue, ws.order as JsonValue) || !same(restArgs, ws.args) || !same(gs.returns, ws.returns)) {
        fail('E_CLASS_INTERFACE', `the class method ${im} has the interface's signature once the keys are taken away`, '$.implements');
      }
    }
  }
  const flattened = jcsOf(flat);
  return { flattened, classHash: sha256(jcsBytes(flat)) };
}

/** Flattening (16.2 step 3): keys and order of the parent then the class's own, methods overlaid, implements the union. */
function flatten(own: JsonObject, parent: JsonObject): JsonObject {
  const out = newObject();
  out.steward = own.steward;
  out.keys = { ...(parent.keys as JsonObject), ...(own.keys as JsonObject) } as JsonValue;
  out.order = [...(parent.order as string[]), ...(own.order as string[])];
  // The parent's `super_` methods stay the parent's (16.3, the class layer): each class makes its own.
  const inherited = Object.fromEntries(Object.entries(parent.methods as JsonObject).filter(([m]) => !m.startsWith(RESERVED_PREFIX)));
  out.methods = { ...inherited, ...(own.methods as JsonObject) } as JsonValue;
  const impl = [...new Set([...((parent.implements as string[] | undefined) ?? []), ...((own.implements as string[] | undefined) ?? [])])].sort();
  if (impl.length > 0) out.implements = impl;
  for (const k of ['parent', 'final', 'open', 'maps', 'inverse', 'lookup', 'extent']) if (has(own, k)) out[k] = own[k];
  return out;
}

/** Class hash (16.1): SHA-256 of the canonical bytes of a flattened class descriptor, checked as 16.1 does. */
export function classHash(flattened: unknown): string {
  const v = toJson(flattened);
  checkClassDescriptor(v);
  return sha256(jcsBytes(v));
}

// ---------------------------------------------------------------- 16.5 object keys

const KEY_NAME_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/** A key name in an encoding: an argument name (2.4), not reserved; anything else is E_KEY_ENCODING. */
function keyNameOk(s: string): boolean {
  return KEY_NAME_RE.test(s) && s.length <= LIMITS.name && s !== 'asof' && s !== 'fn_hash' && !s.startsWith('dm_');
}

/** A full class name in an encoding (2.3). */
function classNameOk(s: string): boolean {
  try {
    checkFunctionName(s, '$');
    return true;
  } catch (e) {
    if (e instanceof DatumeshError) return false;
    throw e;
  }
}

/** Quote a string as 16.5 does: `"` doubled inside. */
const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;

/**
 * Parse a key encoding (16.5). Throws DatumeshError E_KEY_ENCODING unless `encoding` is exactly the
 * canonical encoding of what it decodes to. `encoding` is text.
 */
export function parseObjectKey(encoding: string): DecodedObject {
  if (typeof encoding !== 'string') throw new TypeError('parseObjectKey(encoding): encoding is a string');
  // 16.5: an encoding is one string value by 3.5 as a whole (no control character, NFC, at most 1024
  // bytes, which bounds every string inside it); each failure is E_KEY_ENCODING.
  try {
    checkString(encoding, '$');
  } catch (e) {
    if (e instanceof DatumeshError) encodingFailure(`the encoding is not one string value: ${e.detail}`);
    throw e;
  }
  const s = encoding;
  let i = 0;
  const peek = (): string => s.charAt(i);
  const take = (c: string): void => {
    if (s.charAt(i) !== c) encodingFailure(`expected ${JSON.stringify(c)} at ${i}`);
    i++;
  };
  const readEncoding = (depth: number): DecodedObject => {
    if (depth > 8) encodingFailure('nested too deeply');
    const open = s.indexOf('(', i);
    if (open < 0) encodingFailure('a key encoding is a class name and (');
    const cls = s.slice(i, open);
    if (!classNameOk(cls)) encodingFailure(`not a full class name: ${JSON.stringify(cls)}`);
    i = open + 1;
    const keys: { [name: string]: TypedScalar | DecodedObject } = {};
    let last: string | null = null;
    if (peek() === ')') {
      i++;
      return { class: cls, keys };
    }
    for (;;) {
      const colon = s.indexOf(':', i);
      if (colon < 0) encodingFailure('a key pair is name:value');
      const name = s.slice(i, colon);
      if (!keyNameOk(name)) encodingFailure(`not a key name: ${JSON.stringify(name)}`);
      if (last !== null && !(last < name)) encodingFailure('key names are strictly ascending');
      last = name;
      i = colon + 1;
      keys[name] = readValue(depth);
      if (peek() === ',') {
        i++;
        continue;
      }
      take(')');
      return { class: cls, keys };
    }
  };
  const readValue = (depth: number): TypedScalar | DecodedObject => {
    if (peek() === '"') {
      i++;
      let value = '';
      for (;;) {
        if (i >= s.length) encodingFailure('an unclosed string');
        const c = s.charAt(i);
        if (c === '"') {
          if (s.charAt(i + 1) === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += c;
        i++;
      }
      checkKeyScalar('string', value);
      return { type: 'string', value };
    }
    // An unquoted token: a nested encoding, or a scalar up to the next , or ).
    let j = i;
    while (j < s.length && s[j] !== ',' && s[j] !== ')' && s[j] !== '(') j++;
    if (s[j] === '(') return readEncoding(depth + 1);
    const tok = s.slice(i, j);
    i = j;
    if (tok === 'true' || tok === 'false') return { type: 'boolean', value: tok === 'true' };
    if (isInstant(tok)) return { type: 'instant', value: tok };
    if (isDate(tok)) return { type: 'date', value: tok };
    if (isNumber(tok)) return { type: 'number', value: tok };
    encodingFailure(`not a key value: ${JSON.stringify(tok)}`);
  };
  const d = readEncoding(0);
  if (i !== s.length) encodingFailure('nothing after the key encoding');
  return d;
}

/**
 * Format a decoded object as its one canonical key encoding (16.5): keys sorted by name, strings
 * quoted with `"` doubled, nested objects unquoted. Throws DatumeshError E_KEY_ENCODING for an
 * object that is not well formed, TypeError when it is not an object.
 */
export function formatObjectKey(object: DecodedObject): string {
  if (!isObject(object as unknown as JsonValue)) throw new TypeError('formatObjectKey(object): object is an object');
  const o = object as unknown as JsonObject;
  if (typeof o.class !== 'string' || !classNameOk(o.class)) encodingFailure('a class is a full class name');
  if (!isObject(o.keys)) encodingFailure('keys is an object');
  const keys = o.keys as JsonObject;
  const parts: string[] = [];
  for (const name of sortedKeys(keys)) {
    if (!keyNameOk(name)) encodingFailure(`not a key name: ${JSON.stringify(name)}`);
    const v = keys[name];
    if (!isObject(v)) encodingFailure('a key value is an object');
    if (has(v, 'class')) {
      parts.push(`${name}:${formatObjectKey(v as unknown as DecodedObject)}`);
      continue;
    }
    if (sortedKeys(v).join() !== 'type,value') encodingFailure('a scalar key has a type and a value');
    const t = v.type;
    if (typeof t !== 'string' || !['boolean', 'date', 'instant', 'number', 'string'].includes(t)) encodingFailure('a key type is boolean, date, instant, number or string');
    checkKeyScalar(t, v.value);
    parts.push(`${name}:${t === 'string' ? quote(v.value as string) : String(v.value)}`);
  }
  return `${o.class}(${parts.join(',')})`;
}

/** The object's JSON form, validated: `{"class", "class_hash", "keys"}`, each key a typed scalar. */
function objectValue(object: unknown): JsonObject {
  const v = toJson(object as JsonValue);
  if (!isObject(v)) fail('E_SCHEMA', 'an object is a JSON object', '$');
  structMembers(v, ['class', 'class_hash', 'keys'], [], '$');
  if (typeof v.class !== 'string' || !classNameOk(v.class)) fail('E_SCHEMA', 'class is a full class name', '$.class');
  if (!isLowerHex64(v.class_hash)) fail('E_CANON_HEX', 'class_hash is 64 lowercase hex digits', '$.class_hash');
  const keys = v.keys;
  if (!isObject(keys)) fail('E_SCHEMA', 'keys is an object', '$.keys');
  for (const k of sortedKeys(keys)) {
    const p = memberPath('$.keys', k);
    checkArgName(k, p);
    const sc = keys[k];
    if (!isObject(sc)) fail('E_SCHEMA', 'a key is a typed scalar', p);
    structMembers(sc, ['type', 'value'], [], p);
    if (typeof sc.type !== 'string' || !isKeyType(sc.type)) fail('E_CANON_TYPE', 'a key is a scalar type but blob', memberPath(p, 'type'));
    checkTyped(sc.type as TypeName, sc.value, memberPath(p, 'value'));
  }
  return v;
}

function checkTyped(type: TypeName, value: JsonValue, path: string): void {
  if (type === 'boolean') {
    if (typeof value !== 'boolean') fail('E_CANON_TYPE', 'boolean value is true or false', path);
    return;
  }
  if (typeof value !== 'string') fail('E_CANON_TYPE', `${type} value is a string of its lexical form`, path);
  if (type === 'number') {
    if (!isNumber(value)) fail('E_CANON_NUMBER', 'not a canonical number', path);
  } else if (type === 'date') checkDate(value, path);
  else if (type === 'instant') checkInstant(value, path);
  else checkString(value, path);
}

/**
 * The canonical bytes (6.2) of an object `{"class", "class_hash", "keys"}` (16.5), given as JSON
 * text, bytes or a parsed object. Throws DatumeshError for a malformed object (the code is the
 * validator's; a class-typed key has no form in the object JSON, see DEFECTS.md).
 */
export function objectJson(object: unknown): Uint8Array {
  return jcsBytes(objectValue(withEncodedKeys(object)));
}

/**
 * The object with each nested decoded object (a class-typed key, 16.5) replaced by its typed string
 * scalar of its encoding: the object JSON holds typed scalars only.
 */
function withEncodedKeys(object: unknown): JsonValue {
  const v = toJson(object as JsonValue);
  if (!isObject(v) || !isObject(v.keys)) return v;
  const keys: JsonObject = {};
  for (const k of sortedKeys(v.keys)) {
    const sc = (v.keys as JsonObject)[k];
    keys[k] = isObject(sc) && has(sc, 'class') ? { type: 'string', value: formatObjectKey(sc as unknown as DecodedObject) } : sc;
  }
  return { ...v, keys } as JsonObject;
}

/** Object id (16.5): SHA-256 of the object's canonical bytes, lowercase hex. */
export function objectId(object: unknown): string {
  return sha256(objectJson(object));
}

/** Short id (16.8): the first 12 hex digits of a cell id or object id (64 lowercase hex digits, else E_CANON_HEX). */
export function shortId(id: string): string {
  if (typeof id !== 'string') throw new TypeError('shortId(id): id is a string');
  if (!isLowerHex64(id)) fail('E_CANON_HEX', 'an id is 64 lowercase hex digits', '$');
  return id.slice(0, 12);
}

// ---------------------------------------------------------------- 16.8 describe

/** The canonical call form of an object (16.8): class name and every key labelled in ascending order. */
function callForm(object: JsonObject): string {
  const keys = object.keys as JsonObject;
  const parts = sortedKeys(keys).map((k) => {
    const sc = keys[k] as JsonObject;
    const lit = sc.type === 'string' ? quote(sc.value as string) : String(sc.value);
    return `${k}: ${lit}`;
  });
  return `${object.class as string}(${parts.join(', ')})`;
}

const hasExactly = (o: JsonObject, required: readonly string[], optional: readonly string[], what: string): void => {
  for (const n of [...new Set([...Object.keys(o), ...required])].sort()) {
    if (!has(o, n)) fail('E_DESCRIBE', `${what} has no ${n}`, '$');
    if (!required.includes(n) && !optional.includes(n)) fail('E_DESCRIBE', `${what} has no member ${n}`, '$');
  }
};

/** A held class (16.8 step 4): the flattened descriptors the caller holds, found by their class hash. */
function heldByHash(classes: { [name: string]: unknown }, hash: string): JsonObject | null {
  return indexClasses(Object.values(classes)).get(hash) ?? null;
}

/**
 * Check a describe answer (16.8), JSON text, bytes or a parsed object, in the six steps of the
 * describe check. `classes` are the flattened class descriptors the caller holds, by any name (a held
 * class is found by its class hash); `functions`, optional, the method function descriptors it holds
 * (step 6). Throws DatumeshError: the parse codes for text that is not strict JSON (step 1), E_DESCRIBE
 * for every other failure.
 */
export function checkDescribe(answer: unknown, classes?: { [name: string]: unknown }, functions?: unknown[]): DescribeResult {
  if (classes !== undefined && (classes === null || typeof classes !== 'object')) throw new TypeError('checkDescribe(answer, classes, functions): classes is an object of held class descriptors, or absent');
  if (functions !== undefined && !Array.isArray(functions)) throw new TypeError('checkDescribe(answer, classes, functions): functions is an array');
  const numbers = new Map<string, string>();
  const parsed = toJson(answer as JsonValue, numbers); // step 1: parse (6.1)
  try {
    if (!isObject(parsed)) fail('E_DESCRIBE', 'a describe answer is a JSON object', '$');
    // Since spec-0.7.1 (S2): a class or function answer's members that no describe answer or find result defines are ignored.
    const a = parsed.kind === 'class' || parsed.kind === 'function' ? definedMembers(parsed) : parsed;
    // A class or object answer is checked against what the caller holds (16.8 step 4), so `classes`
    // is required for it (an empty object when it holds none); a function or catalog answer needs none.
    if (a.kind === 'class') {
      if (classes === undefined) throw new TypeError('checkDescribe(answer, classes): a class answer is checked against the classes held (an object, empty when none)');
      const publisher = checkClassAnswer(a, functions ?? [], numbers);
      return { kind: 'class', publisher };
    }
    if (a.kind === 'object') {
      if (classes === undefined) throw new TypeError('checkDescribe(answer, classes): an object answer is checked against the classes held (an object, empty when none)');
      checkObjectAnswer(a, classes);
      return { kind: 'object' };
    }
    if (a.kind === 'function') return checkFunctionAnswer(a, functions ?? [], numbers);
    if (a.kind === 'catalog') return checkCatalogAnswer(a, numbers);
    fail('E_DESCRIBE', 'kind is class, object, function or catalog', '$.kind');
  } catch (e) {
    if (e instanceof DatumeshError && e.code !== 'E_DESCRIBE') fail('E_DESCRIBE', e.detail, e.path);
    throw e;
  }
}

/**
 * Since spec-0.6.0 (16.8): `tests`, exactly branches, count, counterexamples and covered, four
 * integers by 5.5's integer rule (`1.0` and `1e0` are not; the number text decides when there is
 * one), with covered at most branches.
 */
function checkTests(t: JsonValue, numbers: Map<string, string>, path: string): DescribeTests {
  if (!isObject(t)) fail('E_DESCRIBE', 'tests is an object', path);
  hasExactly(t, ['branches', 'count', 'counterexamples', 'covered'], [], 'tests');
  const int = (k: string): number => {
    const v = t[k];
    const text = numbers.get(memberPath(path, k));
    const ok = typeof v === 'number' && (text !== undefined ? /^(0|[1-9][0-9]*)$/.test(text) : Number.isSafeInteger(v) && !Object.is(v, -0)) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
    if (!ok) fail('E_DESCRIBE', `${k} is an integer (5.5)`, memberPath(path, k));
    return v as number;
  };
  const branches = int('branches');
  const count = int('count');
  const counterexamples = int('counterexamples');
  const covered = int('covered');
  if (covered > branches) fail('E_DESCRIBE', 'covered is at most branches', path);
  return { branches, count, counterexamples, covered };
}

/** Since spec-0.6.0 (16.8): `source` of a relayed function, exactly name, relayed_by and takeover, all required. */
function checkSource(v: JsonValue, path: string): DescribeSource {
  if (!isObject(v)) fail('E_DESCRIBE', 'source is an object', path);
  hasExactly(v, ['name', 'relayed_by', 'takeover'], [], 'source');
  for (const k of ['name', 'relayed_by', 'takeover']) if (typeof v[k] !== 'string') fail('E_DESCRIBE', `source.${k} is a string`, memberPath(path, k));
  checkDnsName(v.name as string, memberPath(path, 'name'));
  checkDnsName(v.relayed_by as string, memberPath(path, 'relayed_by'));
  const t = v.takeover as string;
  if (!URL_RE.test(t) || t.length > LIMITS.licence_url) fail('E_DESCRIBE', 'takeover is an https:// URL of at most 512 characters', memberPath(path, 'takeover'));
  return { name: v.name as string, relayed_by: v.relayed_by as string, takeover: t };
}

/**
 * Since spec-0.6.1 (16.8, D108): the optional `publisher` of a class or function answer, a DNS name (2.1)
 * that is exactly the host of the name it describes, and never the domain of a later segment. Returns
 * it, or null when the answer has none.
 */
function checkPublisher(a: JsonObject, name: string, path: string): string | null {
  if (!has(a, 'publisher')) return null;
  const p = a.publisher;
  if (typeof p !== 'string') fail('E_DESCRIBE', 'publisher is a DNS name', memberPath(path, 'publisher'));
  checkDnsName(p, memberPath(path, 'publisher'));
  if (p !== name.split('/')[0]) fail('E_DESCRIBE', 'publisher is the host of the name it describes (2.3)', memberPath(path, 'publisher'));
  return p;
}

/** Step 2 for a description: a string of 1 to 1024 bytes valid by 3.5. */
function checkDescription(d: unknown, path: string): void {
  if (typeof d !== 'string' || d.length === 0) fail('E_DESCRIBE', 'description is a non-empty string', path);
  checkString(d, path);
}

/** Step 6 for a method whose function descriptor the client holds: args and returns as the function's. */
function checkMethodSignature(fn: JsonObject, desc: JsonObject, e: JsonObject, path: string): void {
  const sig = fn.signature as JsonObject;
  const args = sig.args as JsonObject;
  const keys = desc.keys as JsonObject;
  const own: JsonObject = {};
  for (const n of sortedKeys(args)) if (!has(keys, n)) own[n] = args[n];
  if (jcsOf(own) !== jcsOf(e.args as JsonObject)) fail('E_DESCRIBE', "args are the method function's arguments after the class keys", `${path}.args`);
  if (jcsOf(sig.returns as JsonValue) !== jcsOf(e.returns as JsonValue)) fail('E_DESCRIBE', "returns is the method function's return", `${path}.returns`);
}

/** Since spec-0.6.0 (16.8): a function answer, checked against the held descriptor of its fn_hash, when held. */
function checkFunctionAnswer(a: JsonObject, functions: unknown[], numbers: Map<string, string>): DescribeResult {
  hasExactly(a, ['kind', 'fn', 'fn_hash', 'args', 'returns'], ['description', 'facets', 'last_seen', 'listed', 'mesh', 'publisher', 'source', 'tests'], 'a function answer');
  if (typeof a.fn !== 'string') fail('E_DESCRIBE', 'fn is a function name', '$.fn');
  checkFunctionName(a.fn, '$.fn');
  const publisher = checkPublisher(a, a.fn, '$');
  const listed = checkListed(a, a.fn, '$'); // Since spec-0.7.1 (16.8, S2)
  if (has(a, 'facets')) checkFacets(a.facets as JsonValue, '$.facets');
  if (!isLowerHex64(a.fn_hash)) fail('E_DESCRIBE', 'fn_hash is 64 lowercase hex digits', '$.fn_hash');
  if (!isObject(a.args)) fail('E_DESCRIBE', 'args is an object', '$.args');
  if (has(a, 'description')) checkDescription(a.description, '$.description');
  const tests = has(a, 'tests') ? checkTests(a.tests as JsonValue, numbers, '$.tests') : null;
  const source = has(a, 'source') ? checkSource(a.source as JsonValue, '$.source') : null;
  // Step 6: against the descriptor held for fn_hash (by its hash); its arguments all, and its return.
  const fn = indexFunctions(functions).get(a.fn_hash as string);
  if (fn) {
    const sig = fn.signature as JsonObject;
    if (jcsOf(a.args as JsonObject) !== jcsOf(sig.args as JsonObject)) fail('E_DESCRIBE', "args are the function's arguments, all of them", '$.args');
    if (jcsOf(a.returns as JsonValue) !== jcsOf(sig.returns as JsonValue)) fail('E_DESCRIBE', "returns is the function's return", '$.returns');
  }
  return { kind: 'function', fn: a.fn as string, fnHash: a.fn_hash as string, publisher, tests, source, ...listed };
}

function checkClassAnswer(a: JsonObject, functions: unknown[], numbers: Map<string, string>): string | null {
  hasExactly(a, ['kind', 'class', 'class_hash', 'descriptor', 'methods'], ['facets', 'publisher'], 'a class answer');
  if (typeof a.class !== 'string') fail('E_DESCRIBE', 'class is a name', '$.class');
  checkFunctionName(a.class, '$.class');
  const publisher = checkPublisher(a, a.class, '$');
  if (has(a, 'facets')) checkFacets(a.facets as JsonValue, '$.facets');
  if (!isLowerHex64(a.class_hash)) fail('E_DESCRIBE', 'class_hash is 64 lowercase hex digits', '$.class_hash');
  if (!isObject(a.descriptor)) fail('E_DESCRIBE', 'descriptor is an object', '$.descriptor');
  const desc = checkClassDescriptor(a.descriptor); // step 2: the structure of a class descriptor
  if (!isObject(a.methods)) fail('E_DESCRIBE', 'methods is an object', '$.methods');
  // step 3: the hash and the method table follow from the descriptor
  if (a.class_hash !== sha256(jcsBytes(desc))) fail('E_DESCRIBE', 'class_hash is the hash of the descriptor', '$.class_hash');
  const table = a.methods as JsonObject;
  const dm = desc.methods as JsonObject;
  if (sortedKeys(table).join() !== sortedKeys(dm).join()) fail('E_DESCRIBE', "the method table lists the descriptor's methods and no other", '$.methods');
  const held = indexFunctions(functions); // step 6: only the functions the client holds
  for (const m of sortedKeys(table)) {
    const e = table[m];
    const path = `$.methods.${m}`;
    if (!isObject(e)) fail('E_DESCRIBE', 'a method entry is an object', path);
    hasExactly(e, ['fn', 'fn_hash', 'args', 'returns'], ['description', 'tests', 'source'], `method ${m}`);
    // 16.3 (K5, since the classes round): an inherited method's function is its defining class's, D/<method>.
    const named = e.fn === `${a.class as string}/${m}` || (typeof e.fn === 'string' && e.fn.endsWith(`/${m}`) && e.fn.includes('/'));
    if (!named) fail('E_DESCRIBE', 'fn is the class name and the method name, or the defining class of an inherited method', `${path}.fn`);
    if (e.fn_hash !== dm[m]) fail('E_DESCRIBE', "fn_hash is the descriptor's hash for the method", `${path}.fn_hash`);
    if (!isObject(e.args)) fail('E_DESCRIBE', 'args is an object', `${path}.args`);
    if (has(e, 'description')) checkDescription(e.description, `${path}.description`);
    if (has(e, 'tests')) checkTests(e.tests as JsonValue, numbers, `${path}.tests`);
    if (has(e, 'source')) checkSource(e.source as JsonValue, `${path}.source`);
    const fn = held.get(dm[m] as string);
    if (fn) checkMethodSignature(fn, desc, e, path);
  }
  return publisher;
}

function checkObjectAnswer(a: JsonObject, classes: { [name: string]: unknown }): void {
  hasExactly(a, ['kind', 'object', 'object_id', 'short_id', 'call', 'methods'], ['extensions', 'resolved', 'same_as'], 'an object answer');
  const obj = objectValue(a.object); // step 2: the object's typed scalars
  if (!isLowerHex64(a.object_id)) fail('E_DESCRIBE', 'object_id is 64 lowercase hex digits', '$.object_id');
  if (typeof a.short_id !== 'string' || !isHex(a.short_id, 12)) fail('E_DESCRIBE', 'short_id is 12 lowercase hex digits', '$.short_id');
  if (typeof a.call !== 'string') fail('E_DESCRIBE', 'call is a string', '$.call');
  if (!Array.isArray(a.methods) || a.methods.some((x) => typeof x !== 'string')) fail('E_DESCRIBE', 'methods is an array of names', '$.methods');
  const methods = a.methods as string[];
  for (const m of methods) checkName(m, '$.methods');
  if (!methods.every((x, i) => i === 0 || methods[i - 1] < x)) fail('E_DESCRIBE', 'methods is ascending and unique', '$.methods');
  if (has(a, 'same_as')) {
    if (!Array.isArray(a.same_as) || a.same_as.length === 0) fail('E_DESCRIBE', 'same_as is a non-empty array', '$.same_as');
    const same = a.same_as as JsonValue[];
    for (const k of same) {
      if (typeof k !== 'string') fail('E_DESCRIBE', 'same_as holds key encodings', '$.same_as');
      parseObjectKey(k);
    }
    if (!same.every((x, i) => i === 0 || (same[i - 1] as string) < (x as string))) fail('E_DESCRIBE', 'same_as is ascending and unique', '$.same_as');
  }
  // step 3: what follows from the object alone
  const id = sha256(jcsBytes(obj));
  if (a.object_id !== id) fail('E_DESCRIBE', "object_id is the object's id", '$.object_id');
  if (a.short_id !== id.slice(0, 12)) fail('E_DESCRIBE', 'short_id is the first 12 hex digits of object_id', '$.short_id');
  if (a.call !== callForm(obj)) fail('E_DESCRIBE', "call is the object's call form", '$.call');
  if (has(a, 'extensions')) checkExtensions(a.extensions as JsonValue, '$.extensions');
  if (has(a, 'resolved')) checkResolvedAnswer(a.resolved as JsonValue, a, obj);
  // step 4: the held class, by class hash; a client holding none stops here
  const held = heldByHash(classes, obj.class_hash as string);
  if (!held) return;
  // step 5: against the held class
  const hk = held.keys as JsonObject;
  const ok = obj.keys as JsonObject;
  if (sortedKeys(hk).join() !== sortedKeys(ok).join()) fail('E_DESCRIBE', "the object's keys are the class's", '$.object.keys');
  for (const k of sortedKeys(hk)) {
    const decl = hk[k] as JsonObject;
    const sc = ok[k] as JsonObject;
    const path = `$.object.keys.${k}`;
    if (has(decl, 'class')) {
      if (sc.type !== 'string') fail('E_DESCRIBE', `key ${k} is class-typed: a string`, path);
      const decoded = parseObjectKey(sc.value as string);
      if (decoded.class !== decl.class || formatObjectKey(decoded) !== sc.value) fail('E_DESCRIBE', `key ${k} is the encoding of an object of ${decl.class as string}`, path);
    } else {
      if (sc.type !== decl.type) fail('E_DESCRIBE', `key ${k} has the class's type`, path);
      if (decl.type === 'string') checkKeyNormalisation((decl.key_normalisation as string | undefined) ?? 'none', sc.value as string);
    }
  }
  if (methods.join() !== sortedKeys(held.methods as JsonObject).join()) fail('E_DESCRIBE', "the object's methods are the class's", '$.methods');
}

// ---------------------------------------------------------------- 2.5 define

/**
 * The define-time check of a function (2.5, 7): `name` is a full function name (E_CANON_NAME),
 * `descriptor` a function descriptor (the codes of canonicalising it), and a function under a
 * rooted namespace has no input under an unrooted one (E_UNROOTED_INPUT, at the first such input
 * in `inputs` order). Formula bodies' own rules (15.6) are not checked. Returns the canonical
 * bytes and function hash.
 */
export function checkDefine(descriptor: unknown, name: string): { canonical: Uint8Array; hash: string } {
  if (typeof name !== 'string') throw new TypeError('checkDefine(descriptor, name): name is a string');
  checkFunctionName(name, '$name');
  const v = toJson(descriptor);
  validate(v, 'function');
  const canonical = jcsBytes(v);
  if (!isUnrooted(namespaceOf(name))) {
    for (const input of (v as JsonObject).inputs as string[]) {
      if (isUnrooted(namespaceOf(input))) fail('E_UNROOTED_INPUT', `a rooted function reads ${input}, under an unrooted namespace`, '$.inputs');
    }
  }
  return { canonical, hash: sha256(canonical) };
}
