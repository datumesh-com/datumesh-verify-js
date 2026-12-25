// Structure (SPEC 10.1 step 2, E_SCHEMA), canonical form (step 3) and receipt consistency
// (step 4) for every kind of Datumesh object. Within a step members are examined in JCS order,
// depth first; at each object its member set is checked before its members.
import { DatumeshError, fail } from './errors.js';
import { has, isObject, memberPath, sortedKeys, type JsonObject, type JsonValue } from './json.js';
import {
  LIMITS,
  VALID_TIME_TYPES,
  checkInputEntry,
  checkNumber,
  compareValues,
  checkArgName,
  checkFunctionName,
  checkHex,
  checkInstant,
  checkKeyRef,
  checkLicence,
  checkName,
  checkNamespace,
  checkString,
  checkTypedValue,
  checkDnsName,
  isTypeName,
  URL_RE,
} from './lexical.js';
import { canonUnit, resolveUnit, structUnit } from './units.js';
import { isKeyRule } from './normalisation.js';
import type { TypeName } from './lexical.js';

export type Kind = 'scalar' | 'cell' | 'ref' | 'function' | 'receipt' | 'slice' | 'manifest' | 'jcs';
export const KINDS: readonly Kind[] = ['scalar', 'cell', 'ref', 'function', 'receipt', 'slice', 'manifest', 'jcs'];

const SLICE = '*';

// ---------------------------------------------------------------- step 2: structure

function expectObject(v: JsonValue, path: string): JsonObject {
  if (!isObject(v)) fail('E_SCHEMA', 'expected an object', path);
  return v;
}

function members(o: JsonObject, required: readonly string[], optional: readonly string[], path: string): void {
  const names = new Set([...Object.keys(o), ...required]);
  for (const n of [...names].sort()) {
    if (!has(o, n)) fail('E_SCHEMA', `missing member ${JSON.stringify(n)}`, path);
    if (!required.includes(n) && !optional.includes(n)) fail('E_SCHEMA', `unexpected member ${JSON.stringify(n)}`, path);
  }
}

function expectString(o: JsonObject, k: string, path: string): void {
  if (typeof o[k] !== 'string') fail('E_SCHEMA', `${k} must be a string`, memberPath(path, k));
}

function structScalar(v: JsonValue, path: string): void {
  const o = expectObject(v, path);
  members(o, ['type', 'value'], [], path);
  expectString(o, 'type', path);
  if (typeof o.value !== 'string' && typeof o.value !== 'boolean') {
    fail('E_SCHEMA', 'value must be a string or a boolean', memberPath(path, 'value'));
  }
}

function structArgs(v: JsonValue, path: string): void {
  const o = expectObject(v, path);
  for (const k of sortedKeys(o)) {
    if (o[k] === SLICE) continue;
    structScalar(o[k], memberPath(path, k));
  }
}

function structCell(v: JsonValue, path: string, ref: boolean): void {
  const o = expectObject(v, path);
  if (ref) members(o, ['args', 'fn', 'ns'], ['asof', 'fn_hash'], path); // fn_hash: a pinned reference (4.3, since spec-0.4.2)
  else members(o, ['args', 'fn', 'fn_hash', 'ns'], [], path);
  for (const k of sortedKeys(o)) {
    if (k === 'args') structArgs(o.args, memberPath(path, 'args'));
    else expectString(o, k, path);
  }
}

function structFunction(v: JsonValue, path: string): void {
  const o = expectObject(v, path);
  members(o, ['code', 'inputs', 'signature'], [], path);
  const codePath = memberPath(path, 'code');
  const code = expectObject(o.code, codePath);
  members(code, ['body', 'lang'], [], codePath);
  expectString(code, 'body', codePath);
  expectString(code, 'lang', codePath);
  const inputs = o.inputs;
  if (!Array.isArray(inputs) || inputs.some((x) => typeof x !== 'string')) {
    fail('E_SCHEMA', 'inputs must be an array of strings', memberPath(path, 'inputs'));
  }
  structSignature(o.signature, memberPath(path, 'signature'));
}

