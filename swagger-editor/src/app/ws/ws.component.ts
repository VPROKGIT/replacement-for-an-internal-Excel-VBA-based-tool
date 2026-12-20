import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { EditorStore } from '../editor.store';
import { Issue } from '../spec/checks';
import { Segment, getAt, isObject } from '../spec/json-path';
import { METHOD_ORDER } from '../spec/labels';
import { applyToParameter, applyToSchema, refTo } from '../spec/types';
import { TypePickerComponent } from '../type-picker/type-picker.component';

/** The tabs always shown, in the sketch's order; the others get a tab only when the WS uses them. */
const MAIN_METHODS = ['get', 'post', 'put', 'delete'];
const TAB_ORDER = [...MAIN_METHODS, 'patch', 'head', 'options'];
const LOCATIONS = ['query', 'path', 'header', 'formData'];

export interface ParamRow {
    path: Segment[];
    index: number;
    value: Record<string, unknown>;
    /** The shared parameter's name, when this row is a "$ref" to one. */
    shared: string | null;
}

export interface ResponseRow {
    path: Segment[];
    code: string;
    value: Record<string, unknown>;
    shared: string | null;
}

/**
 * One web service - one path of the API - as the product owner sketched it: its URL, the
 * parameters shared by all its methods, and a tab per method with the method's details, its input
 * (parameters and request body) and what it returns. Everything less common is one click away in
 * the complete form ("All fields").
 */
@Component({
    selector: 'app-ws',
    standalone: true,
    imports: [TypePickerComponent, NgTemplateOutlet],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './ws.component.html',
    styleUrl: './ws.component.css',
})
export class WsComponent {
    readonly store = inject(EditorStore);
    readonly locations = LOCATIONS;

    readonly route = computed(() => String(this.store.selected()[1]));
    readonly wsPath = computed<Segment[]>(() => ['paths', this.route()]);
    readonly ws = computed(() => {
        const value = getAt(this.store.data(), this.wsPath());
        return isObject(value) ? value : {};
    });

    readonly presentMethods = computed(() => TAB_ORDER.filter(m => isObject(this.ws()[m])));

    /** The method whose tab is open: the selected one, else the first the WS has, else GET. */
    readonly method = computed(() => {
        const selected = this.store.selected();
        if (selected.length >= 3 && METHOD_ORDER.includes(String(selected[2]))) {
            return String(selected[2]);
        }
        return this.presentMethods()[0] ?? 'get';
    });

    readonly tabs = computed(() => {
        const present = this.presentMethods();
        return TAB_ORDER.filter(m => MAIN_METHODS.includes(m) || present.includes(m));
    });

    readonly otherMethods = computed(() => TAB_ORDER.filter(m => !this.tabs().includes(m)));

    readonly opPath = computed<Segment[]>(() => [...this.wsPath(), this.method()]);
    readonly op = computed(() => {
        const value = this.ws()[this.method()];
        return isObject(value) ? value : null;
    });

    // --- parameters -------------------------------------------------------------------------------

    private paramRows(listPath: Segment[]): ParamRow[] {
        const list = getAt(this.store.data(), listPath);
        if (!Array.isArray(list)) {
            return [];
        }
        return list.map((value, index) => ({ value, index }))
            .filter((r): r is { value: Record<string, unknown>; index: number } => isObject(r.value))
            .map(({ value, index }) => ({ path: [...listPath, index], index, value, shared: this.sharedName(value, 'parameters') }));
    }

    private sharedName(value: Record<string, unknown>, section: string): string | null {
        const ref = value['$ref'];
        const prefix = `#/${section}/`;
        return typeof ref === 'string' && ref.startsWith(prefix) ? ref.slice(prefix.length) : null;
    }

    readonly wsParams = computed(() => this.paramRows([...this.wsPath(), 'parameters']));

    /** The operation's own parameters other than its body. */
    readonly opParams = computed(() => this.paramRows([...this.opPath(), 'parameters']).filter(r => r.shared !== null || r.value['in'] !== 'body'));
    readonly body = computed(() => this.paramRows([...this.opPath(), 'parameters']).find(r => r.shared === null && r.value['in'] === 'body') ?? null);

