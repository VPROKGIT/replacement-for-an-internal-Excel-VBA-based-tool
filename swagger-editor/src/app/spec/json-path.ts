/*
 * Addressing a place in the document: a path is the list of keys and indexes from the root, e.g.
 * ['paths', '/pets/{id}', 'get', 'parameters', 0]. Pointers are the same thing as a string
 * ("/paths/~1pets~1{id}/get/parameters/0", RFC 6901), used as map keys and in "$ref" values.
 */

export type Segment = string | number;
export type Path = readonly Segment[];

export function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function escapeSegment(segment: Segment): string {
    return String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
}

export function unescapeSegment(segment: string): string {
    return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

export function toPointer(path: Path): string {
    return path.map(s => '/' + escapeSegment(s)).join('');
}

/** A pointer back to a path. Segments that are digits stay strings: getAt treats both alike. */
export function fromPointer(pointer: string): string[] {
    if (pointer === '' || pointer === '#') {
        return [];
    }
    return pointer.replace(/^#/, '').split('/').slice(1).map(unescapeSegment);
}

export function getAt(root: unknown, path: Path): unknown {
    let value: unknown = root;
    for (const segment of path) {
        if (Array.isArray(value)) {
            value = value[Number(segment)];
        } else if (isObject(value)) {
            value = Object.prototype.hasOwnProperty.call(value, segment) ? value[String(segment)] : undefined;
        } else {
            return undefined;
        }
    }
    return value;
}

export function samePath(a: Path | null, b: Path | null): boolean {
    return a !== null && b !== null && a.length === b.length && a.every((s, i) => String(s) === String(b[i]));
}

export function startsWith(path: Path, prefix: Path): boolean {
    return prefix.length <= path.length && prefix.every((s, i) => String(s) === String(path[i]));
}

export function deepEqual(a: unknown, b: unknown): boolean {
    if (a === b) {
        return true;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
    }
    if (isObject(a) && isObject(b)) {
        const ka = Object.keys(a);
        const kb = Object.keys(b);
        return ka.length === kb.length && ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
    }
    return false;
}