export function structSignature(v: JsonValue, path: string): void {
  const sig = expectObject(v, path);
  members(sig, ['args', 'returns'], ['order'], path);
  const argsPath = memberPath(path, 'args');
  const args = expectObject(sig.args, argsPath);
  for (const k of sortedKeys(args)) {
    const p = memberPath(argsPath, k);
    const d = expectObject(args[k], p);
    members(d, ['type', 'valid'], ['extent', 'unit', 'classes', 'default', 'key_normalisation', 'view'], p);
    if (has(d, 'extent')) structExtent(d.extent, memberPath(p, 'extent'));
    // SPEC 7 (since spec-0.5.0): classes, default and key_normalisation are structure, checked here
    // before any canonical-form rule.
    if (has(d, 'classes')) structClasses(d.classes, memberPath(p, 'classes'));
    // Since spec-0.7.0 (K13, 7): a default is "asof" or a literal, a lexical value of the argument's type.
    if (has(d, 'default') && d.default !== 'asof') literalDefault(d.type, d.default, memberPath(p, 'default'));
    if (has(d, 'key_normalisation') && !isKeyRule(d.key_normalisation, false)) {
      fail('E_SCHEMA', 'key_normalisation is one of the rules of 16.4 other than none (absent means none)', memberPath(p, 'key_normalisation'));
    }
    // The class layer (7, provisional): `view` is true or absent.
    if (has(d, 'view') && d.view !== true) fail('E_SCHEMA', 'view is true or absent', memberPath(p, 'view'));
    expectString(d, 'type', p);
    if (has(d, 'unit')) structUnit(d.unit, memberPath(p, 'unit'));
    if (typeof d.valid !== 'boolean') fail('E_SCHEMA', 'valid must be a boolean', memberPath(p, 'valid'));
  }
  // SPEC 7 (since spec-0.4.0): anything but an array of strings is E_SCHEMA.
  if (has(sig, 'order') && (!Array.isArray(sig.order) || sig.order.some((x) => typeof x !== 'string'))) {
    fail('E_SCHEMA', 'order is an array of argument names', memberPath(path, 'order'));
  }
  // SPEC 7: a type name, or {"type", "unit"} (the unit's absence is E_CANON_UNIT, in step 3).
  const rp = memberPath(path, 'returns');
  const r = sig.returns;
  if (typeof r === 'string') return;
  if (!isObject(r)) fail('E_SCHEMA', 'returns must be a type name or an object', rp);
  members(r, ['type'], ['unit', 'classes'], rp);
  expectString(r, 'type', rp);
  if (has(r, 'unit')) structUnit(r.unit, memberPath(rp, 'unit'));
  if (has(r, 'classes')) structClasses(r.classes, memberPath(rp, 'classes'));
}

/** SPEC 7 (since spec-0.5.0): `classes` is an array of strings; anything else is E_SCHEMA. */
function structClasses(v: JsonValue, path: string): void {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) fail('E_SCHEMA', 'classes is an array of class names', path);
}

/**
 * SPEC 7 (since spec-0.5.0): a non-empty array of full class names, ascending and unique. Each
 * name first (E_CANON_NAME), then the set (E_CANON_SET).
 */
function canonClasses(a: string[], path: string): void {
  a.forEach((s, i) => checkFunctionName(s, `${path}[${i}]`));
  if (a.length === 0) fail('E_CANON_SET', 'classes is not empty', path);
  for (let i = 1; i < a.length; i++) {
    if (!(a[i - 1] < a[i])) fail('E_CANON_SET', 'classes is ascending and unique', path);
  }
}

/** SPEC 7 (since spec-0.4.0): an extent is an array of lexical values (strings) or a range {hi, lo}. */
function structExtent(v: JsonValue, path: string): void {
  if (Array.isArray(v)) {
    if (v.some((x) => typeof x !== 'string')) fail('E_SCHEMA', 'an extent array holds lexical values as strings', path);
    return;
  }
  const o = expectObject(v, path);
  members(o, ['hi', 'lo'], [], path);
  expectString(o, 'hi', path);
  expectString(o, 'lo', path);
}

const RECEIPT_MEMBERS = [
  'asof',
  'cell',
  'computed_by',
  'inputs',
  'issued',
  'licence',
  'proto',
  'publisher',
  'sig',
  'summary',
  'tx',
  'type',
  'valid',
  'value',
] as const;

/**
 * SPEC 8.1 `source` (since spec-0.6.0): exactly name, retrieved and url, with sha256 and takeover
 * optional, each of its JSON type; only when `inputs` is empty; and `name` is not the host of
 * `cell.ns` (a publisher does not relay itself). Step 2; its rules are checked in step 3.
 */
