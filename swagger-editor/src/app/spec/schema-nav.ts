import draft04 from 'ajv-draft-04/dist/refs/json-schema-draft-04.json';
import swagger20 from 'swagger-schema-official/schema.json';
import { Path, Segment, deepEqual, getAt, isObject } from './json-path';

/*
 * Finding out what the OpenAPI 2.0 specification says about any place in a document: which
 * fields an object may have, which are mandatory, what kind of value each takes. Everything here
 * is read from the official JSON Schema of the specification (swagger-schema-official), so the
 * forms and checks follow the specification itself rather than a hand-written copy of it.
 *
 * Where the specification allows several shapes (a parameter is "body" or "query" or...; a
 * response is an object or a $ref), the shape that fits the value best is chosen - the same choice
 * for the forms and for the checks, so the two never disagree.
 */

export type Schema = Record<string, any>;

export const SWAGGER_SCHEMA = swagger20 as Schema;
export const DRAFT04_SCHEMA = draft04 as Schema;

const SWAGGER_ID = 'http://swagger.io/v2/schema.json#';
const DRAFT04_ID = 'http://json-schema.org/draft-04/schema#';

/** Which root document a schema object belongs to, for resolving its "#/..." references. */
const rootOf = new WeakMap<object, Schema>();
/** The definition a schema object is ("operation", "parameter", "schema", ...), if it is one. */
const definitionName = new WeakMap<object, string>();

function index(root: Schema): void {
    const walk = (node: unknown) => {
        if (typeof node === 'object' && node !== null && !rootOf.has(node)) {
            rootOf.set(node, root);
            Object.values(node).forEach(walk);
        }
    };
    walk(root);
    for (const [name, def] of Object.entries(root['definitions'] ?? {})) {
        if (isObject(def)) {
            definitionName.set(def, name);
        }
    }
}
index(SWAGGER_SCHEMA);
index(DRAFT04_SCHEMA);

