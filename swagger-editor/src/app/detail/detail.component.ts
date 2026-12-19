import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { EditorStore } from '../editor.store';
import { Issue, findRefs } from '../spec/checks';
import { HTTP_METHODS, usesOf } from '../spec/edits';
import { Segment, getAt, isObject, samePath } from '../spec/json-path';
import { METHOD_ORDER, itemLabel, kindName, summary } from '../spec/labels';
import {
    FieldKind, Schema, alternativeValues, childSchema, concrete, describe, enumOf, fieldKind, isMap, itemEnumOf, nameOf,
    patternFor, rawSchemaAt, schemaAt,
} from '../spec/schema-nav';

export interface Field {
    key: string;
    path: Segment[];
    kind: FieldKind;
    schema: Schema | null;
    value: unknown;
    present: boolean;
    required: boolean;
    hint: string | null;
    options: unknown[] | null;
    issues: Issue[];
    /** Not a field the specification allows here. */
    unknown: boolean;
}

export interface Entry {
    key: Segment;
    label: string;
    path: Segment[];
    summary: string;
    value: unknown;
    method?: string;
    /** A plain value (a scope's description), edited in the row instead of opened. */
    plain: boolean;
    level: 'error' | 'warning' | null;
}

export interface Nested {
    field: Field;
    /** For maps and lists, shown in the page itself. */
    entries: Entry[] | null;
}

/**
 * Fields shown before "Add a field" for objects with many optional ones; every other kind of
 * object shows all its fields.
 */
const PRIMARY: Record<string, string[]> = {
    operation: ['tags', 'summary', 'description', 'operationId', 'deprecated'],
    schema: ['type', 'format', 'description'],
    queryParameterSubSchema: ['name', 'in', 'description', 'required', 'type', 'format', 'items', 'default', 'enum'],
    headerParameterSubSchema: ['name', 'in', 'description', 'required', 'type', 'format', 'items', 'default', 'enum'],
    pathParameterSubSchema: ['name', 'in', 'description', 'required', 'type', 'format', 'items', 'enum'],
    formDataParameterSubSchema: ['name', 'in', 'description', 'required', 'type', 'format', 'items', 'default', 'enum'],
    header: ['description', 'type', 'format', 'items', 'default', 'enum'],
    primitivesItems: ['type', 'format', 'items', 'enum', 'default'],
};

/** What a new key must look like, in words, for the maps whose keys have a required form. */
const KEY_RULES: Record<string, string> = {
    '^/': 'starts with "/", e.g. /orders/{orderId}',
    '^([0-9]{3})$|^(default)$': 'a status code such as 200 or 404, or default',
    '^x-': 'starts with "x-"',
};

@Component({
    selector: 'app-detail',
    standalone: true,
    imports: [NgTemplateOutlet],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './detail.component.html',
    styleUrl: './detail.component.css',
})
export class DetailComponent {
    readonly store = inject(EditorStore);
    readonly methods = HTTP_METHODS;

    readonly tab = signal<'form' | 'source'>('form');
    readonly showAllFields = signal(false);
    readonly fieldErrors = signal<Record<string, string>>({});
    readonly sourceText = signal('');
    readonly sourceError = signal<string | null>(null);
    readonly newKey = signal('');
    readonly newKeyError = signal<string | null>(null);
    readonly newExtension = signal('');

    readonly path = computed(() => this.store.selected());
    readonly value = computed(() => getAt(this.store.data(), this.path()));
    readonly schema = computed(() => schemaAt(this.store.data(), this.path()));
    readonly kind = computed(() => kindName(this.schema(), this.path()));
    readonly title = computed(() => {
        const path = this.path();
        if (path.length === 0) {
            const info = getAt(this.store.data(), ['info']);
            return isObject(info) && typeof info['title'] === 'string' && info['title'] ? info['title'] : 'API';
        }
        const last = path[path.length - 1];
        if (path[0] === 'paths' && path.length === 3 && METHOD_ORDER.includes(String(last))) {
            return String(path[1]); // shown after its method badge: "POST /books"
        }
        return typeof last === 'number' ? itemLabel(this.value(), last) : String(last);
    });
    readonly method = computed(() => {
        const path = this.path();
        return path[0] === 'paths' && path.length === 3 && METHOD_ORDER.includes(String(path[2])) ? String(path[2]) : null;
    });