function structSource(o: JsonObject, path: string): void {
  const s = o.source;
  const sp = memberPath(path, 'source');
  if (!isObject(s)) fail('E_SCHEMA', 'source is an object', sp);
  members(s, ['name', 'retrieved', 'url'], ['sha256', 'takeover'], sp);
  for (const k of sortedKeys(s)) if (typeof s[k] !== 'string') fail('E_SCHEMA', `source.${k} must be a string`, memberPath(sp, k));
  if (Array.isArray(o.inputs) && o.inputs.length > 0) fail('E_SCHEMA', 'source is only present when inputs is empty', sp);
  const ns = (o.cell as JsonObject).ns as string;
  if (s.name === ns.split('/')[0]) fail('E_SCHEMA', 'source.name is the host of cell.ns: a publisher does not relay itself', memberPath(sp, 'name'));
}

/** SPEC 8.1 `source` canonical rules (step 3), in member order: name, retrieved, sha256, takeover, url. */
function canonSource(s: JsonObject, path: string): void {
  checkDnsName(s.name as string, memberPath(path, 'name'));
  checkInstant(s.retrieved as string, memberPath(path, 'retrieved'));
  if (has(s, 'sha256')) checkHex(s.sha256 as string, 64, memberPath(path, 'sha256'));
  if (has(s, 'takeover')) checkHttpsUrl(s.takeover as string, memberPath(path, 'takeover'));
  checkHttpsUrl(s.url as string, memberPath(path, 'url'));
}

/** The https URL rule of 8.1 (`source.url`, `source.takeover`): E_CANON_LICENCE for the grammar, then E_CANON_LIMIT. */
function checkHttpsUrl(u: string, path: string): void {
  if (!URL_RE.test(u)) fail('E_CANON_LICENCE', 'an https:// URL of printable ASCII', path);
  if (u.length > LIMITS.licence_url) fail('E_CANON_LIMIT', 'the URL is longer than 512 characters', path);
}

/**
 * SPEC 8.1 (since spec-0.7.0, R1): a withdrawal is the null version. It has `withdrawn` (a
 * non-empty string) in place of `type` and `value`, and is a stored cell's, so `inputs` is empty.
 */
const WITHDRAWAL_MEMBERS: readonly string[] = [...RECEIPT_MEMBERS.filter((m) => m !== 'type' && m !== 'value'), 'withdrawn'];

function structReceipt(v: JsonValue, path: string): void {
  const o = expectObject(v, path);
  const withdrawal = has(o, 'withdrawn');
  members(o, withdrawal ? WITHDRAWAL_MEMBERS : RECEIPT_MEMBERS, ['source'], path);
  for (const k of sortedKeys(o)) {
    const p = memberPath(path, k);
    switch (k) {
      case 'cell':
        structCell(o.cell, p, false);
        break;
      case 'inputs': {
        const a = o.inputs;
        if (!Array.isArray(a) || a.some((x) => typeof x !== 'string')) fail('E_SCHEMA', 'inputs must be an array of strings', p);
        if (withdrawal && a.length > 0) fail('E_SCHEMA', 'a withdrawal is a stored cell\'s: inputs is empty', p);
        break;
      }
      case 'withdrawn':
        if (typeof o.withdrawn !== 'string' || o.withdrawn === '') fail('E_SCHEMA', 'withdrawn is a non-empty string: the reason', p);
        break;
      case 'valid':
        structArgs(o.valid, p);
        break;
      case 'source':
        structSource(o, path);
        break;
      case 'value':
        if (typeof o.value !== 'string' && typeof o.value !== 'boolean') fail('E_SCHEMA', 'value must be a string or a boolean', p);
        break;
      case 'proto':
        expectString(o, k, path);
        if (o.proto !== 'datumesh/1') fail('E_SCHEMA', "proto must be 'datumesh/1'", p);
        break;
      default:
        expectString(o, k, path);
    }
  }
}

// ---------------------------------------------------------------- step 3: canonical form

function canonScalar(o: JsonObject, path: string): void {
  const t = o.type;
  if (!isTypeName(t)) fail('E_CANON_TYPE', `unknown type ${JSON.stringify(t)}`, memberPath(path, 'type'));
  checkTypedValue(t, o.value, memberPath(path, 'value'));
}

