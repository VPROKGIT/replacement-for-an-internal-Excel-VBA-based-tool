import { Path, isObject } from './json-path';
import { Schema, nameOf } from './schema-nav';

/* Names and one-line summaries for what the screens show. */

const KIND_NAMES: Record<string, string> = {
    info: 'Info', contact: 'Contact', license: 'License', paths: 'Paths', pathItem: 'Path', operation: 'Operation',
    definitions: 'Models', parameterDefinitions: 'Shared parameters', responseDefinitions: 'Shared responses',
    bodyParameter: 'Body parameter', headerParameterSubSchema: 'Header parameter', queryParameterSubSchema: 'Query parameter',
    formDataParameterSubSchema: 'Form parameter', pathParameterSubSchema: 'Path parameter', responses: 'Responses',
    response: 'Response', headers: 'Headers', header: 'Header', schema: 'Schema', fileSchema: 'File', primitivesItems: 'Items',
    jsonReference: 'Reference', tag: 'Tag', externalDocs: 'External docs', securityDefinitions: 'Security schemes',
    basicAuthenticationSecurity: 'Basic auth', apiKeySecurity: 'API key', oauth2ImplicitSecurity: 'OAuth2 (implicit)',
    oauth2PasswordSecurity: 'OAuth2 (password)', oauth2ApplicationSecurity: 'OAuth2 (application)',
    oauth2AccessCodeSecurity: 'OAuth2 (access code)', oauth2Scopes: 'Scopes', securityRequirement: 'Security requirement',
    xml: 'XML', examples: 'Examples',
};

export function kindName(schema: Schema | null, path: Path): string {
    if (path.length === 0) {
        return 'API';
    }
    const name = schema ? nameOf(schema) : undefined;
    if (name && KIND_NAMES[name]) {
        return KIND_NAMES[name];
    }
    const key = String(path[path.length - 1]);
    const known: Record<string, string> = {
        tags: 'Tags', security: 'Security', parameters: 'Parameters', properties: 'Properties', schemes: 'Schemes',
        consumes: 'Consumes', produces: 'Produces', required: 'Required', enum: 'Allowed values', allOf: 'All of',
        scopes: 'Scopes',
    };
    return known[key] ?? (typeof path[path.length - 1] === 'number' ? 'Item' : key);
}

export const METHOD_ORDER = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch'];

function refName(ref: unknown): string {
    const text = String(ref);
    return text.startsWith('#/') ? text.slice(text.lastIndexOf('/') + 1).replace(/~1/g, '/').replace(/~0/g, '~') : text;
}

/** "string (date)", "array of Book", "→ Error", "object, 3 properties", "enum: a, b". */
export function schemaSummary(value: unknown): string {
    if (!isObject(value)) {
        return '';
    }
    if (typeof value['$ref'] === 'string') {
        return '→ ' + refName(value['$ref']);
    }
    if (Array.isArray(value['allOf'])) {
        return 'all of ' + value['allOf'].map(part => schemaSummary(part) || '{…}').join(' + ');
    }
    const type = value['type'];
    if (type === 'array') {
        return 'array of ' + (schemaSummary(value['items']) || 'anything');
    }
    let text = Array.isArray(type) ? type.join(' | ') : typeof type === 'string' ? type : '';
    if (typeof value['format'] === 'string') {
        text += ` (${value['format']})`;
    }
    if (Array.isArray(value['enum'])) {
        text += (text ? ': ' : '') + value['enum'].map(v => String(v)).join(', ');
    }
    if (isObject(value['properties'])) {
        const count = Object.keys(value['properties']).length;
        text = (text || 'object') + `, ${count} propert${count === 1 ? 'y' : 'ies'}`;
    }
    return text || 'any';
}

/** A short description of a value, for a row in a list. */
export function summary(path: Path, value: unknown): string {
    if (!isObject(value)) {
        if (Array.isArray(value)) {
            return value.length === 0 ? 'empty' : value.every(v => typeof v !== 'object') ? value.join(', ') : `${value.length} item(s)`;
        }
        return value === undefined ? '' : String(value);
    }
    if (typeof value['$ref'] === 'string') {
        return '→ ' + refName(value['$ref']);
    }
    const key = String(path[path.length - 1]);
    if (path[0] === 'paths' && path.length === 3 && METHOD_ORDER.includes(key)) {
        return String(value['summary'] || value['operationId'] || '');
    }
    if (path[0] === 'paths' && path.length === 2) {
        return METHOD_ORDER.filter(m => m in value).map(m => m.toUpperCase()).join(' ');
    }
    if (typeof value['in'] === 'string' && 'name' in value) {
        const type = value['in'] === 'body' ? schemaSummary(value['schema']) : schemaSummary(value);
        return [value['in'], type, value['required'] === true ? 'required' : null].filter(Boolean).join(' · ');
    }
    if (typeof value['description'] === 'string' && (path[path.length - 2] === 'responses' || path[0] === 'responses')) {
        return value['description'] + (value['schema'] ? ' \u00b7 ' + schemaSummary(value['schema']) : '');
    }
    if (path[0] === 'securityDefinitions' && path.length === 2) {
        return [value['type'], value['flow'], value['in']].filter(Boolean).join(' · ');
    }
    if ('type' in value || 'properties' in value || 'items' in value || 'allOf' in value || 'enum' in value) {
        return schemaSummary(value);
    }
    if (typeof value['name'] === 'string') {
        return value['name'] + (typeof value['description'] === 'string' ? ' - ' + value['description'] : '');
    }
    const keys = Object.keys(value);
    // A security requirement: each scheme with the scopes it needs.
    if (path[path.length - 2] === 'security' && keys.length > 0 && keys.every(k => Array.isArray(value[k]))) {
        return keys.map(k => {
            const scopes = value[k] as unknown[];
            return scopes.length > 0 ? `${k}: ${scopes.join(', ')}` : `${k} (no scopes)`;
        }).join(' + ');
    }
    return keys.length === 0 ? 'empty' : keys.slice(0, 5).join(', ') + (keys.length > 5 ? ', …' : '');
}

/** What to call a list item: a parameter by its name, a tag by its name, others by number. */
export function itemLabel(value: unknown, index: number): string {
    if (isObject(value)) {
        if (typeof value['$ref'] === 'string') {
            return refName(value['$ref']);
        }
        if (typeof value['name'] === 'string' && value['name'] !== '') {
            return value['name'];
        }
        const keys = Object.keys(value);
        if (keys.length > 0 && keys.length <= 2 && keys.every(k => Array.isArray(value[k]))) {
            return keys.join(' + '); // a security requirement
        }
    }
    return `#${index + 1}`;
}
