import { findRefs } from './checks';
import { Path, Segment, getAt, isObject, toPointer } from './json-path';
import { Schema, concrete, resolve, schemaAt, types } from './schema-nav';

/*
 * Changes to a document. Each works in place on the data it is given (the store hands it a copy),
 * keeps key order where it can, and keeps references consistent: renaming a model, a shared
 * parameter or response updates every "$ref" to it; renaming a security scheme updates every
 * security requirement that names it.
 */

export const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch'] as const;

/** The sections whose entries are referred to by "$ref". */
const REFERABLE = new Set(['definitions', 'parameters', 'responses']);

function container(root: unknown, path: Path): Record<string, unknown> | unknown[] {
    const value = getAt(root, path);
    if (!isObject(value) && !Array.isArray(value)) {
        throw new Error(`Nothing to change at ${toPointer(path) || 'the top'}.`);
    }
    return value;
}

export function setAt(root: unknown, path: Path, value: unknown): void {
    if (path.length === 0) {
        throw new Error('The whole document cannot be replaced this way.');
    }
    const parent = container(root, path.slice(0, -1));
    const key = path[path.length - 1];
    if (Array.isArray(parent)) {
        parent[Number(key)] = value;
    } else {
        parent[String(key)] = value;
    }
}

/** Creates the missing objects on the way, so a field can be set on an object that is not there yet. */
export function setDeep(root: unknown, path: Path, value: unknown): void {
    let node: any = root;
    for (const segment of path.slice(0, -1)) {
        if (node[segment] === undefined) {
            node[segment] = {};
        }
        node = node[segment];
    }
    node[path[path.length - 1]] = value;
}

export function deleteAt(root: unknown, path: Path): void {
    const parent = container(root, path.slice(0, -1));
    const key = path[path.length - 1];
    if (Array.isArray(parent)) {
        parent.splice(Number(key), 1);
    } else {
        delete parent[String(key)];
    }
}

/** Puts a new key after the existing ones, or right after `after` when given. */
export function addEntry(root: unknown, mapPath: Path, key: string, value: unknown, after?: string): void {
    const map = getAt(root, mapPath);
    if (map === undefined) {
        setDeep(root, mapPath, {});
    }
    const target = container(root, mapPath);
    if (Array.isArray(target)) {
        throw new Error('This is a list, not a set of named entries.');
    }
    if (Object.prototype.hasOwnProperty.call(target, key)) {
        throw new Error(`"${key}" already exists here.`);
    }
    const entries = Object.entries(target);
    const at = after === undefined ? entries.length : entries.findIndex(([k]) => k === after) + 1;
    entries.splice(at, 0, [key, value]);
    replaceEntries(target, entries);
}

export function appendItem(root: unknown, listPath: Path, value: unknown): number {
    if (getAt(root, listPath) === undefined) {
        setDeep(root, listPath, []);
    }
    const list = container(root, listPath);
    if (!Array.isArray(list)) {
        throw new Error('This is a set of named entries, not a list.');
    }
    list.push(value);
    return list.length - 1;
}

function replaceEntries(target: Record<string, unknown>, entries: [string, unknown][]): void {
    for (const key of Object.keys(target)) {
        delete target[key];
    }
    for (const [key, value] of entries) {
        target[key] = value;
    }
}

/** Moves a list item or a named entry one place up (-1) or down (+1). False when it cannot. */
export function moveEntry(root: unknown, parentPath: Path, key: Segment, direction: -1 | 1): boolean {
    const parent = container(root, parentPath);
    if (Array.isArray(parent)) {
        const from = Number(key);
        const to = from + direction;
        if (to < 0 || to >= parent.length) {
            return false;
        }
        [parent[from], parent[to]] = [parent[to], parent[from]];
        return true;
    }
    const entries = Object.entries(parent);
    const from = entries.findIndex(([k]) => k === String(key));
    const to = from + direction;
    if (from < 0 || to < 0 || to >= entries.length) {
        return false;
    }
    [entries[from], entries[to]] = [entries[to], entries[from]];
    replaceEntries(parent, entries);
    return true;
}

/**
 * Renames a named entry in place (same position). For models, shared parameters and responses,
 * every "$ref" to it follows; for security schemes, every requirement that names it. Returns how
 * many references were updated.
 */