function canonArgs(o: JsonObject, path: string): void {
  if (Object.keys(o).length > LIMITS.args) fail('E_CANON_LIMIT', `more than ${LIMITS.args} arguments`, path);
  for (const k of sortedKeys(o)) {
    const p = memberPath(path, k);
    checkArgName(k, p);
    if (o[k] !== SLICE) canonScalar(o[k] as JsonObject, p);
  }
}

function canonCell(o: JsonObject, path: string): void {
  for (const k of sortedKeys(o)) {
    const p = memberPath(path, k);
    const v = o[k] as string;
    if (k === 'args') canonArgs(o.args as JsonObject, p);
    else if (k === 'asof') checkInstant(v, p);
    else if (k === 'fn') checkName(v, p);
    else if (k === 'fn_hash') checkHex(v, 64, p);
    else if (k === 'ns') checkNamespace(v, p);
  }
  if ((o.ns as string).length + 1 + (o.fn as string).length > LIMITS.function_name) {
    fail('E_CANON_LIMIT', 'function name too long', path);
  }
}

/** SPEC 4.5 containers: entries first, then strictly ascending (E_CANON_SET), then the count. */
function canonStringSet(a: string[], path: string, each: (s: string, p: string) => void, limit: number = LIMITS.inputs, what = 'inputs'): void {
  a.forEach((s, i) => each(s, `${path}[${i}]`));
  for (let i = 1; i < a.length; i++) {
    if (!(a[i - 1] < a[i])) fail('E_CANON_SET', 'entries must be strictly ascending', path);
  }
  if (a.length > limit) fail('E_CANON_LIMIT', `more than ${limit} ${what}`, path);
}

/**
 * SPEC 7 (since spec-0.7.0, K13): a literal default is a JSON string that is a lexical value of
 * the argument's type (a boolean's is "true" or "false"); anything else is E_SCHEMA (step 2). A
 * type outside the list is checked by the type rules of step 3.
 */
function literalDefault(type: unknown, value: unknown, path: string): void {
  if (typeof value !== 'string') fail('E_SCHEMA', 'a literal default is a lexical value, a JSON string (or "asof")', path);
  if (type === 'boolean') {
    if (value !== 'true' && value !== 'false') fail('E_SCHEMA', `${value} is not a boolean (7)`, path);
    return;
  }
  if (!isTypeName(type) || type === 'blob') return;
  try {
    checkTypedValue(type, value, path);
  } catch (e) {
    if (e instanceof DatumeshError) fail('E_SCHEMA', `${value} is not a valid ${type} (7)`, path);
    throw e;
  }
}

