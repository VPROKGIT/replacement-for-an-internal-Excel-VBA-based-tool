import Ajv from 'ajv-draft-04';
import { Path, Segment, deepEqual, fromPointer, getAt, isObject, toPointer } from './json-path';
import { SWAGGER_SCHEMA, Schema, childSchema, concrete, jsonType, typeMatches, types } from './schema-nav';

/*
 * What is wrong with a document, in two layers:
 *  - against the specification: the official OpenAPI 2.0 JSON Schema (mandatory fields, allowed
 *    values, unknown fields). Messages come from walking the schema here, so they name the field
 *    and agree with the forms; ajv, a complete JSON Schema validator, double-checks the result.
 *  - beyond what a JSON Schema can say: references that point at nothing, path parameters that
 *    are not declared, duplicate operationIds, unknown security schemes, unused models.
 */

export interface Issue {
    path: Segment[];
    level: 'error' | 'warning';
    message: string;
}

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch'] as const;

export function checkDocument(data: unknown): Issue[] {
    return [...schemaIssues(data), ...semanticIssues(data)];
}

// --- against the specification ------------------------------------------------------------------

let ajvValidate: ((data: unknown) => boolean) & { errors?: any[] | null } | undefined;

function ajv() {
    ajvValidate ??= new Ajv({ allErrors: true, strict: false, validateFormats: false }).compile(SWAGGER_SCHEMA);
    return ajvValidate;
}

export function schemaIssues(data: unknown): Issue[] {
    const own: Issue[] = [];
    walk(SWAGGER_SCHEMA, data, [], own);
    const validate = ajv();
    if (validate(data)) {
        // The complete validator is satisfied: anything found above would be a mistake of ours.
        return [];
    }
    if (own.length > 0) {
        return own;
    }
    // Should not happen; but never claim "no problems" when the validator disagrees.
    const seen = new Set<string>();
    return (validate.errors ?? [])
        .map(e => ({ path: fromPointer(e.instancePath), level: 'error' as const, message: `Not valid per the specification: ${e.message}.` }))
        .filter(issue => {
            const key = toPointer(issue.path) + issue.message;
            return !seen.has(key) && seen.add(key);
        });
}

function label(path: Path): string {
    return path.length === 0 ? 'The document' : `"${path[path.length - 1]}"`;
}

const TYPE_WORDS: Record<string, string> = {
    string: 'text', integer: 'a whole number', number: 'a number', boolean: 'true or false',
    array: 'a list', object: 'an object', null: 'null',
};

