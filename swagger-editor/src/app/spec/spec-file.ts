import { Document, isAlias, isMap, isPair, isScalar, isSeq, parseDocument } from 'yaml';
import { isObject } from './json-path';

/*
 * Reading a Swagger file (JSON or YAML) and writing it back so that only what was edited changes.
 *
 * JSON: written with the indentation, line endings and key order the file already had.
 * YAML: the parsed YAML document is kept, and on save only the parts whose values changed are
 * replaced in it - so comments, quoting style, anchors and layout of everything else survive.
 */

export type FileKind = 'json' | 'yaml';

export interface JsonFormat {
    prefix: string;
    suffix: string;
    indent: string;
    base: string;
    eol: '\n' | '\r\n';
}

export interface ParsedFile {
    kind: FileKind;
    /** The document as plain data: what the editor works on. */
    data: Record<string, unknown>;
    json?: JsonFormat;
    yaml?: Document;
    yamlOptions?: { indent: number; indentSeq: boolean; flowCollectionPadding: boolean; eol: '\n' | '\r\n' };
}

export class SpecError extends Error {
}

export function detectJsonFormat(text: string): JsonFormat {
    const prefix = /^[\uFEFF\s]*/.exec(text)![0];
    const suffix = text.length > prefix.length ? /\s*$/.exec(text)![0] : '';
    const body = text.slice(prefix.length, text.length - suffix.length);
    const eol = body.includes('\r\n') ? '\r\n' : '\n';
    const lines = body.split(/\r?\n/);
    if (lines.length < 2) {
        return { prefix, suffix, indent: '', base: '', eol };
    }
    const leading = (line: string) => /^[ \t]*/.exec(line)![0];
    const base = leading(lines[lines.length - 1]);
    const second = leading(lines[1]);
    const indent = second.startsWith(base) && second.length > base.length ? second.slice(base.length) : second;
    return { prefix, suffix, indent: indent || '  ', base: indent ? base : '', eol };
}