export function renameEntry(root: unknown, mapPath: Path, oldKey: string, newKey: string): number {
    if (oldKey === newKey) {
        return 0;
    }
    const map = container(root, mapPath);
    if (Array.isArray(map)) {
        throw new Error('List items have no names to change.');
    }
    if (newKey.trim() === '') {
        throw new Error('The name cannot be empty.');
    }
    if (Object.prototype.hasOwnProperty.call(map, newKey)) {
        throw new Error(`"${newKey}" already exists here.`);
    }
    replaceEntries(map, Object.entries(map).map(([k, v]) => [k === oldKey ? newKey : k, v]));

    let updated = 0;
    if (mapPath.length === 1 && REFERABLE.has(String(mapPath[0]))) {
        const oldPointer = '#' + toPointer([mapPath[0], oldKey]);
        const newPointer = '#' + toPointer([mapPath[0], newKey]);
        for (const use of findRefs(root)) {
            if (use.ref === oldPointer || use.ref.startsWith(oldPointer + '/')) {
                setAt(root, use.path, newPointer + use.ref.slice(oldPointer.length));
                updated++;
            }
        }
    }
    if (mapPath.length === 1 && mapPath[0] === 'securityDefinitions') {
        for (const list of securityLists(root)) {
            for (const requirement of list) {
                if (isObject(requirement) && oldKey in requirement) {
                    replaceEntries(requirement, Object.entries(requirement).map(([k, v]) => [k === oldKey ? newKey : k, v]));
                    updated++;
                }
            }
        }
    }
    return updated;
}

function securityLists(root: unknown): unknown[][] {
    const out: unknown[][] = [];
    if (!isObject(root)) {
        return out;
    }
    if (Array.isArray(root['security'])) {
        out.push(root['security']);
    }
    for (const item of Object.values(isObject(root['paths']) ? root['paths'] : {})) {
        for (const method of HTTP_METHODS) {
            const operation = isObject(item) ? item[method] : undefined;
            if (isObject(operation) && Array.isArray(operation['security'])) {
                out.push(operation['security']);
            }
        }
    }
    return out;
}

/** Where a model, shared parameter or response is used: the paths of the "$ref"s to it. */
export function usesOf(root: unknown, path: Path): Segment[][] {
    if (path.length !== 2 || !REFERABLE.has(String(path[0]))) {
        return [];
    }
    const pointer = '#' + toPointer(path);
    return findRefs(root).filter(r => r.ref === pointer || r.ref.startsWith(pointer + '/')).map(r => r.path.slice(0, -1));
}

// --- starting values for new things --------------------------------------------------------------

export function newDocument(title = 'New API'): Record<string, unknown> {
    return {
        swagger: '2.0',
        info: { title, version: '1.0.0' },
        paths: {},
    };
}

export function newOperation(): Record<string, unknown> {
    return { summary: '', responses: { '200': { description: 'OK' } } };
}

/**
 * A sensible first value for a new entry or item at `path` (which does not exist yet): what the
 * specification requires there, filled in so the document stays valid where it can.
 */
export function newValueAt(root: unknown, path: Path): unknown {
    const parent = path[path.length - 2];
    const key = path[path.length - 1];
    const top = path[0];

    if (top === 'paths' && path.length === 2) {
        return {};
    }
    if (top === 'paths' && path.length === 3 && (HTTP_METHODS as readonly string[]).includes(String(key))) {
        return newOperation();
    }
    if (parent === 'responses') {
        return { description: '' };
    }
    if (parent === 'parameters' || (top === 'parameters' && path.length === 2)) {
        return { name: 'param', in: 'query', type: 'string' };
    }
    if ((top === 'definitions' && path.length === 2)) {
        return { type: 'object', properties: {} };
    }
    if (parent === 'properties' || key === 'items' || key === 'schema' || key === 'additionalProperties') {
        return { type: 'string' };
    }
    if (top === 'securityDefinitions' && path.length === 2) {
        return { type: 'apiKey', name: 'api_key', in: 'header' };
    }
    if (parent === 'tags') {
        return { name: 'tag' };
    }
    if (parent === 'security') {
        return {};
    }
    if (parent === 'headers') {
        return { type: 'string' };
    }
    if (String(key).startsWith('x-')) {
        return '';
    }

    // Otherwise: from the schema, with its mandatory fields filled in.
    const parentSchema = schemaAt(root, path.slice(0, -1));
    const own = parentSchema ? concrete(childOf(parentSchema, key), undefined) : {};
    return fromSchema(own);
}

function childOf(parent: Schema, key: Segment): Schema {
    if (typeof key === 'number') {
        return isObject(parent['items']) ? (parent['items'] as Schema) : {};
    }
    return (parent['properties']?.[key] as Schema) ?? (isObject(parent['additionalProperties']) ? parent['additionalProperties'] : {});
}

function fromSchema(schema: Schema, depth = 0): unknown {
    const s = resolve(schema);
    if (Array.isArray(s['enum'])) {
        return s['enum'][0];
    }
    switch (types(s)[0]) {
        case 'string':
            return '';
        case 'integer':
        case 'number':
            return 0;
        case 'boolean':
            return false;
        case 'array':
            return [];
    }
    const out: Record<string, unknown> = {};
    if (depth < 3) {
        for (const key of s['required'] ?? []) {
            out[key] = fromSchema(concrete(s['properties']?.[key] ?? {}, undefined), depth + 1);
        }
    }
    return out;
}