function walk(schema: Schema, value: unknown, path: Segment[], out: Issue[]): void {
    const s = concrete(schema, value);
    const error = (message: string, at: Segment[] = path) => out.push({ path: at, level: 'error', message });

    if (s['not'] !== undefined) {
        const probe: Issue[] = [];
        walk(s['not'], value, path, probe);
        if (probe.length === 0) {
            error(path[path.length - 1] === 'responses'
                ? 'An operation needs at least one response: a status code such as "200", or "default".'
                : `${label(path)} is not allowed in this form.`);
            return;
        }
    }
    if (s['type'] !== undefined && !typeMatches(s, value)) {
        error(`${label(path)} should be ${types(s).map(t => TYPE_WORDS[t] ?? t).join(' or ')}, not ${TYPE_WORDS[jsonType(value)] ?? jsonType(value)}.`);
        return;
    }
    if (Array.isArray(s['enum']) && !s['enum'].some((e: unknown) => deepEqual(e, value))) {
        error(`${label(path)} should be one of: ${s['enum'].map((e: unknown) => JSON.stringify(e)).join(', ')}.`);
        return;
    }
    if (typeof value === 'string') {
        if (typeof s['minLength'] === 'number' && value.length < s['minLength']) {
            error(`${label(path)} should be at least ${s['minLength']} character(s) long.`);
        }
        if (typeof s['maxLength'] === 'number' && value.length > s['maxLength']) {
            error(`${label(path)} should be at most ${s['maxLength']} character(s) long.`);
        }
        if (typeof s['pattern'] === 'string' && !new RegExp(s['pattern']).test(value)) {
            error(`${label(path)} does not have the expected form (${s['pattern']}).`);
        }
    }
    if (typeof value === 'number') {
        const min = s['minimum'];
        const max = s['maximum'];
        if (typeof min === 'number' && (s['exclusiveMinimum'] ? value <= min : value < min)) {
            error(`${label(path)} should be ${s['exclusiveMinimum'] ? 'more than' : 'at least'} ${min}.`);
        }
        if (typeof max === 'number' && (s['exclusiveMaximum'] ? value >= max : value > max)) {
            error(`${label(path)} should be ${s['exclusiveMaximum'] ? 'less than' : 'at most'} ${max}.`);
        }
        if (typeof s['multipleOf'] === 'number' && s['multipleOf'] > 0 && Math.abs(value / s['multipleOf'] - Math.round(value / s['multipleOf'])) > 1e-9) {
            error(`${label(path)} should be a multiple of ${s['multipleOf']}.`);
        }
    }
    if (Array.isArray(value)) {
        if (typeof s['minItems'] === 'number' && value.length < s['minItems']) {
            error(`${label(path)} should have at least ${s['minItems']} item(s).`);
        }
        if (typeof s['maxItems'] === 'number' && value.length > s['maxItems']) {
            error(`${label(path)} should have at most ${s['maxItems']} item(s).`);
        }
        if (s['uniqueItems'] === true) {
            value.forEach((item, i) => {
                if (value.findIndex(other => deepEqual(other, item)) < i) {
                    error(`This item appears twice in ${label(path)}.`, [...path, i]);
                }
            });
        }
        value.forEach((item, i) => {
            const child = childSchema(s, i, value);
            if (child) {
                walk(child, item, [...path, i], out);
            }
        });
        return;
    }
    if (isObject(value)) {
        for (const key of s['required'] ?? []) {
            if (!(key in value)) {
                error(`"${key}" is required here.`);
            }
        }
        const count = Object.keys(value).length;
        if (typeof s['minProperties'] === 'number' && count < s['minProperties']) {
            error(`${label(path)} should have at least ${s['minProperties']} entr${s['minProperties'] === 1 ? 'y' : 'ies'}.`);
        }
        if (typeof s['maxProperties'] === 'number' && count > s['maxProperties']) {
            error(`${label(path)} should have at most ${s['maxProperties']} entries.`);
        }
        for (const [key, child] of Object.entries(value)) {
            const childSch = childSchema(s, key, value);
            if (childSch === null) {
                error(`"${key}" is not a field the specification allows here.`, [...path, key]);
            } else {
                walk(childSch, child, [...path, key], out);
            }
        }
    }
}

// --- beyond the schema ---------------------------------------------------------------------------

interface RefUse {
    path: Segment[];
    ref: string;
}

/** Every "$ref" in the document, with where it is. */
export function findRefs(data: unknown): RefUse[] {
    const out: RefUse[] = [];
    const visit = (value: unknown, path: Segment[]) => {
        if (Array.isArray(value)) {
            value.forEach((v, i) => visit(v, [...path, i]));
        } else if (isObject(value)) {
            for (const [key, v] of Object.entries(value)) {
                if (key === '$ref' && typeof v === 'string') {
                    out.push({ path: [...path, key], ref: v });
                } else if (!key.startsWith('x-')) {
                    visit(v, [...path, key]);
                }
            }
        }
    };
    visit(data, []);
    return out;
}

/** What a "$ref" found at this place is expected to point at, when the place says. */
function expectedTarget(path: Segment[]): string | null {
    const parent = path[path.length - 3];
    const owner = path[path.length - 2];
    if (parent === 'parameters' && typeof owner === 'number') {
        return 'parameters';
    }
    if (parent === 'responses' && path[0] === 'paths') {
        return 'responses';
    }
    if (owner === 'schema' || owner === 'items' || parent === 'properties' || owner === 'additionalProperties'
        || parent === 'allOf' || path[0] === 'definitions') {
        return 'definitions';
    }
    return null;
}