export function canonSignature(sig: JsonObject, path: string): void {
  const argsPath = memberPath(path, 'args');
  const args = sig.args as JsonObject;
  if (Object.keys(args).length > LIMITS.args) fail('E_CANON_LIMIT', `more than ${LIMITS.args} arguments`, argsPath);
  for (const k of sortedKeys(args)) {
    const p = memberPath(argsPath, k);
    checkArgName(k, p);
    const d = args[k] as JsonObject;
    // SPEC 7: type, then unit, then valid.
    if (!isTypeName(d.type)) fail('E_CANON_TYPE', `unknown type ${JSON.stringify(d.type)}`, memberPath(p, 'type'));
    if (d.type === 'number') {
      if (!has(d, 'unit')) fail('E_CANON_UNIT', 'a number argument declares its unit', p);
      canonUnit(d.unit, args, memberPath(p, 'unit'));
    } else if (has(d, 'unit')) {
      fail('E_CANON_UNIT', 'only number arguments have a unit (an integer, year or month takes none)', memberPath(p, 'unit'));
    }
    if (d.valid === true && !VALID_TIME_TYPES.includes(d.type)) {
      fail('E_CANON_TYPE', 'a valid-time argument must be a date, instant, string, year or month', p);
    }
    // SPEC 7 (since spec-0.5.0): then classes, default, key_normalisation.
    if (has(d, 'classes')) {
      if (d.type !== 'string') fail('E_CANON_TYPE', 'classes is for string arguments', memberPath(p, 'classes'));
      canonClasses(d.classes as string[], memberPath(p, 'classes'));
    }
    if (d.default === 'asof' && !((d.type === 'date' || d.type === 'instant' || d.type === 'year' || d.type === 'month') && d.valid === true)) {
      fail('E_CANON_TYPE', 'the asof default is for a valid-time date, instant, year or month argument', memberPath(p, 'default'));
    }
    if (has(d, 'key_normalisation') && (d.type !== 'string' || has(d, 'classes'))) {
      fail('E_CANON_TYPE', 'key_normalisation is for a string argument without classes', memberPath(p, 'key_normalisation'));
    }
    if (has(d, 'extent')) canonExtent(d.type, d.extent as JsonValue, memberPath(p, 'extent'));
  }
  // SPEC 7 (since spec-0.4.0): order lists every argument exactly once (E_CANON_SET).
  if (has(sig, 'order')) {
    const order = sig.order as string[];
    const names = Object.keys(args);
    if (order.length !== names.length || new Set(order).size !== order.length || order.some((n) => !has(args, n))) {
      fail('E_CANON_SET', 'order lists every argument exactly once', memberPath(path, 'order'));
    }
  }
  const rp = memberPath(path, 'returns');
  const r = sig.returns;
  if (typeof r === 'string') {
    if (!isTypeName(r)) fail('E_CANON_TYPE', `unknown type ${JSON.stringify(r)}`, rp);
    if (r === 'number') fail('E_CANON_UNIT', 'a number return is {"type": "number", "unit": ...}, not the bare name', rp);
    return;
  }
  const o = r as JsonObject;
  if (!isTypeName(o.type)) fail('E_CANON_TYPE', `unknown type ${JSON.stringify(o.type)}`, memberPath(rp, 'type'));
  // SPEC 7 (since spec-0.5.0): a returned object key is {"type": "string", "classes": [...]}.
  if (has(o, 'classes')) {
    if (o.type !== 'string') fail('E_CANON_TYPE', 'a returned object key is a string', rp);
    canonClasses(o.classes as string[], memberPath(rp, 'classes'));
    if (has(o, 'unit')) fail('E_CANON_UNIT', 'a returned object key has no unit', rp);
    return;
  }
  if (o.type !== 'number') fail('E_CANON_UNIT', 'only a number return is written as an object', rp);
  if (!has(o, 'unit')) fail('E_CANON_UNIT', 'a number return declares its unit', rp);
  canonUnit(o.unit, args, memberPath(rp, 'unit'));
}

/**
 * SPEC 7 (since spec-0.4.0), after the declaration's type, unit and valid: no extent for a
 * boolean or blob (E_CANON_TYPE). A range {hi, lo} only for date and number arguments
 * (E_CANON_TYPE), ends in JCS order (hi, lo) in their lexical form, integers for numbers
 * (E_CANON_NUMBER), then lo <= hi (E_CANON_SET). A list: its values in order (the type's code),
 * then strictly ascending in the type's order (E_CANON_SET), then at most 4096 (E_CANON_LIMIT).
 */
function canonExtent(type: TypeName, ext: JsonValue, path: string): void {
  if (type === 'boolean' || type === 'blob') fail('E_CANON_TYPE', `a ${type} argument has no extent`, path);
  if (!Array.isArray(ext)) {
    const r = ext as JsonObject;
    if (!['date', 'number', 'integer', 'year', 'month'].includes(type)) fail('E_CANON_TYPE', 'an extent range is for date, number, integer, year and month arguments', path);
    for (const k of ['hi', 'lo']) {
      const v = r[k] as string;
      const p = memberPath(path, k);
      if (type !== 'number') checkTypedValue(type, v, p);
      else {
        checkNumber(v, p);
        if (v.includes('.')) fail('E_CANON_NUMBER', 'an extent range over numbers has integer ends', p);
      }
    }
    if (compareValues(type, r.lo as string, r.hi as string) > 0) fail('E_CANON_SET', 'an extent range has lo <= hi', path);
    return;
  }
  const a = ext as string[];
  a.forEach((v, i) => checkTypedValue(type, v, `${path}[${i}]`));
  for (let i = 1; i < a.length; i++) {
    if (!(compareValues(type, a[i - 1], a[i]) < 0)) fail('E_CANON_SET', "extent values are strictly ascending in their type's order", path);
  }
  if (a.length > LIMITS.extent) fail('E_CANON_LIMIT', `more than ${LIMITS.extent} extent values`, path);
}

/** The return type named by a valid signature's `returns` (SPEC 10.1 step 7.4). */
export function returnType(sig: JsonObject): string {
  const r = sig.returns;
  return typeof r === 'string' ? r : ((r as JsonObject).type as string);
}

