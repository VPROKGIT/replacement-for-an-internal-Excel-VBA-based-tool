import { checkDocument, schemaIssues, semanticIssues } from './checks';
import { addEntry, deleteAt, moveEntry, newDocument, newValueAt, renameEntry, setAt, usesOf } from './edits';
import { getAt } from './json-path';
import { SAMPLE_YAML } from './sample';
import { alternativeValues, fieldKind, nameOf, rawSchemaAt, schemaAt } from './schema-nav';
import { SpecError, newSpecText, parseSpec, serializeSpec } from './spec-file';

function sample() {
    return parseSpec(SAMPLE_YAML, 'library-api.yaml');
}

function clone<T>(value: T): T {
    return structuredClone(value);
}

function messages(data: unknown): string[] {
    return checkDocument(data).map(i => `${i.level} ${'/' + i.path.join('/')}: ${i.message}`);
}

describe('reading and writing', () => {
    it('writes an untouched YAML file back byte for byte, comments included', () => {
        const parsed = sample();
        expect(serializeSpec(parsed, parsed.data)).toBe(SAMPLE_YAML);
    });

    it('changes only the edited line in YAML, keeping comments, quotes and flow lists', () => {
        const parsed = sample();
        const data = clone(parsed.data);
        setAt(data, ['paths', '/books', 'get', 'summary'], 'List all books');
        const before = SAMPLE_YAML.split('\n');
        const after = serializeSpec(parsed, data).split('\n');
        expect(after.length).toBe(before.length);
        expect(after.filter((line, i) => line !== before[i])).toEqual(['      summary: List all books']);
    });

    it('keeps unquoted status codes as they were when responses change', () => {
        const parsed = sample();
        const data = clone(parsed.data);
        addEntry(data, ['paths', '/books/{bookId}', 'get', 'responses'], '410', { description: 'Gone' });
        const out = serializeSpec(parsed, data);
        expect(out).toContain('        200:\n          description: The book');
        expect(out).toContain('        410:\n          description: Gone');
        expect(parseSpec(out, 'x.yaml').data).toEqual(data);
    });

    it('moves a path in YAML, and the file reads back the same as the data', () => {
        const parsed = sample();
        const data = clone(parsed.data);
        moveEntry(data, ['paths'], '/loans', -1);
        const out = serializeSpec(parsed, data);
        expect(Object.keys(parseSpec(out, 'x.yaml').data['paths'] as object)).toEqual(['/books', '/loans', '/books/{bookId}']);
        expect(out).toContain('# Library API - a made-up example');
        expect(out).toContain('x-audit: true # recorded in the audit log');
    });

    it('writes JSON back with the file\'s own indentation and line endings', () => {
        const json = JSON.stringify(sample().data, null, 4).split('\n').map((l, i) => (i === 0 ? l : '    ' + l)).join('\r\n');
        const parsed = parseSpec(json, 'api.json');
        expect(parsed.kind).toBe('json');
        expect(serializeSpec(parsed, parsed.data)).toBe(json);
        const data = clone(parsed.data);
        setAt(data, ['info', 'version'], '2.0.0');
        const changed = serializeSpec(parsed, data).split('\r\n').filter((l, i) => l !== json.split('\r\n')[i]);
        expect(changed).toEqual(['            "version": "2.0.0",']);
    });

    it('refuses what is not a Swagger 2.0 document, saying why', () => {
        expect(() => parseSpec('openapi: 3.0.3\ninfo: {}\npaths: {}', 'a.yaml')).toThrowMatching(e => e instanceof SpecError && /OpenAPI 3\.0\.3/.test(e.message));
        expect(() => parseSpec('{"hello": 1}', 'a.json')).toThrowError(/"swagger": "2.0" is missing/);
        expect(() => parseSpec('swagger: "1.2"', 'a.yaml')).toThrowError(/Only version "2.0"/);
        expect(() => parseSpec('{ broken', 'a.json')).toThrowError(/not valid JSON/);
        expect(() => parseSpec('a: [1, 2', 'a.yaml')).toThrowError(/not valid YAML/);
    });

    it('writes a new document that reads back as valid', () => {
        for (const kind of ['json', 'yaml'] as const) {
            const parsed = parseSpec(newSpecText(newDocument(), kind), kind === 'json' ? 'a.json' : 'a.yaml');
            expect(checkDocument(parsed.data)).toEqual([]);
        }
    });
});