function detectYamlOptions(text: string): NonNullable<ParsedFile['yamlOptions']> {
    const lines = text.split(/\r?\n/);
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    let indent = 2;
    let indentSeq = true;
    for (let i = 0; i < lines.length - 1; i++) {
        const own = /^( *)[^\s#-][^:]*:\s*(#.*)?$/.exec(lines[i]); // "key:" opening a block
        if (!own) {
            continue;
        }
        const next = /^( *)(-\s)?/.exec(lines[i + 1])!;
        const step = next[1].length - own[1].length;
        if (next[2] && step === 0) {
            indentSeq = false;
        } else if (step > 0 && !next[2]) {
            indent = step;
            break;
        }
    }
    // Inline lists and objects: "[a, b]" or "[ a, b ]", whichever the file uses more.
    const padded = (text.match(/[:-] [[{] [^\s\]}]/g) ?? []).length;
    const tight = (text.match(/[:-] [[{][^\s\]}]/g) ?? []).length;
    return { indent, indentSeq, flowCollectionPadding: padded > tight, eol };
}

export function looksLikeYaml(text: string, fileName = ''): boolean {
    if (/\.ya?ml$/i.test(fileName)) {
        return true;
    }
    if (/\.json$/i.test(fileName)) {
        return false;
    }
    return !/^[\uFEFF\s]*[{[]/.test(text);
}

/** Reads a file and checks it is a Swagger 2.0 document. Throws a SpecError saying why not. */
export function parseSpec(text: string, fileName = ''): ParsedFile {
    let parsed: ParsedFile;
    if (looksLikeYaml(text, fileName)) {
        const doc = parseDocument(text, { prettyErrors: true, uniqueKeys: true });
        if (doc.errors.length > 0) {
            throw new SpecError('This is not valid YAML: ' + doc.errors[0].message);
        }
        const data = doc.toJS({ maxAliasCount: 1000 });
        parsed = { kind: 'yaml', data, yaml: doc, yamlOptions: detectYamlOptions(text) };
    } else {
        let data: unknown;
        try {
            data = JSON.parse(text.replace(/^\uFEFF/, ''));
        } catch (e) {
            throw new SpecError('This is not valid JSON: ' + (e instanceof Error ? e.message : String(e)));
        }
        parsed = { kind: 'json', data: data as Record<string, unknown>, json: detectJsonFormat(text) };
    }
    checkVersion(parsed.data);
    return parsed;
}

function checkVersion(data: unknown): asserts data is Record<string, unknown> {
    if (!isObject(data)) {
        throw new SpecError('This file is not a Swagger document: it should be an object with "swagger": "2.0" at the top.');
    }
    if (typeof data['openapi'] === 'string') {
        throw new SpecError(
            `This is an OpenAPI ${data['openapi']} document. This editor handles Swagger / OpenAPI 2.0 only for now.`);
    }
    if (data['swagger'] !== '2.0') {
        throw new SpecError(
            data['swagger'] === undefined
                ? 'This file is not a Swagger document: "swagger": "2.0" is missing at the top.'
                : `This file says "swagger": ${JSON.stringify(data['swagger'])}. Only version "2.0" is supported.`);
    }
}

export function serializeSpec(parsed: ParsedFile, data: unknown): string {
    if (parsed.kind === 'yaml') {
        return serializeYaml(parsed, data);
    }
    const format = parsed.json!;
    let out = JSON.stringify(data, null, format.indent);
    if (format.base) {
        out = out.split('\n').map((line, i) => (i === 0 ? line : format.base + line)).join('\n');
    }
    if (format.eol === '\r\n') {
        out = out.replace(/\n/g, '\r\n');
    }
    return format.prefix + out + format.suffix;
}

/** A new document written the way this editor writes new files. */
export function newSpecText(data: unknown, kind: FileKind): string {
    if (kind === 'json') {
        return JSON.stringify(data, null, 2) + '\n';
    }
    return new Document(data).toString({ lineWidth: 0 });
}

// --- YAML: change only what changed -----------------------------------------------------------------

function serializeYaml(parsed: ParsedFile, data: unknown): string {
    const doc = parsed.yaml!.clone();
    doc.contents = sync(doc, doc.contents, data) as any;
    const options = parsed.yamlOptions!;
    let out = doc.toString({
        lineWidth: 0, indent: options.indent, indentSeq: options.indentSeq, flowCollectionPadding: options.flowCollectionPadding,
    });
    if (options.eol === '\r\n') {
        out = out.replace(/\r?\n/g, '\r\n');
    }
    return out;
}

function keyOf(pair: { key: unknown }): string {
    return isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
}

/** Makes the YAML node hold `value`, reusing (and so keeping the look of) whatever did not change. */
function sync(doc: Document, node: unknown, value: unknown): unknown {
    if (node && (isMap(node) || isSeq(node) || isScalar(node) || isAlias(node))) {
        // Compared as text, so a change of key order (moving a path up) counts as a change.
        const current = (node as any).toJS(doc, { maxAliasCount: 1000 });
        if (JSON.stringify(current) === JSON.stringify(value)) {
            return node;
        }
    }
    if (isMap(node) && isObject(value)) {
        const pairs = node.items.filter(isPair);
        const byKey = new Map(pairs.map(pair => [keyOf(pair), pair]));
        // Status codes are usually written as bare numbers (200:); a new one follows suit.
        const numericKeys = pairs.some(pair => isScalar(pair.key) && typeof pair.key.value === 'number');
        node.items = Object.keys(value).map(key => {
            const pair = byKey.get(key);
            if (pair) {
                pair.value = sync(doc, pair.value, value[key]) as any;
                return pair;
            }
            return doc.createPair(numericKeys && /^[1-9][0-9]*$/.test(key) ? Number(key) : key, value[key]);
        });
        return node;
    }
    if (isSeq(node) && Array.isArray(value)) {
        node.items = value.map((item, i) => (i < node.items.length ? sync(doc, node.items[i], item) : doc.createNode(item))) as any;
        return node;
    }
    // Same kind of plain value: keep the node (and its quoting) when the type stays the same.
    if (isScalar(node) && !isObject(value) && !Array.isArray(value) && typeof node.value === typeof value) {
        node.value = value;
        return node;
    }
    return doc.createNode(value);
}
