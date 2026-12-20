import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { EditorStore } from '../editor.store';
import { Segment, isObject, samePath, startsWith } from '../spec/json-path';
import { METHOD_ORDER } from '../spec/labels';

export interface OutlineRow {
    label: string;
    path: Segment[];
    /** The methods a WS has, shown as small badges. */
    methods?: string[];
    /** Extra text the search also looks at (summaries, operationIds). */
    hint?: string;
}

/**
 * The left column, as the product owner sketched it: a search box, the web services (one row per
 * path), and the data types. The API's general settings sit above them, and the shared parameters
 * and responses - used less often - in a folded section below.
 */
@Component({
    selector: 'app-outline',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './outline.component.html',
    styleUrl: './outline.component.css',
})
export class OutlineComponent {
    readonly store = inject(EditorStore);
    readonly filter = signal('');
    readonly sharedOpen = signal(false);
    readonly newPath = signal('');
    readonly newType = signal('');

    private entries(key: string): [string, unknown][] {
        const section = (this.store.data() ?? {})[key];
        return isObject(section) ? Object.entries(section).filter(([name]) => !name.startsWith('x-')) : [];
    }

    readonly services = computed<OutlineRow[]>(() => this.entries('paths').map(([route, item]) => {
        const methods = isObject(item) ? METHOD_ORDER.filter(m => isObject(item[m])) : [];
        const hint = methods.map(m => {
            const op = (item as Record<string, any>)[m];
            return `${op['summary'] ?? ''} ${op['operationId'] ?? ''}`;
        }).join(' ');
        return { label: route, path: ['paths', route], methods, hint };
    }));

    readonly dataTypes = computed<OutlineRow[]>(() =>
        this.entries('definitions').map(([name, schema]) => ({
            label: name, path: ['definitions', name],
            hint: isObject(schema) && isObject(schema['properties']) ? Object.keys(schema['properties']).join(' ') : '',
        })));

    readonly sharedParameters = computed<OutlineRow[]>(() => this.entries('parameters').map(([name]) => ({ label: name, path: ['parameters', name] })));
    readonly sharedResponses = computed<OutlineRow[]>(() => this.entries('responses').map(([name]) => ({ label: name, path: ['responses', name] })));

    matches(row: OutlineRow): boolean {
        const text = this.filter().trim().toLowerCase();
        return !text || `${row.label} ${row.hint ?? ''}`.toLowerCase().includes(text);
    }

    shown(rows: OutlineRow[]): OutlineRow[] {
        return rows.filter(row => this.matches(row));
    }

    /** A WS is selected whatever part of it is open (one of its operations, a parameter...). */
    isSelected(row: OutlineRow): boolean {
        return !this.store.showProblems() && startsWith(this.store.selected(), row.path);
    }

    settingsSelected(): boolean {
        const selected = this.store.selected();
        const top = String(selected[0] ?? '');
        return !this.store.showProblems()
            && (selected.length === 0 || !['paths', 'definitions', 'parameters', 'responses'].includes(top));
    }

    sectionSelected(path: Segment[]): boolean {
        return !this.store.showProblems() && samePath(this.store.selected(), path);
    }

    level(path: Segment[]): 'error' | 'warning' | null {
        const issues = this.store.issuesUnder(path);
        return issues.length === 0 ? null : issues.some(i => i.level === 'error') ? 'error' : 'warning';
    }

    settingsLevel(): 'error' | 'warning' | null {
        const issues = this.store.issues().filter(i => !['paths', 'definitions', 'parameters', 'responses'].includes(String(i.path[0])));
        return issues.length === 0 ? null : issues.some(i => i.level === 'error') ? 'error' : 'warning';
    }

    addService(): void {
        let route = this.newPath().trim();
        if (!route) {
            return;
        }
        if (!route.startsWith('/')) {
            route = '/' + route;
        }
        if (this.entries('paths').some(([r]) => r === route)) {
            this.store.show({ kind: 'error', message: `"${route}" already exists.` });
            return;
        }
        if (this.store.addEntry(['paths'], route)) {
            this.newPath.set('');
        }
    }

    addDataType(): void {
        const name = this.newType().trim();
        if (!name) {
            return;
        }
        if (this.entries('definitions').some(([n]) => n === name)) {
            this.store.show({ kind: 'error', message: `There is already a data type "${name}".` });
            return;
        }
        if (this.store.addEntry(['definitions'], name)) {
            this.newType.set('');
        }
    }
}