function canonFunction(o: JsonObject, path: string): void {
  const code = o.code as JsonObject;
  const codePath = memberPath(path, 'code');
  checkString(code.body as string, memberPath(codePath, 'body'), { body: true });
  checkName(code.lang as string, memberPath(codePath, 'lang'));
  canonStringSet(o.inputs as string[], memberPath(path, 'inputs'), checkFunctionName);
  canonSignature(o.signature as JsonObject, memberPath(path, 'signature'));
}

function canonReceipt(o: JsonObject, path: string): void {
  for (const k of sortedKeys(o)) {
    const p = memberPath(path, k);
    const v = o[k];
    switch (k) {
      case 'asof':
      case 'issued':
      case 'tx':
        checkInstant(v as string, p);
        break;
      case 'cell':
        canonCell(v as JsonObject, p);
        break;
      case 'computed_by':
        checkKeyRef(v as string, p);
        break;
      case 'inputs':
        canonStringSet(v as string[], p, checkInputEntry);
        break;
      case 'licence':
        checkLicence(v as string, p);
        break;
      case 'publisher':
        checkNamespace(v as string, p);
        break;
      case 'sig':
        checkHex(v as string, 128, p);
        break;
      case 'source':
        canonSource(v as JsonObject, p);
        break;
      case 'summary':
        if (v === '') fail('E_CANON_STRING', 'summary must not be empty', p);
        checkString(v as string, p, { limit: LIMITS.summary });
        break;
      case 'withdrawn': // since spec-0.7.0: the reason, with the string rules and the summary limit
        checkString(v as string, p, { limit: LIMITS.summary });
        break;
      case 'type':
        if (!isTypeName(v)) fail('E_CANON_TYPE', `unknown type ${JSON.stringify(v)}`, p);
        break;
      case 'valid':
        canonArgs(v as JsonObject, p);
        break;
      case 'value':
        checkTypedValue(o.type as never, v, p);
        break;
    }
  }
}

// ---------------------------------------------------------------- step 4: consistency

function consistency(o: JsonObject, path: string): void {
  const cell = o.cell as JsonObject;
  const args = cell.args as JsonObject;
  const valid = o.valid as JsonObject;
  const argsPath = memberPath(memberPath(path, 'cell'), 'args');
  const validPath = memberPath(path, 'valid');
  for (const k of sortedKeys(args)) {
    if (args[k] === SLICE) fail('E_SLICE', 'a receipt is for one cell, not a slice', memberPath(argsPath, k));
  }
  for (const k of sortedKeys(valid)) {
    if (valid[k] === SLICE) fail('E_SLICE', 'a receipt is for one cell, not a slice', memberPath(validPath, k));
  }
  if (o.publisher !== cell.ns) fail('E_PUBLISHER_MISMATCH', 'publisher must equal cell.ns', memberPath(path, 'publisher'));
  for (const k of sortedKeys(valid)) {
    const v = valid[k] as JsonObject;
    const a = has(args, k) ? (args[k] as JsonObject) : null;
    if (!a || a.type !== v.type || a.value !== v.value) {
      fail('E_VALID_MISMATCH', `valid.${k} does not echo cell.args.${k}`, validPath);
    }
    if (!VALID_TIME_TYPES.includes(v.type as string)) {
      fail('E_VALID_MISMATCH', 'valid-time arguments are dates, instants, strings, years or months', validPath);
    }
  }
  const tx = o.tx as string;
  const asof = o.asof as string;
  const issued = o.issued as string;
  // Instants are fixed width, so string order is time order (SPEC 3.3).
  if (!(tx <= asof && asof <= issued)) fail('E_TIME_ORDER', 'requires tx <= asof <= issued', path);
  // Since spec-0.6.0 (8.2): with a source, retrieved is at or before issued.
  if (has(o, 'source') && ((o.source as JsonObject).retrieved as string) > issued) fail('E_TIME_ORDER', 'source.retrieved is after issued', memberPath(path, 'source'));
}

// ---------------------------------------------------------------- slices and manifests

const RANGE_TYPES: readonly string[] = ['date', 'instant', 'number', 'string', 'integer', 'year', 'month'];

/**
 * A version slice (SPEC 4.4) has exactly `cell`, `from` and `to`; any other object is checked as
 * a membership slice, a cell object with markers or ranges (SPEC 4.4 "Which shape"; DEFECTS.md
 * 41).
 */
