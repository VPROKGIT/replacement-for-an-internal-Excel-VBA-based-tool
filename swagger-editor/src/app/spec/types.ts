import { isObject, toPointer } from './json-path';
import { schemaSummary } from './labels';

/*
 * The "type" of something as a single choice in a list: text, a number, one of the document's
 * data types, a list of those... - what the type pickers of the WS and data type screens offer.
 *
 * Two flavours: a schema (a body, a response, a field of a data type) may be any of them,
 * data types included; a non-body parameter or header only a plain value or a list of plain values,
 * as the specification says. The type sits in a schema object for the first, and directly on the
 * parameter for the second, which is why applying a choice comes in two versions.
 */

export const PRIMITIVES = ['string', 'integer', 'number', 'boolean'] as const;

export interface TypeChoice {
    key: string;
    label: string;
}

/** Choices for a schema: plain values, objects, the document's data types, and lists of each. */
export function schemaChoices(dataTypes: string[]): TypeChoice[] {
    return [
        ...PRIMITIVES.map(t => ({ key: 'prim:' + t, label: t })),
        { key: 'prim:object', label: 'object' },
        ...dataTypes.map(name => ({ key: 'ref:' + name, label: name })),
        ...PRIMITIVES.map(t => ({ key: 'arr:' + t, label: `list of ${t}` })),
        ...dataTypes.map(name => ({ key: 'arr-ref:' + name, label: `list of ${name}` })),
    ];
}

/** Choices for a query, path, header or form parameter: plain values only (and files for forms). */
export function parameterChoices(isForm = false): TypeChoice[] {
    return [
        ...PRIMITIVES.map(t => ({ key: 'prim:' + t, label: t })),
        ...(isForm ? [{ key: 'prim:file', label: 'file' }] : []),
        ...PRIMITIVES.map(t => ({ key: 'arr:' + t, label: `list of ${t}` })),
    ];
}

export function refTo(name: string): string {
    return '#' + toPointer(['definitions', name]);
}

function refName(ref: unknown): string | null {
    const prefix = '#/definitions/';
    if (typeof ref !== 'string' || !ref.startsWith(prefix) || ref.slice(prefix.length).includes('/')) {
        return null;
    }
    return ref.slice(prefix.length).replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * The choice a schema (or parameter) currently corresponds to, or null when it is something the
 * list cannot express (an inline object with fields, a nested list, allOf...) - shown as "custom".
 */
export function choiceOf(value: unknown): string | null {
    if (!isObject(value)) {
        return null;
    }
    const name = refName(value['$ref']);
    if (name !== null) {
        return 'ref:' + name;
    }
    const type = value['type'];
    if (type === 'array') {
        const items = value['items'];
        if (!isObject(items)) {
            return null;
        }
        const itemName = refName(items['$ref']);
        if (itemName !== null) {
            return 'arr-ref:' + itemName;
        }
        return typeof items['type'] === 'string' && (PRIMITIVES as readonly string[]).includes(items['type'])
            && !isObject(items['items']) && !isObject(items['properties']) ? 'arr:' + items['type'] : null;
    }
    if (typeof type === 'string' && ([...PRIMITIVES, 'file'] as string[]).includes(type)) {
        return 'prim:' + type;
    }
    if (type === 'object' && !isObject(value['properties']) && value['allOf'] === undefined && value['additionalProperties'] === undefined) {
        return 'prim:object';
    }
    return null;
}

/** A short text for a schema the list cannot express. */
export function customLabel(value: unknown): string {
    return 'custom: ' + (schemaSummary(value) || 'see all fields');
}

const SCHEMA_TYPE_KEYS = ['$ref', 'type', 'format', 'items', 'properties', 'additionalProperties', 'allOf', 'required', 'discriminator'];
const PARAM_TYPE_KEYS = ['type', 'format', 'items', 'collectionFormat'];

/** A schema with the type part replaced by the choice; its description, example... are kept. */
export function applyToSchema(current: unknown, key: string): Record<string, unknown> {
    return replaceKeys(current, SCHEMA_TYPE_KEYS, typePart(key), true);
}

/** A non-body parameter (or header) with its type replaced by the choice; name, in, description... kept. */
export function applyToParameter(current: unknown, key: string): Record<string, unknown> {
    return replaceKeys(current, PARAM_TYPE_KEYS, typePart(key), false);
}

/**
 * The object with `remove` keys taken out and `part` put where the first of them was, so the
 * file keeps its order; with no such key, `part` goes first (schemas) or last (parameters).
 */
function replaceKeys(current: unknown, remove: string[], part: Record<string, unknown>, firstIfNew: boolean): Record<string, unknown> {
    const entries = isObject(current) ? Object.entries(current) : [];
    const out: Record<string, unknown> = {};
    const hasAny = entries.some(([k]) => remove.includes(k));
    if (!hasAny && firstIfNew) {
        Object.assign(out, part);
    }
    let placed = !hasAny;
    for (const [k, v] of entries) {
        if (remove.includes(k)) {
            if (!placed) {
                Object.assign(out, part);
                placed = true;
            }
            continue;
        }
        out[k] = v;
    }
    if (!hasAny && !firstIfNew) {
        Object.assign(out, part);
    }
    return out;
}

function typePart(key: string): Record<string, unknown> {
    const [kind, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    switch (kind) {
        case 'ref':
            return { $ref: refTo(name) };
        case 'arr':
            return { type: 'array', items: { type: name } };
        case 'arr-ref':
            return { type: 'array', items: { $ref: refTo(name) } };
        default:
            return { type: name };
    }
}