    /** The container this belongs to, when it can be renamed or moved within it. */
    readonly parent = computed(() => {
        const path = this.path();
        if (path.length < 2) {
            return null;
        }
        const parentPath = path.slice(0, -1);
        const parentValue = getAt(this.store.data(), parentPath);
        const last = path[path.length - 1];
        if (Array.isArray(parentValue)) {
            return { path: parentPath, list: true, renamable: false, index: Number(last), size: parentValue.length };
        }
        if (!isObject(parentValue)) {
            return null;
        }
        const parentSchema = schemaAt(this.store.data(), parentPath);
        // Entries of a map (a path, a model, a response code) have author-chosen names; fields don't.
        const named = parentSchema ? isMap(parentSchema) || (patternFor(parentSchema, String(last)) !== undefined && !String(last).startsWith('x-')) : false;
        const keys = Object.keys(parentValue);
        return named ? { path: parentPath, list: false, renamable: true, index: keys.indexOf(String(last)), size: keys.length } : null;
    });

    readonly breadcrumb = computed(() => {
        const path = this.path();
        const out: { label: string; path: Segment[] }[] = [{ label: 'API', path: [] }];
        for (let i = 1; i < path.length; i++) {
            const prefix = path.slice(0, i);
            const value = getAt(this.store.data(), prefix);
            const last = prefix[prefix.length - 1];
            out.push({ label: typeof last === 'number' ? itemLabel(value, last) : String(last), path: prefix });
        }
        return out;
    });

    readonly pageKind = computed<'object' | 'map' | 'list' | 'textList' | 'any' | 'missing'>(() => {
        const value = this.value();
        const schema = this.schema();
        if (schema === null) {
            return 'any';
        }
        const key = String(this.path()[this.path().length - 1] ?? '');
        const kind = this.path().length === 0 ? 'object' : fieldKind(key, schema, value);
        if (value === undefined) {
            return kind === 'map' || kind === 'list' ? kind : 'missing';
        }
        if (kind === 'map' || kind === 'list' || kind === 'textList' || kind === 'object') {
            return kind;
        }
        return isObject(value) ? 'object' : Array.isArray(value) ? 'list' : 'any';
    });

    readonly issues = computed(() => this.store.issuesUnder(this.path()));

    readonly usedBy = computed(() => usesOf(this.store.data(), this.path()));