export function isVersionSlice(o: JsonObject): boolean {
  return sortedKeys(o).join(',') === 'cell,from,to';
}

/** Step 2 for a slice object: an argument is the marker, a typed scalar (it has `value`) or a range {hi, lo, type}. */
function structSlice(v: JsonValue, path: string): void {
  const o = expectObject(v, path);
  if (isVersionSlice(o)) {
    structCell(o.cell, memberPath(path, 'cell'), false);
    expectString(o, 'from', path);
    expectString(o, 'to', path);
    return;
  }
  members(o, ['args', 'fn', 'fn_hash', 'ns'], [], path);
  for (const k of sortedKeys(o)) {
    if (k !== 'args') {
      expectString(o, k, path);
      continue;
    }
    const ap = memberPath(path, 'args');
    const args = expectObject(o.args, ap);
    for (const a of sortedKeys(args)) {
      const p = memberPath(ap, a);
      const x = args[a];
      if (x === SLICE) continue;
      // SPEC 4.4: exactly {hi, lo, type} is a range object; any other value is read as a typed scalar.
      if (isObject(x) && sortedKeys(x).join(',') === 'hi,lo,type') {
        members(x, ['hi', 'lo', 'type'], [], p);
        for (const m of ['hi', 'lo', 'type']) expectString(x, m, p);
      } else structScalar(x, p);
    }
  }
}

/**
 * Step 3 for a slice object, in JCS order like a cell (SPEC 4.4). A range's type comes first
 * (E_CANON_TYPE: unknown, or a boolean or blob, which have no ranges), then `hi` and `lo` in
 * their type's lexical form; lo after hi is an empty range, not an error. Then the function-name
 * limit, then that some argument is open or ranged (E_SLICE). A version slice: its cell (no
 * markers: E_SLICE), then `from` and `to`; from after to is an empty slice (DEFECTS.md 42).
 */
function canonSlice(o: JsonObject, path: string): void {
  if (isVersionSlice(o)) {
    const cp = memberPath(path, 'cell');
    const cell = o.cell as JsonObject;
    canonCell(cell, cp);
    const args = cell.args as JsonObject;
    for (const k of sortedKeys(args)) {
      if (args[k] === SLICE) fail('E_SLICE', 'a version slice is of one cell, without slice markers', memberPath(memberPath(cp, 'args'), k));
    }
    checkInstant(o.from as string, memberPath(path, 'from'));
    checkInstant(o.to as string, memberPath(path, 'to'));
    return;
  }
  const ap = memberPath(path, 'args');
  const args = o.args as JsonObject;
  if (Object.keys(args).length > LIMITS.args) fail('E_CANON_LIMIT', `more than ${LIMITS.args} arguments`, ap);
  let open = false;
  for (const k of sortedKeys(args)) {
    const p = memberPath(ap, k);
    checkArgName(k, p);
    const x = args[k];
    if (x === SLICE) {
      open = true;
      continue;
    }
    const a = x as JsonObject;
    if (sortedKeys(a).join(',') !== 'hi,lo,type') {
      canonScalar(a, p);
      continue;
    }
    open = true;
    const t = a.type;
    if (!isTypeName(t)) fail('E_CANON_TYPE', `unknown type ${JSON.stringify(t)}`, memberPath(p, 'type'));
    if (!RANGE_TYPES.includes(t)) fail('E_CANON_TYPE', `a ${t} argument has no range`, memberPath(p, 'type'));
    checkTypedValue(t, a.hi, memberPath(p, 'hi'));
    checkTypedValue(t, a.lo, memberPath(p, 'lo'));
  }
  checkName(o.fn as string, memberPath(path, 'fn'));
  checkHex(o.fn_hash as string, 64, memberPath(path, 'fn_hash'));
  checkNamespace(o.ns as string, memberPath(path, 'ns'));
  if ((o.ns as string).length + 1 + (o.fn as string).length > LIMITS.function_name) fail('E_CANON_LIMIT', 'function name too long', path);
  if (!open) fail('E_SLICE', 'a slice object has an open or ranged argument', ap);
}

function structManifest(v: JsonValue, path: string): void {
  const o = expectObject(v, path);
  members(o, ['members', 'slice'], [], path);
  const m = o.members;
  if (!Array.isArray(m) || m.some((x) => typeof x !== 'string')) fail('E_SCHEMA', 'members is an array of receipt hashes', memberPath(path, 'members'));
  structSlice(o.slice, memberPath(path, 'slice'));
}