function resolveLocal(data: unknown, value: unknown): unknown {
    if (isObject(value) && typeof value['$ref'] === 'string' && value['$ref'].startsWith('#/')) {
        return getAt(data, fromPointer(value['$ref']));
    }
    return value;
}

export function semanticIssues(data: unknown): Issue[] {
    const issues: Issue[] = [];
    const error = (path: Segment[], message: string) => issues.push({ path, level: 'error', message });
    const warn = (path: Segment[], message: string) => issues.push({ path, level: 'warning', message });
    if (!isObject(data)) {
        return issues;
    }

    // References.
    const refs = findRefs(data);
    for (const { path, ref } of refs) {
        if (!ref.startsWith('#')) {
            warn(path, `"${ref}" points to another file; this editor does not open or check it.`);
            continue;
        }
        const target = fromPointer(ref);
        if (getAt(data, target) === undefined) {
            error(path, `"${ref}" points to nothing in this document.`);
            continue;
        }
        const expected = expectedTarget(path);
        if (expected && target[0] !== expected) {
            warn(path, `"${ref}" should point to something under "${expected}" here.`);
        }
    }

    // Shared definitions nobody uses.
    const used = new Set(refs.map(r => r.ref));
    for (const section of ['definitions', 'parameters', 'responses']) {
        const entries = data[section];
        if (!isObject(entries)) {
            continue;
        }
        for (const name of Object.keys(entries)) {
            const pointer = '#' + toPointer([section, name]);
            if (![...used].some(r => r === pointer || r.startsWith(pointer + '/'))) {
                warn([section, name], `"${name}" is not used anywhere in this document.`);
            }
        }
    }

    const securityDefinitions = isObject(data['securityDefinitions']) ? data['securityDefinitions'] : {};
    const checkSecurity = (list: unknown, path: Segment[]) => {
        if (!Array.isArray(list)) {
            return;
        }
        list.forEach((requirement, i) => {
            if (!isObject(requirement)) {
                return;
            }
            for (const [name, scopes] of Object.entries(requirement)) {
                const scheme = securityDefinitions[name];
                if (!isObject(scheme)) {
                    error([...path, i, name], `Security scheme "${name}" is not defined in "securityDefinitions".`);
                } else if (scheme['type'] === 'oauth2') {
                    const known = isObject(scheme['scopes']) ? scheme['scopes'] : {};
                    for (const scope of Array.isArray(scopes) ? scopes : []) {
                        if (!(String(scope) in known)) {
                            warn([...path, i, name], `Scope "${scope}" is not one of the scopes of "${name}".`);
                        }
                    }
                } else if (Array.isArray(scopes) && scopes.length > 0) {
                    error([...path, i, name], `"${name}" is not an OAuth2 scheme, so its list of scopes must be empty.`);
                }
            }
        });
    };
    checkSecurity(data['security'], ['security']);

    // Operations.
    const paths = isObject(data['paths']) ? data['paths'] : {};
    const operationIds = new Map<string, Segment[][]>();
    const templates = new Map<string, string>();
    for (const [route, item] of Object.entries(paths)) {
        if (!isObject(item) || route.startsWith('x-')) {
            continue;
        }
        const normalized = route.replace(/\{[^}]*\}/g, '{}');
        const clash = templates.get(normalized);
        if (clash !== undefined) {
            warn(['paths', route], `"${route}" is the same path as "${clash}" with different parameter names.`);
        } else {
            templates.set(normalized, route);
        }
        const inTemplate = [...route.matchAll(/\{([^}]+)\}/g)].map(m => m[1]);
        const pathLevel = Array.isArray(item['parameters']) ? item['parameters'] : [];
        checkParameterList(data, pathLevel, ['paths', route, 'parameters'], issues);

        for (const method of METHODS) {
            const operation = item[method];
            if (!isObject(operation)) {
                continue;
            }
            const opPath: Segment[] = ['paths', route, method];
            if (typeof operation['operationId'] === 'string') {
                operationIds.set(operation['operationId'], [...(operationIds.get(operation['operationId']) ?? []), opPath]);
            }
            const own = Array.isArray(operation['parameters']) ? operation['parameters'] : [];
            checkParameterList(data, own, [...opPath, 'parameters'], issues);
            checkSecurity(operation['security'], [...opPath, 'security']);

            // The parameters that apply: the path's, unless the operation redefines them.
            const effective = new Map<string, { param: Record<string, unknown>; path: Segment[] }>();
            pathLevel.forEach((p, i) => addParam(effective, resolveLocal(data, p), ['paths', route, 'parameters', i]));
            own.forEach((p, i) => addParam(effective, resolveLocal(data, p), [...opPath, 'parameters', i]));
            const declared = [...effective.values()].filter(e => e.param['in'] === 'path');
            for (const name of inTemplate) {
                if (!declared.some(e => e.param['name'] === name)) {
                    error(opPath, `The path has "{${name}}", but no parameter with "in": "path" and "name": "${name}" applies to this operation.`);
                }
            }
            for (const e of declared) {
                if (!inTemplate.includes(String(e.param['name']))) {
                    error(e.path, `Path parameter "${e.param['name']}" does not appear in the path "${route}".`);
                }
            }
            const consumes = operation['consumes'] ?? data['consumes'];
            const usesForm = [...effective.values()].some(e => e.param['in'] === 'formData');
            if (usesForm && Array.isArray(consumes)
                && !consumes.some(c => c === 'multipart/form-data' || c === 'application/x-www-form-urlencoded')) {
                warn(opPath, 'Form parameters need "consumes" to include "multipart/form-data" or "application/x-www-form-urlencoded".');
            }
        }
    }
    for (const [id, places] of operationIds) {
        if (places.length > 1) {
            places.forEach(place => error([...place, 'operationId'], `operationId "${id}" is used by ${places.length} operations; it must be unique.`));
        }
    }

    // Models: "required" names properties that exist.
    const visitSchemas = (schema: unknown, path: Segment[]) => {
        if (!isObject(schema)) {
            return;
        }
        if (Array.isArray(schema['required']) && isObject(schema['properties']) && schema['allOf'] === undefined) {
            schema['required'].forEach((name, i) => {
                if (!(String(name) in (schema['properties'] as object))) {
                    warn([...path, 'required', i], `"${name}" is listed as required but is not one of the properties.`);
                }
            });
        }
        if (isObject(schema['properties'])) {
            for (const [name, sub] of Object.entries(schema['properties'])) {
                visitSchemas(sub, [...path, 'properties', name]);
            }
        }
        visitSchemas(schema['items'], [...path, 'items']);
        if (Array.isArray(schema['allOf'])) {
            schema['allOf'].forEach((sub, i) => visitSchemas(sub, [...path, 'allOf', i]));
        }
    };
    if (isObject(data['definitions'])) {
        for (const [name, schema] of Object.entries(data['definitions'])) {
            visitSchemas(schema, ['definitions', name]);
        }
    }
    return issues;
}

function addParam(map: Map<string, { param: Record<string, unknown>; path: Segment[] }>, param: unknown, path: Segment[]) {
    if (isObject(param)) {
        map.set(`${param['in']}|${param['name']}`, { param, path });
    }
}

function checkParameterList(data: unknown, list: unknown[], path: Segment[], issues: Issue[]): void {
    const seen = new Map<string, number>();
    let bodies = 0;
    let forms = 0;
    list.forEach((raw, i) => {
        const param = resolveLocal(data, raw);
        if (!isObject(param)) {
            return;
        }
        const key = `${param['in']}|${param['name']}`;
        if (seen.has(key)) {
            issues.push({ path: [...path, i], level: 'error', message: `Parameter "${param['name']}" (${param['in']}) is listed twice.` });
        }
        seen.set(key, i);
        bodies += param['in'] === 'body' ? 1 : 0;
        forms += param['in'] === 'formData' ? 1 : 0;
    });
    if (bodies > 1) {
        issues.push({ path, level: 'error', message: 'There can be only one "body" parameter.' });
    }
    if (bodies > 0 && forms > 0) {
        issues.push({ path, level: 'error', message: '"body" and "formData" parameters cannot be used together.' });
    }
}