    readonly responses = computed<ResponseRow[]>(() => {
        const responses = this.op()?.['responses'];
        if (!isObject(responses)) {
            return [];
        }
        return Object.entries(responses).filter(([code]) => !code.startsWith('x-')).filter(([, v]) => isObject(v))
            .map(([code, value]) => ({
                path: [...this.opPath(), 'responses', code], code, value: value as Record<string, unknown>,
                shared: this.sharedName(value as Record<string, unknown>, 'responses'),
            }));
    });

    readonly tags = computed(() => {
        const tags = this.op()?.['tags'];
        return Array.isArray(tags) ? tags.join(', ') : '';
    });

    // --- problems ---------------------------------------------------------------------------------

    /** Problems of this WS outside its operations, and of the open operation. */
    readonly issues = computed(() => {
        const opPath = this.opPath();
        return this.store.issuesUnder(this.wsPath()).filter(i => {
            const third = String(i.path[2] ?? '');
            return !METHOD_ORDER.includes(third) || third === String(opPath[2]);
        });
    });

    tabLevel(method: string): 'error' | 'warning' | null {
        const issues = this.store.issuesUnder([...this.wsPath(), method]);
        return issues.length === 0 ? null : issues.some(i => i.level === 'error') ? 'error' : 'warning';
    }

    issuesAt(path: Segment[]): Issue[] {
        return this.store.issuesUnder(path);
    }

    where(issue: Issue): string {
        const rel = issue.path.slice(2);
        return rel.map(s => (typeof s === 'number' ? `#${s + 1}` : s)).join(' \u203a ');
    }

    // --- actions ------------------------------------------------------------------------------------

    private value(event: Event): string {
        return (event.target as HTMLInputElement).value;
    }

    private checked(event: Event): boolean {
        return (event.target as HTMLInputElement).checked;
    }

    selectMethod(method: string): void {
        this.store.select([...this.wsPath(), method]);
    }

    addMethod(method: string): void {
        this.store.addEntry(this.wsPath(), method);
    }

    addOtherMethod(event: Event): void {
        const select = event.target as HTMLSelectElement;
        if (select.value) {
            this.addMethod(select.value);
        }
        select.value = '';
    }

    renameRoute(event: Event): void {
        const input = event.target as HTMLInputElement;
        let next = input.value.trim();
        if (next && !next.startsWith('/')) {
            next = '/' + next;
        }
        if (!next || next === this.route()) {
            input.value = this.route();
            return;
        }
        this.store.rename(['paths'], this.route(), next);
        if (this.route() !== next) {
            input.value = this.route(); // refused: show the real URL again
        }
    }

    deleteWs(): void {
        this.store.remove(this.wsPath());
    }

    deleteMethod(): void {
        this.store.remove(this.opPath());
        this.store.select(this.wsPath());
    }

    setOp(key: string, event: Event, kind: 'text' | 'flag' = 'text'): void {
        const path = [...this.opPath(), key];
        if (kind === 'flag') {
            this.store.setValue(path, this.checked(event) ? true : undefined);
            return;
        }
        const text = this.value(event);
        this.store.setValue(path, text.trim() === '' ? undefined : text);
    }

    setTags(event: Event): void {
        const tags = this.value(event).split(',').map(t => t.trim()).filter(Boolean);
        this.store.setValue([...this.opPath(), 'tags'], tags.length > 0 ? tags : undefined);
    }

    // parameters

    addParam(listOwner: Segment[]): void {
        const list = getAt(this.store.data(), [...listOwner, 'parameters']);
        const taken = new Set(Array.isArray(list) ? list.map(p => (isObject(p) ? p['name'] : null)) : []);
        let name = 'param';
        for (let n = 2; taken.has(name); n++) {
            name = 'param' + n;
        }
        this.store.addItem([...listOwner, 'parameters'], { name, in: 'query', type: 'string' }, false);
    }