describe('the specification at any place', () => {
    const data = sample().data;

    it('knows what each place in the document is', () => {
        expect(nameOf(schemaAt(data, ['paths', '/books', 'get'])!)).toBe('operation');
        expect(nameOf(schemaAt(data, ['paths', '/books', 'post', 'parameters', 0])!)).toBe('bodyParameter');
        expect(nameOf(schemaAt(data, ['paths', '/books', 'get', 'parameters', 1])!)).toBe('queryParameterSubSchema');
        expect(nameOf(schemaAt(data, ['paths', '/books', 'get', 'parameters', 0])!)).toBe('jsonReference');
        expect(nameOf(schemaAt(data, ['paths', '/loans', 'post', 'parameters', 0])!)).toBe('formDataParameterSubSchema');
        expect(nameOf(schemaAt(data, ['paths', '/books/{bookId}', 'get', 'responses', '200'])!)).toBe('response');
        expect(nameOf(schemaAt(data, ['definitions', 'Loan'])!)).toBe('schema');
        expect(nameOf(schemaAt(data, ['securityDefinitions', 'oauth'])!)).toBe('oauth2AccessCodeSecurity');
        expect(schemaAt(data, ['info', 'nonsense'])).toBeNull();
    });

    it('picks the right control for each field', () => {
        const operation = schemaAt(data, ['paths', '/books', 'get'])!;
        expect(fieldKind('summary', operation['properties']['summary'], 'x')).toBe('text');
        expect(fieldKind('description', operation['properties']['description'], undefined)).toBe('longtext');
        expect(fieldKind('deprecated', operation['properties']['deprecated'], undefined)).toBe('boolean');
        expect(fieldKind('schemes', operation['properties']['schemes'], undefined)).toBe('enumList');
        expect(fieldKind('tags', operation['properties']['tags'], undefined)).toBe('textList');
        expect(fieldKind('parameters', operation['properties']['parameters'], undefined)).toBe('list');
        expect(fieldKind('responses', operation['properties']['responses'], undefined)).toBe('map');
        const root = schemaAt(data, [])!;
        expect(fieldKind('info', root['properties']['info'], data['info'])).toBe('object');
        expect(fieldKind('paths', root['properties']['paths'], data['paths'])).toBe('map');
        const query = schemaAt(data, ['paths', '/books', 'get', 'parameters', 1])!;
        expect(fieldKind('in', query['properties']['in'], 'query')).toBe('enum');
        expect(fieldKind('$ref', {}, '#/x')).toBe('ref');
    });

    it('offers every alternative for the fields that tell them apart', () => {
        expect(alternativeValues(rawSchemaAt(data, ['paths', '/books', 'get', 'parameters', 1]), 'in'))
            .toEqual(['body', 'header', 'formData', 'query', 'path']);
        expect(alternativeValues(rawSchemaAt(data, ['securityDefinitions', 'oauth']), 'type')).toEqual(['basic', 'apiKey', 'oauth2']);
        expect(alternativeValues(rawSchemaAt(data, ['securityDefinitions', 'oauth']), 'flow'))
            .toEqual(['implicit', 'password', 'application', 'accessCode']);
    });
});