function follow(root: Schema, pointer: string): Schema | undefined {
    let node: any = root;
    for (const part of pointer.split('/').slice(1)) {
        node = node?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    return isObject(node) ? (node as Schema) : undefined;
}

/** Follows "$ref"s until a schema with content. */
export function resolve(schema: Schema | boolean | undefined): Schema {
    let current: Schema | boolean | undefined = schema;
    for (let depth = 0; depth < 20 && isObject(current) && typeof current['$ref'] === 'string'; depth++) {
        const ref = current['$ref'] as string;
        const root = ref.startsWith(DRAFT04_ID) ? DRAFT04_SCHEMA
            : ref.startsWith(SWAGGER_ID) ? SWAGGER_SCHEMA
                : rootOf.get(current) ?? SWAGGER_SCHEMA;
        current = follow(root, ref.slice(ref.indexOf('#') + 1));
    }
    if (current === true || current === undefined) {
        return {};
    }
    if (current === false) {
        return { not: {} };
    }
    return current;
}

export function nameOf(schema: Schema): string | undefined {
    return definitionName.get(schema);
}

/** The JSON type of a value, the way JSON Schema names it. */
export function jsonType(value: unknown): string {
    if (value === null) {
        return 'null';
    }
    if (Array.isArray(value)) {
        return 'array';
    }
    if (typeof value === 'number') {
        return Number.isInteger(value) ? 'integer' : 'number';
    }
    return typeof value;
}

export function types(schema: Schema): string[] {
    const t = schema['type'];
    return t === undefined ? [] : Array.isArray(t) ? t : [t];
}

export function typeMatches(schema: Schema, value: unknown): boolean {
    const allowed = types(schema);
    if (allowed.length === 0) {
        return true;
    }
    const actual = jsonType(value);
    return allowed.includes(actual) || (actual === 'integer' && allowed.includes('number'));
}

export function patternFor(schema: Schema, key: string): Schema | undefined {
    for (const [pattern, sub] of Object.entries(schema['patternProperties'] ?? {})) {
        if (new RegExp(pattern).test(key)) {
            return sub as Schema;
        }
    }
    return undefined;
}

/** How well a value fits a schema: the higher the better, negative when it plainly does not. */
export function fit(schema: Schema | undefined, value: unknown, depth = 0): number {
    const s = resolve(schema);
    const branches: Schema[] | undefined = s['oneOf'] ?? s['anyOf'];
    if (branches && depth < 6) {
        return Math.max(...branches.map(b => fit(b, value, depth + 1)));
    }
    let score = 0;
    if (s['type'] !== undefined) {
        if (!typeMatches(s, value)) {
            return -10;
        }
        score += 2;
    }
    if (Array.isArray(s['enum'])) {
        return s['enum'].some((e: unknown) => deepEqual(e, value)) ? score + 5 : -10;
    }
    if (isObject(value)) {
        for (const key of s['required'] ?? []) {
            score += key in value ? 2 : -3;
        }
        const properties: Schema = s['properties'] ?? {};
        for (const [key, sub] of Object.entries(properties)) {
            if (!(key in value)) {
                continue;
            }
            score += 1;
            const r = resolve(sub as Schema);
            if (Array.isArray(r['enum'])) {
                score += r['enum'].some((e: unknown) => deepEqual(e, value[key])) ? 4 : -6;
            }
        }
        if (s['additionalProperties'] === false) {
            for (const key of Object.keys(value)) {
                if (!(key in properties) && !patternFor(s, key)) {
                    score -= 2;
                }
            }
        }
    }
    return score;
}

/**
 * The schema to use for a value: references followed, "allOf" merged, and for "oneOf"/"anyOf"
 * the alternative that fits the value best.
 */
export function concrete(schema: Schema | undefined, value: unknown): Schema {
    let s = resolve(schema);
    for (let depth = 0; depth < 6; depth++) {
        const branches: Schema[] | undefined = s['oneOf'] ?? s['anyOf'];
        if (branches) {
            const scores = branches.map(b => fit(b, value));
            const best = branches[scores.indexOf(Math.max(...scores))];
            const chosen = resolve(best);
            // Keep the wrapper's own constraints (e.g. nonBodyParameter's "required") alongside.
            s = mergeInto(chosen, s, ['oneOf', 'anyOf']);
            continue;
        }
        if (Array.isArray(s['allOf'])) {
            let merged: Schema = { ...s };
            delete merged['allOf'];
            for (const part of s['allOf']) {
                merged = mergeInto(merged, concrete(part, value), []);
            }
            s = merged;
            continue;
        }
        break;
    }
    return s;
}

/** `extra`'s constraints added to `base` without losing base's identity when nothing is added. */
function mergeInto(base: Schema, extra: Schema, skip: string[]): Schema {
    const keys = ['required', 'properties', 'patternProperties', 'type', 'description', 'title'].filter(k => {
        if (skip.includes(k) || extra[k] === undefined) {
            return false;
        }
        // Lists and field sets are combined; anything else only fills a gap.
        return base[k] === undefined || k === 'required' || k === 'properties' || k === 'patternProperties';
    });
    if (keys.length === 0) {
        return base;
    }
    const merged: Schema = { ...base };
    for (const key of keys) {
        if (key === 'required') {
            merged['required'] = [...new Set([...(base['required'] ?? []), ...(extra['required'] ?? [])])];
        } else if (key === 'properties' || key === 'patternProperties') {
            merged[key] = { ...(extra[key] ?? {}), ...(base[key] ?? {}) };
        } else {
            merged[key] = extra[key];
        }
    }
    const name = nameOf(base);
    if (name) {
        definitionName.set(merged, name);
    }
    return merged;
}

/**
 * The schema for a key inside an object (or an index inside an array) described by `parent`.
 * Null when the parent does not allow that key at all.
 */
export function childSchema(parent: Schema, key: Segment, parentValue: unknown): Schema | null {
    if (Array.isArray(parentValue)) {
        const items = parent['items'];
        if (Array.isArray(items)) {
            return (items[Number(key)] as Schema) ?? (isObject(parent['additionalItems']) ? parent['additionalItems'] : {});
        }
        return isObject(items) ? (items as Schema) : {};
    }
    const name = String(key);
    const properties: Schema = parent['properties'] ?? {};
    if (Object.prototype.hasOwnProperty.call(properties, name)) {
        return properties[name] as Schema;
    }
    const byPattern = patternFor(parent, name);
    if (byPattern) {
        return byPattern;
    }
    const additional = parent['additionalProperties'];
    if (additional === false) {
        return null;
    }
    return isObject(additional) ? (additional as Schema) : {};
}

/** The schema for the value at `path` in a document (concrete, so the best-fitting shape). */
export function schemaAt(root: unknown, path: Path): Schema | null {
    const raw = rawSchemaAt(root, path);
    return raw === null ? null : concrete(raw, getAt(root, path));
}

/** The schema for the value at `path` before choosing among its alternatives. */
export function rawSchemaAt(root: unknown, path: Path): Schema | null {
    let raw: Schema = SWAGGER_SCHEMA;
    let value: unknown = root;
    for (const segment of path) {
        const child = childSchema(concrete(raw, value), segment, value);
        if (child === null) {
            return null;
        }
        value = getAt(value, [segment]);
        raw = child;
    }
    return raw;
}

/**
 * Every value a field may take across the alternatives of its object. A parameter is one of five
 * shapes, each allowing a single "in"; offered together they let the author switch between them.
 */
export function alternativeValues(schema: Schema | null, key: string): unknown[] {
    const out: unknown[] = [];
    const visit = (s: Schema | undefined, depth: number) => {
        const r = resolve(s);
        const branches: Schema[] | undefined = r['oneOf'] ?? r['anyOf'];
        if (branches && depth < 6) {
            branches.forEach(b => visit(b, depth + 1));
            return;
        }
        const values = resolve(r['properties']?.[key])['enum'];
        if (Array.isArray(values)) {
            values.forEach(v => out.some(o => deepEqual(o, v)) || out.push(v));
        }
    };
    if (schema) {
        visit(schema, 0);
    }
    return out;
}

// --- what kind of form control a field needs -----------------------------------------------------

export type FieldKind =
    | 'enum'          // pick one of a fixed list
    | 'boolean'
    | 'number'
    | 'text'
    | 'longtext'      // descriptions: Markdown in OpenAPI
    | 'ref'           // a "$ref" to something else in the document
    | 'enumList'      // several of a fixed list (schemes)
    | 'textList'      // a list of strings (consumes, tags, required)
    | 'object'        // an object with known fields: opened on its own
    | 'map'           // an object of named entries (paths, definitions, responses, properties)
    | 'list'          // an array of objects (parameters, tags, security)
    | 'any';          // anything at all (default, example, enum, extensions): edited as JSON

const LONG_TEXT = new Set(['description']);

export function fieldKind(key: string, schema: Schema | null, value: unknown): FieldKind {
    if (key === '$ref') {
        return 'ref';
    }
    const s = concrete(schema ?? {}, value);
    if (Array.isArray(s['enum'])) {
        return 'enum';
    }
    const t = types(s);
    if (t.length === 1) {
        switch (t[0]) {
            case 'boolean':
                return 'boolean';
            case 'integer':
            case 'number':
                return 'number';
            case 'string':
                return LONG_TEXT.has(key) ? 'longtext' : 'text';
            case 'array': {
                const items = concrete(isObject(s['items']) ? s['items'] : {}, Array.isArray(value) ? value[0] : undefined);
                if (Array.isArray(items['enum'])) {
                    return 'enumList';
                }
                if (types(items).length === 1 && types(items)[0] === 'string') {
                    return 'textList';
                }
                return isStructured(items) ? 'list' : 'any';
            }
            case 'object':
                return isMap(s) ? 'map' : 'object';
        }
    }
    if (isStructured(s)) {
        return isMap(s) ? 'map' : 'object';
    }
    if (isObject(value)) {
        return 'object';
    }
    if (Array.isArray(value)) {
        return value.every(v => typeof v === 'string') ? 'textList' : 'any';
    }
    return 'any';
}

/** An object schema whose entries are named by the author rather than fixed by the specification. */
export function isMap(schema: Schema): boolean {
    const fixed = Object.keys(schema['properties'] ?? {}).length;
    const patterns = Object.keys(schema['patternProperties'] ?? {}).filter(p => p !== '^x-');
    return fixed === 0 && (patterns.length > 0 || isObject(schema['additionalProperties']));
}

function isStructured(schema: Schema): boolean {
    return types(schema).includes('object') || schema['properties'] !== undefined
        || schema['patternProperties'] !== undefined || isObject(schema['additionalProperties'])
        || schema['oneOf'] !== undefined || schema['anyOf'] !== undefined || schema['allOf'] !== undefined;
}

/** The fixed list of values a field allows, if any. */
export function enumOf(schema: Schema | null, value: unknown): unknown[] | null {
    const s = concrete(schema ?? {}, value);
    return Array.isArray(s['enum']) ? s['enum'] : null;
}

export function itemEnumOf(schema: Schema | null): unknown[] | null {
    const s = concrete(schema ?? {}, undefined);
    const items = concrete(isObject(s['items']) ? s['items'] : {}, undefined);
    return Array.isArray(items['enum']) ? items['enum'] : null;
}

export function describe(schema: Schema | null): string | null {
    if (!schema) {
        return null;
    }
    const s = resolve(schema);
    return (schema['description'] as string) ?? (s['description'] as string) ?? null;
}