    /** Adds a parameter defined once for the whole API ("#/parameters/..."). */
    addSharedParam(listOwner: Segment[], event: Event): void {
        const select = event.target as HTMLSelectElement;
        if (select.value) {
            this.store.addItem([...listOwner, 'parameters'], { $ref: '#/parameters/' + select.value.replace(/~/g, '~0').replace(/\//g, '~1') }, false);
        }
        select.value = '';
    }

    readonly sharedParams = computed(() => {
        const params = this.store.data()?.['parameters'];
        return isObject(params) ? Object.keys(params) : [];
    });

    readonly sharedResponses = computed(() => {
        const responses = this.store.data()?.['responses'];
        return isObject(responses) ? Object.keys(responses) : [];
    });

    setParam(row: ParamRow, key: string, event: Event): void {
        const text = this.value(event);
        this.store.setValue([...row.path, key], text.trim() === '' && key !== 'name' ? undefined : text);
    }

    setLocation(row: ParamRow, event: Event): void {
        const location = this.value(event);
        const next: Record<string, unknown> = { ...row.value, in: location };
        if (location === 'path') {
            next['required'] = true; // the specification requires it for path parameters
        }
        if (location !== 'formData' && next['type'] === 'file') {
            next['type'] = 'string';
        }
        this.store.setValue(row.path, next);
    }

    setParamType(row: ParamRow, key: string | null): void {
        if (key) {
            this.store.setValue(row.path, applyToParameter(row.value, key));
        }
    }

    setRequired(row: ParamRow, event: Event): void {
        this.store.setValue([...row.path, 'required'], this.checked(event) ? true : undefined);
    }

    // body

    addBody(): void {
        const definitions = this.store.data()?.['definitions'];
        const first = isObject(definitions) ? Object.keys(definitions)[0] : undefined;
        const schema = first ? { $ref: refTo(first) } : { type: 'object' };
        this.store.addItem([...this.opPath(), 'parameters'], { name: 'body', in: 'body', required: true, schema }, false);
    }

    setBodyType(key: string | null): void {
        const body = this.body();
        if (body && key) {
            this.store.setValue([...body.path, 'schema'], applyToSchema(body.value['schema'], key));
        }
    }

    // responses

    addResponse(input: HTMLInputElement): void {
        const code = input.value.trim();
        if (!/^([0-9]{3}|default)$/.test(code)) {
            this.store.show({ kind: 'error', message: 'A response needs a status code such as 200 or 404, or "default".' });
            return;
        }
        if (this.responses().some(r => r.code === code)) {
            this.store.show({ kind: 'error', message: `There is already a ${code} response.` });
            return;
        }
        if (this.store.addEntry([...this.opPath(), 'responses'], code, false)) {
            input.value = '';
        }
    }

    addSharedResponse(input: HTMLInputElement, event: Event): void {
        const select = event.target as HTMLSelectElement;
        const name = select.value;
        select.value = '';
        const code = input.value.trim();
        if (!name) {
            return;
        }
        if (!/^([0-9]{3}|default)$/.test(code)) {
            this.store.show({ kind: 'error', message: 'Type the status code first (200, 404... or default), then pick the shared response.' });
            return;
        }
        const ref = '#/responses/' + name.replace(/~/g, '~0').replace(/\//g, '~1');
        this.store.setValue([...this.opPath(), 'responses', code], { $ref: ref });
        input.value = '';
    }

    renameCode(row: ResponseRow, event: Event): void {
        const input = event.target as HTMLInputElement;
        const code = input.value.trim();
        if (code === row.code) {
            return;
        }
        if (!/^([0-9]{3}|default)$/.test(code)) {
            this.store.show({ kind: 'error', message: 'A response needs a status code such as 200 or 404, or "default".' });
            input.value = row.code;
            return;
        }
        this.store.rename([...this.opPath(), 'responses'], row.code, code);
    }

    setResponseDescription(row: ResponseRow, event: Event): void {
        this.store.setValue([...row.path, 'description'], this.value(event));
    }

    setResponseType(row: ResponseRow, key: string | null): void {
        this.store.setValue([...row.path, 'schema'], key === null ? undefined : applyToSchema(row.value['schema'], key));
    }
}