describe('checks', () => {
    it('finds nothing wrong with the sample', () => {
        expect(messages(sample().data)).toEqual([]);
    });

    it('agrees with a complete validator on what breaks the specification', () => {
        const data = clone(sample().data);
        delete (data['info'] as any)['version'];
        (data['paths'] as any)['/books']['get']['parameters'][1]['in'] = 'cookie';
        (data['paths'] as any)['/books']['get']['nonsense'] = 1;
        (data['paths'] as any)['/loans']['post']['responses'] = { 'x-only': true };
        (data as any)['schemes'] = ['https', 'gopher'];
        const found = schemaIssues(data).map(i => `/${i.path.join('/')}: ${i.message}`);
        expect(found).toContain('/info: "version" is required here.');
        expect(found).toContain('/paths//books/get/nonsense: "nonsense" is not a field the specification allows here.');
        expect(found).toContain('/paths//loans/post/responses: An operation needs at least one response: a status code such as "200", or "default".');
        expect(found.some(f => f.startsWith('/schemes/1: "1" should be one of: "http", "https", "ws", "wss"'))).toBeTrue();
        expect(found.some(f => f.startsWith('/paths//books/get/parameters/1'))).toBeTrue();
    });

    it('finds broken references, undeclared path parameters, duplicates and unknown security schemes', () => {
        const data = clone(sample().data) as any;
        data.paths['/books'].get.responses['200'].schema.items.$ref = '#/definitions/Bok';
        delete data.paths['/books/{bookId}'].parameters;
        data.paths['/loans'].post.operationId = 'listBooks';
        data.paths['/loans'].post.security = [{ basic: [] }];
        data.paths['/books'].post.security = [{ oauth: ['admin'] }];
        data.definitions.Loan.required.push('returned');
        const found = semanticIssues(data).map(i => `${i.level} /${i.path.join('/')}: ${i.message}`);
        expect(found).toContain('error /paths//books/get/responses/200/schema/items/$ref: "#/definitions/Bok" points to nothing in this document.');
        expect(found).toContain('error /paths//books/{bookId}/get: The path has "{bookId}", but no parameter with "in": "path" and "name": "bookId" applies to this operation.');
        expect(found).toContain('error /paths//loans/post/operationId: operationId "listBooks" is used by 2 operations; it must be unique.');
        expect(found).toContain('error /paths//loans/post/security/0/basic: Security scheme "basic" is not defined in "securityDefinitions".');
        expect(found).toContain('warning /paths//books/post/security/0/oauth: Scope "admin" is not one of the scopes of "oauth".');
        expect(found).toContain('warning /definitions/Loan/required/2: "returned" is listed as required but is not one of the properties.');
        expect(found).toContain('warning /parameters/bookId: "bookId" is not used anywhere in this document.');
    });
});

describe('changes', () => {
    it('renaming a model updates every reference to it', () => {
        const data = clone(sample().data);
        const updated = renameEntry(data, ['definitions'], 'Book', 'Volume');
        expect(updated).toBe(3);
        expect(Object.keys(data['definitions'] as object)).toEqual(['NewBook', 'Volume', 'Loan', 'Error']);
        expect(getAt(data, ['paths', '/books', 'post', 'responses', '201', 'schema', '$ref'])).toBe('#/definitions/Volume');
        expect(checkDocument(data)).toEqual([]);
        expect(usesOf(data, ['definitions', 'Volume']).length).toBe(3);
    });

    it('renaming a security scheme updates the requirements that name it', () => {
        const data = clone(sample().data);
        expect(renameEntry(data, ['securityDefinitions'], 'apiKey', 'key')).toBe(1);
        expect(getAt(data, ['security', 0])).toEqual({ key: [] });
        expect(checkDocument(data)).toEqual([]);
    });

    it('refuses a name that is taken', () => {
        const data = clone(sample().data);
        expect(() => renameEntry(data, ['definitions'], 'Book', 'Loan')).toThrowError(/already exists/);
    });

    it('new paths, operations, parameters and models start valid', () => {
        const data = clone(sample().data);
        addEntry(data, ['paths'], '/authors', newValueAt(data, ['paths', '/authors']));
        addEntry(data, ['paths', '/authors'], 'get', newValueAt(data, ['paths', '/authors', 'get']));
        addEntry(data, ['definitions'], 'Author', newValueAt(data, ['definitions', 'Author']));
        addEntry(data, ['definitions', 'Author', 'properties'], 'name', newValueAt(data, ['definitions', 'Author', 'properties', 'name']));
        const params = getAt(data, ['paths', '/books', 'get', 'parameters']) as unknown[];
        params.push(newValueAt(data, ['paths', '/books', 'get', 'parameters', params.length]));
        expect(messages(data)).toEqual(['warning /definitions/Author: "Author" is not used anywhere in this document.']);
    });

    it('deletes and moves list items', () => {
        const data = clone(sample().data);
        moveEntry(data, ['paths', '/books', 'get', 'parameters'], 0, 1);
        expect(getAt(data, ['paths', '/books', 'get', 'parameters', 0, 'name'])).toBe('author');
        deleteAt(data, ['paths', '/books', 'get', 'parameters', 0]);
        expect((getAt(data, ['paths', '/books', 'get', 'parameters']) as unknown[]).length).toBe(1);
    });
});