/** SPEC 15.13 / 10.1 step 7.5: members (64 hex each, ascending, at most 1,048,576), then the slice object. */
function canonManifest(o: JsonObject, path: string): void {
  canonMembers(o.members as string[], memberPath(path, 'members'));
  canonSlice(o.slice as JsonObject, memberPath(path, 'slice'));
}

function canonMembers(a: string[], path: string): void {
  canonStringSet(a, path, (s, q) => checkHex(s, 64, q), LIMITS.members, 'members');
}

/** A members array on its own (for membersHash): structure, then canonical form. */
export function validateMembers(v: JsonValue, path = '$'): void {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) fail('E_SCHEMA', 'members is an array of receipt hashes', path);
  canonMembers(v as string[], path);
}

// ---------------------------------------------------------------- entry points

/** Validate `v` as `kind` (steps 2-3; for receipts also step 4). Throws DatumeshError. */
export function validate(v: JsonValue, kind: Kind, path = '$'): void {
  switch (kind) {
    case 'jcs':
      return;
    case 'scalar':
      structScalar(v, path);
      canonScalar(v as JsonObject, path);
      return;
    case 'cell':
    case 'ref':
      structCell(v, path, kind === 'ref');
      canonCell(v as JsonObject, path);
      return;
    case 'function':
      structFunction(v, path);
      canonFunction(v as JsonObject, path);
      return;
    case 'receipt':
      structReceipt(v, path);
      canonReceipt(v as JsonObject, path);
      consistency(v as JsonObject, path);
      return;
    case 'slice':
      structSlice(v, path);
      canonSlice(v as JsonObject, path);
      return;
    case 'manifest':
      structManifest(v, path);
      canonManifest(v as JsonObject, path);
      return;
  }
}

/**
 * The unit of a cell's value (SPEC 7.1, units.md 3). Order: the cell (structure, canonical
 * form), fn_hash against the descriptor (E_FN_HASH_MISMATCH), the descriptor (structure,
 * canonical form), then substitution.
 */
export function cellUnit(desc: JsonValue, cell: JsonValue, fnHash: (d: JsonValue) => string): string | null {
  structCell(cell, 'cell', false);
  canonCell(cell as JsonObject, 'cell');
  if (fnHash(desc) !== (cell as JsonObject).fn_hash) fail('E_FN_HASH_MISMATCH', 'the descriptor does not hash to cell.fn_hash', 'descriptor');
  structFunction(desc, 'descriptor');
  canonFunction(desc as JsonObject, 'descriptor');
  const sig = (desc as JsonObject).signature as JsonObject;
  return resolveUnit(sig.returns, (cell as JsonObject).args as JsonObject, 'descriptor.signature.returns', 'cell.args');
}

/** Receipt step 2 only: true when the receipt has the right members and JSON types. */
export function receiptStructure(v: JsonValue): void {
  structReceipt(v, '$');
}

/** Receipt steps 3 and 4, after receiptStructure has passed. */
export function receiptCanonicalAndConsistent(v: JsonValue): void {
  canonReceipt(v as JsonObject, '$');
  consistency(v as JsonObject, '$');
}

/**
 * Infer the kind of an object from its members when the caller gives none: a receipt has
 * `sig`, `proto` or `computed_by`; a manifest `members`; a version slice `from` or `to` (a
 * slice object with markers or ranges is not inferred: pass kind "slice"); a descriptor
 * `signature` or `code`; a cell `fn_hash`; a cell
 * reference `fn`, `ns` or `args`; a typed scalar `type` or `value`. Anything else is E_SCHEMA.
 */
export function inferKind(v: JsonValue): Exclude<Kind, 'jcs'> {
  if (!isObject(v)) fail('E_SCHEMA', 'cannot infer the kind of a non-object; pass kind', '$');
  const h = (k: string) => has(v, k);
  if (h('sig') || h('proto') || h('computed_by')) return 'receipt';
  if (h('members')) return 'manifest';
  if (h('from') || h('to')) return 'slice';
  if (h('signature') || h('code')) return 'function';
  if (h('fn_hash')) return 'cell';
  if (h('fn') || h('ns') || h('args')) return 'ref';
  if (h('type') || h('value')) return 'scalar';
  fail('E_SCHEMA', 'cannot infer the kind from the members; pass kind', '$');
}