    /** Every local reference target, by section, for the "$ref" pickers. */
    readonly refTargets = computed(() => {
        const data = this.store.data() ?? {};
        const out: Record<string, string[]> = {};
        for (const section of ['definitions', 'parameters', 'responses']) {
            const entries = data[section];
            out[section] = isObject(entries) ? Object.keys(entries).map(name => '#/' + section + '/' + name.replace(/~/g, '~0').replace(/\//g, '~1')) : [];
        }
        return out;
    });

    // --- the fields of an object ------------------------------------------------------------------

    private makeField(key: string, parentSchema: Schema, parentValue: Record<string, unknown> | undefined, unknown = false): Field {
        const field = this.fieldAt(this.path(), key, parentSchema, parentValue, unknown);
        // A field that tells the alternatives apart ("in" of a parameter, "type" of a security
        // scheme) offers the values of every alternative, not only of the current one.
        if (field.kind === 'enum' && (field.options?.length ?? 0) <= 1) {
            const all = alternativeValues(this.rawSchema(), key);
            if (all.length > 1) {
                field.options = all;
            }
        }
        return field;
    }

    readonly rawSchema = computed(() => rawSchemaAt(this.store.data(), this.path()));

    private fieldAt(base: Segment[], key: Segment, parentSchema: Schema, parentValue: any, unknown = false): Field {
        const path = [...base, key];
        const value = parentValue?.[key];
        const schema = unknown ? null : childSchema(parentSchema, key, parentValue ?? {});
        const kind = unknown ? 'any' : fieldKind(String(key), schema, value);
        return {
            key: String(key), path, kind, schema, value,
            present: parentValue !== undefined && parentValue !== null && value !== undefined,
            required: (parentSchema['required'] ?? []).includes(key),
            hint: describe(schema),
            options: kind === 'enum' ? enumOf(schema, value) : kind === 'enumList' ? itemEnumOf(schema) : null,
            issues: this.store.issues().filter(i => samePath(i.path, path)),
            unknown,
        };
    }

    readonly objectFields = computed(() => {
        const schema = this.schema();
        const raw = this.value();
        const value = isObject(raw) ? raw : undefined;
        if (!schema || this.pageKind() !== 'object') {
            return { simple: [] as Field[], hidden: [] as Field[], nested: [] as Nested[], addable: [] as Field[], extensions: [] as Field[], unknown: [] as Field[] };
        }
        const name = nameOf(schema);
        const primary = name ? PRIMARY[name] : undefined;
        const keys = Object.keys(schema['properties'] ?? {});
        const simple: Field[] = [];
        const hidden: Field[] = [];
        const nested: Nested[] = [];
        const addable: Field[] = [];
        for (const key of keys) {
            const field = this.makeField(key, schema, value);
            const structured = field.kind === 'object' || field.kind === 'map' || field.kind === 'list';
            if (structured) {
                if (field.present) {
                    nested.push({ field, entries: this.path().length > 0 && field.kind !== 'object' ? this.entriesOf(field.path, field.value, field.kind) : null });
                } else {
                    addable.push(field);
                }
            } else if (field.present || field.required || !primary || primary.includes(key) || this.showAllFields()) {
                simple.push(field);
            } else {
                hidden.push(field);
            }
        }
        const extensions: Field[] = [];
        const unknown: Field[] = [];
        for (const key of Object.keys(value ?? {})) {
            if (keys.includes(key)) {
                continue;
            }
            if (key.startsWith('x-')) {
                extensions.push(this.makeField(key, schema, value));
            } else {
                const allowed = childSchema(schema, key, value) !== null;
                const field = this.makeField(key, schema, value, !allowed);
                if (allowed && (field.kind === 'object' || field.kind === 'map' || field.kind === 'list')) {
                    nested.push({ field, entries: field.kind === 'object' ? null : this.entriesOf(field.path, field.value, field.kind) });
                } else {
                    unknown.push(field);
                }
            }
        }
        return { simple, hidden, nested, addable, extensions, unknown };
    });

    /** The selected value as a field of its parent: for pages that are one value (a list of texts). */
    readonly pageField = computed<Field | null>(() => {
        const path = this.path();
        if (path.length === 0) {
            return null;
        }
        const parentPath = path.slice(0, -1);
        const parentSchema = schemaAt(this.store.data(), parentPath);
        return parentSchema ? this.fieldAt(parentPath, path[path.length - 1], parentSchema, getAt(this.store.data(), parentPath)) : null;
    });

    /** The operations a path may still get, for the "+ GET" buttons. */
    readonly missingMethods = computed(() => {
        const path = this.path();
        const value = this.value();
        if (path[0] !== 'paths' || path.length !== 2 || !isObject(value)) {
            return [];
        }
        return HTTP_METHODS.filter(m => !(m in value));
    });

    // --- the entries of a map or list ------------------------------------------------------------

    entriesOf(path: Segment[], value: unknown, kind: FieldKind | 'map' | 'list'): Entry[] {
        const level = (p: Segment[]) => {
            const issues = this.store.issuesUnder(p);
            return issues.length === 0 ? null : issues.some(i => i.level === 'error') ? 'error' as const : 'warning' as const;
        };
        if (kind === 'list' && Array.isArray(value)) {
            return value.map((item, i) => {
                const p = [...path, i];
                return { key: i, label: itemLabel(item, i), path: p, summary: summary(p, item), value: item, plain: !isObject(item) && !Array.isArray(item), level: level(p) };
            });
        }
        if (isObject(value)) {
            return Object.entries(value).filter(([k]) => !k.startsWith('x-')).map(([k, item]) => {
                const p = [...path, k];
                const method = path[0] === 'paths' && path.length === 2 && METHOD_ORDER.includes(k) ? k : undefined;
                return { key: k, label: k, path: p, summary: summary(p, item), value: item, method, plain: !isObject(item) && !Array.isArray(item), level: level(p) };
            });
        }
        return [];
    }

    readonly pageEntries = computed(() => {
        const kind = this.pageKind();
        return kind === 'map' || kind === 'list' ? this.entriesOf(this.path(), this.value(), kind) : [];
    });

    readonly pageExtensions = computed(() => {
        const value = this.value();
        const schema = this.schema();
        if (this.pageKind() !== 'map' || !isObject(value) || !schema) {
            return [];
        }
        return Object.keys(value).filter(k => k.startsWith('x-')).map(k => this.makeField(k, schema, value));
    });

    /** The rule new keys of this map must follow, in words (null when any name will do). */
    readonly keyRule = computed(() => {
        const schema = this.schema();
        if (!schema) {
            return null;
        }
        const patterns = Object.keys(schema['patternProperties'] ?? {}).filter(p => p !== '^x-');
        return patterns.length > 0 ? patterns.map(p => KEY_RULES[p] ?? `matches ${p}`).join(', or ') : null;
    });

    readonly canAddItems = computed(() => {
        const schema = this.schema();
        if (!schema) {
            return false;
        }
        return this.pageKind() === 'list' || this.pageKind() === 'map';
    });

    constructor() {
        // A new place: back to the form, with fresh source text and no leftover messages.
        effect(() => {
            this.path();
            this.tab.set('form');
            this.showAllFields.set(false);
            this.fieldErrors.set({});
            this.newKey.set('');
            this.newKeyError.set(null);
            this.sourceError.set(null);
        }, { allowSignalWrites: true });
        effect(() => {
            if (this.tab() === 'source') {
                this.sourceText.set(this.toSource(this.value()));
            }
        }, { allowSignalWrites: true });
    }

    // --- reading inputs ---------------------------------------------------------------------------

    private input(event: Event): string {
        return (event.target as HTMLInputElement).value;
    }

    setText(field: Field, event: Event): void {
        const raw = this.input(event);
        this.store.setValue(field.path, raw === '' ? undefined : raw);
    }

    setNumber(field: Field, event: Event): void {
        const raw = this.input(event).trim();
        if (raw === '') {
            this.store.setValue(field.path, undefined);
            return;
        }
        const value = Number(raw);
        if (Number.isFinite(value)) {
            this.store.setValue(field.path, value);
        }
    }

    setBoolean(field: Field, event: Event): void {
        const raw = this.input(event);
        this.store.setValue(field.path, raw === '' ? undefined : raw === 'true');
    }

    /** Enum options are matched by position, so values that are not text keep their type. */
    setEnum(field: Field, event: Event): void {
        const raw = this.input(event);
        this.store.setValue(field.path, raw === '' ? undefined : field.options![Number(raw)]);
    }

    enumIndex(field: Field): number {
        return field.options?.findIndex(o => JSON.stringify(o) === JSON.stringify(field.value)) ?? -1;
    }

    toggleEnumItem(field: Field, option: unknown, event: Event): void {
        const checked = (event.target as HTMLInputElement).checked;
        const current = Array.isArray(field.value) ? field.value : [];
        const next = checked ? [...current, option] : current.filter(v => v !== option);
        this.store.setValue(field.path, next.length === 0 ? undefined : next);
    }

    addListText(field: Field, event: Event): void {
        const input = event.target as HTMLInputElement;
        const text = input.value.trim();
        if (!text) {
            return;
        }
        const current = Array.isArray(field.value) ? field.value : [];
        this.store.setValue(field.path, [...current, text]);
        input.value = '';
    }

    removeListText(field: Field, index: number): void {
        const current = Array.isArray(field.value) ? [...field.value] : [];
        current.splice(index, 1);
        this.store.setValue(field.path, current.length === 0 ? undefined : current);
    }

    asList(value: unknown): unknown[] {
        return Array.isArray(value) ? value : [];
    }

    isChecked(field: Field, option: unknown): boolean {
        return Array.isArray(field.value) && field.value.includes(option);
    }

    /** Text for an input that takes any value: plain text as it is, the rest as JSON. */
    loose(value: unknown): string {
        if (value === undefined) {
            return '';
        }
        return typeof value === 'string' ? value : JSON.stringify(value);
    }

    setLoose(field: Field, event: Event): void {
        const raw = this.input(event);
        if (raw.trim() === '') {
            this.store.setValue(field.path, undefined);
            return;
        }
        let value: unknown = raw;
        try {
            value = JSON.parse(raw);
        } catch {
            // not JSON: kept as text
        }
        this.store.setValue(field.path, value);
    }

    jsonText(value: unknown): string {
        return value === undefined ? '' : JSON.stringify(value, null, 2);
    }

    setJson(field: Field, event: Event): void {
        const raw = this.input(event);
        const key = field.path.join('/');
        try {
            const value = raw.trim() === '' ? undefined : JSON.parse(raw);
            this.fieldErrors.update(({ [key]: _, ...rest }) => rest);
            this.store.setValue(field.path, value);
        } catch (e) {
            this.fieldErrors.update(errors => ({ ...errors, [key]: e instanceof Error ? e.message : 'Not valid JSON' }));
        }
    }

    fieldError(field: Field): string | null {
        return this.fieldErrors()[field.path.join('/')] ?? null;
    }

    /** The "$ref" suggestions that fit where this reference is. */
    refOptions(field: Field): string[] {
        const targets = this.refTargets();
        const path = field.path;
        const owner = path[path.length - 3];
        if (owner === 'parameters') {
            return targets['parameters'];
        }
        if (owner === 'responses' && path[0] === 'paths') {
            return targets['responses'];
        }
        return targets['definitions'];
    }

    refExists(value: unknown): boolean {
        return typeof value === 'string' && value.startsWith('#/') && this.store.valueAt(value.slice(2).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'))) !== undefined;
    }

    setPlainEntry(entry: Entry, event: Event): void {
        const raw = this.input(event);
        this.store.setValue(entry.path, typeof entry.value === 'number' ? Number(raw) : raw);
    }

    // --- adding ---------------------------------------------------------------------------------

    addField(field: Field): void {
        if (field.kind === 'map' || field.kind === 'list' || field.kind === 'object') {
            if (field.kind === 'list') {
                this.store.setValue(field.path, []);
            } else if (field.kind === 'map') {
                this.store.setValue(field.path, {});
            } else {
                const value = this.methods.includes(field.key as any) ? undefined : {};
                if (value === undefined) {
                    this.store.addEntry(this.path(), field.key);
                } else {
                    this.store.setValue(field.path, {});
                    this.store.select(field.path);
                }
            }
            return;
        }
        this.showAllFields.set(true);
    }

    revealField(event: Event): void {
        const key = this.input(event);
        (event.target as HTMLSelectElement).value = '';
        if (key) {
            this.showAllFields.set(true);
            setTimeout(() => document.getElementById('field-' + key)?.focus());
        }
    }

    addMethod(method: string): void {
        this.store.addEntry(this.path(), method);
    }

    /** Adds a named entry to a map; returns why not, or null when it was added. */
    private addNamed(mapPath: Segment[], key: string): string | null {
        if (!key) {
            return 'Type a name first.';
        }
        const data = this.store.data();
        const mapValue = getAt(data, mapPath);
        const schema = concrete(schemaAt(data, mapPath) ?? {}, mapValue);
        if (childSchema(schema, key, mapValue ?? {}) === null) {
            const patterns = Object.keys(schema['patternProperties'] ?? {}).filter(p => p !== '^x-');
            const rule = patterns.map(p => KEY_RULES[p] ?? `matches ${p}`).join(', or ');
            return `"${key}" is not a valid name here${rule ? `: it must be ${rule}` : ''}.`;
        }
        if (isObject(mapValue) && key in mapValue) {
            return `"${key}" already exists here.`;
        }
        return this.store.addEntry(mapPath, key) ? null : 'It could not be added.';
    }

    addEntryHere(): void {
        const problem = this.addNamed(this.path(), this.newKey().trim());
        this.newKeyError.set(problem);
        if (!problem) {
            this.newKey.set('');
        }
    }

    /** "+ Add" in a map or list shown inside another page (responses in an operation). */
    addInline(field: Field, input?: HTMLInputElement): void {
        if (field.kind === 'list') {
            this.store.addItem(field.path);
            return;
        }
        const problem = this.addNamed(field.path, input?.value.trim() ?? '');
        if (problem) {
            this.store.show({ kind: 'error', message: problem });
        } else if (input) {
            input.value = '';
        }
    }

    addExtension(mapPath: Segment[] = this.path()): void {
        let key = this.newExtension().trim();
        if (!key) {
            return;
        }
        if (!key.startsWith('x-')) {
            key = 'x-' + key;
        }
        if (this.store.addEntry(mapPath, key, false)) {
            this.newExtension.set('');
        }
    }

    // --- renaming ------------------------------------------------------------------------------

    renameTo(event: Event): void {
        const parent = this.parent();
        const input = event.target as HTMLInputElement;
        const next = input.value.trim();
        const current = String(this.path()[this.path().length - 1]);
        if (!parent?.renamable || next === current) {
            return;
        }
        if (!next) {
            input.value = current;
            return;
        }
        this.store.rename(parent.path, current, next);
        if (String(this.path()[this.path().length - 1]) !== next) {
            input.value = current; // refused (name taken): show the real name again
        }
    }

    // --- the source view -------------------------------------------------------------------------

    private toSource(value: unknown): string {
        if (value === undefined) {
            return '';
        }
        return this.store.kind() === 'json' ? JSON.stringify(value, null, 2) : stringifyYaml(value, { lineWidth: 0 });
    }

    applySource(): void {
        let value: unknown;
        try {
            value = this.store.kind() === 'json' ? JSON.parse(this.sourceText()) : parseYaml(this.sourceText());
        } catch (e) {
            this.sourceError.set(e instanceof Error ? e.message : String(e));
            return;
        }
        this.sourceError.set(null);
        if (this.path().length === 0) {
            this.store.replaceDocument(value);
        } else {
            this.store.setValue(this.path(), value);
        }
    }

    resetSource(): void {
        this.sourceText.set(this.toSource(this.value()));
        this.sourceError.set(null);
    }

    // --- misc ------------------------------------------------------------------------------------

    /** Fields that can be added as a whole (an "externalDocs" object, a "headers" map). */
    readonly addableFields = computed(() => {
        const methods = new Set<string>(this.missingMethods());
        return this.objectFields().addable.filter(f => !methods.has(f.key));
    });

    /** What to type in the "new entry" box of a map, from the names the specification allows there. */
    keyPlaceholder(field: Field): string {
        const schema = concrete(field.schema ?? {}, field.value);
        const patterns = Object.keys(schema['patternProperties'] ?? {}).filter(p => p !== '^x-');
        if (patterns.includes('^([0-9]{3})$|^(default)$')) {
            return 'Status code (200, 404, ...) or default';
        }
        return patterns.length > 0 ? 'Name: ' + patterns.map(p => KEY_RULES[p] ?? p).join(', or ') : 'Name';
    }

    summaryOf(field: Field): string {
        return summary(field.path, field.value);
    }

    isRef(value: unknown): boolean {
        return isObject(value) && typeof value['$ref'] === 'string';
    }

    refOf(value: unknown): unknown {
        return isObject(value) ? value['$ref'] : undefined;
    }

    refName(value: unknown): string {
        const ref = String(this.refOf(value) ?? '');
        return ref.slice(ref.lastIndexOf('/') + 1);
    }

    openIssue(issue: Issue): void {
        this.store.selectNearest(issue.path);
    }

    where(issue: Issue): string {
        const rel = issue.path.slice(this.path().length);
        return rel.length === 0 ? '' : rel.map(s => (typeof s === 'number' ? `#${s + 1}` : s)).join(' › ');
    }

    usedByLabel(path: Segment[]): string {
        const route = path[0] === 'paths' ? `${String(path[2] ?? '').toUpperCase()} ${path[1]}` : String(path.slice(0, 2).join(' › '));
        return route.trim();
    }

    refsIn(): number {
        return findRefs(this.value()).length;
    }

    deleteHere(): void {
        this.store.remove(this.path());
    }

    createHere(): void {
        this.store.setValue(this.path(), {});
    }
}
