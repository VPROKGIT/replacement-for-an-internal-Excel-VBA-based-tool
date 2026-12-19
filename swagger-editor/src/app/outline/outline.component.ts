import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { EditorStore } from '../editor.store';
import { Segment, isObject, samePath, startsWith, toPointer } from '../spec/json-path';
import { METHOD_ORDER } from '../spec/labels';

export interface OutlineItem {
    label: string;
    path: Segment[];
    /** HTTP method of an operation, shown as a coloured badge. */
    method?: string;
    /** Extra text the search also looks at (summary, operationId). */
    hint?: string;
    section?: boolean;
    children: OutlineItem[];
}

/**
 * The left pane: the API as its readers think of it - general settings, then paths with their
 * operations, models, shared parameters and responses. Sections are always listed, even when
 * the document has none yet, so that there is somewhere to add the first one.
 */
@Component({
    selector: 'app-outline',
    standalone: true,
    imports: [NgTemplateOutlet],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './outline.component.html',
    styleUrl: './outline.component.css',
})
export class OutlineComponent {
    readonly store = inject(EditorStore);
    readonly filter = signal('');
    readonly collapsed = signal<ReadonlySet<string>>(new Set());

    readonly items = computed<OutlineItem[]>(() => {
        const data = this.store.data() ?? {};
        const entries = (key: string, make: (name: string, value: unknown) => OutlineItem): OutlineItem[] => {
            const section = data[key];
            return isObject(section) ? Object.entries(section).filter(([name]) => !name.startsWith('x-')).map(([name, value]) => make(name, value)) : [];
        };
        const general: OutlineItem = {
            label: 'General', path: [], section: true, children: [
                { label: 'Info', path: ['info'], children: [] },
                ...(Array.isArray(data['tags']) ? [{ label: 'Tags', path: ['tags'] as Segment[], children: [] }] : []),
                {
                    label: 'Security schemes', path: ['securityDefinitions'],
                    children: entries('securityDefinitions', name => ({ label: name, path: ['securityDefinitions', name], children: [] })),
                },
            ],
        };
        const paths: OutlineItem = {
            label: 'Paths', path: ['paths'], section: true,
            children: entries('paths', (route, item) => ({
                label: route, path: ['paths', route],
                children: isObject(item)
                    ? METHOD_ORDER.filter(m => isObject(item[m])).map(method => {
                        const operation = item[method] as Record<string, unknown>;
                        return {
                            label: String(operation['summary'] || operation['operationId'] || method.toUpperCase()),
                            hint: [operation['operationId'], operation['summary']].filter(Boolean).join(' '),
                            method, path: ['paths', route, method], children: [],
                        };
                    })
                    : [],
            })),
        };
        const simple = (key: string, label: string): OutlineItem => ({
            label, path: [key], section: true,
            children: entries(key, name => ({ label: name, path: [key, name], children: [] })),
        });
        return [general, paths, simple('definitions', 'Models'), simple('parameters', 'Shared parameters'), simple('responses', 'Shared responses')];
    });

    /** While searching: the items that match, and those containing a match. Null otherwise. */
    readonly visible = computed<Set<string> | null>(() => {
        const text = this.filter().trim().toLowerCase();
        if (!text) {
            return null;
        }
        const shown = new Set<string>();
        const visit = (item: OutlineItem): boolean => {
            const own = `${item.label} ${item.hint ?? ''} ${item.method ?? ''}`.toLowerCase().includes(text);
            const below = item.children.map(visit).some(Boolean);
            if (own || below) {
                shown.add(toPointer(item.path));
            }
            return own || below;
        };
        this.items().forEach(visit);
        return shown;
    });

    shown(item: OutlineItem): boolean {
        return item.section || (this.visible()?.has(toPointer(item.path)) ?? true);
    }

    open(item: OutlineItem): boolean {
        return this.visible() !== null || !this.collapsed().has(toPointer(item.path));
    }

    toggle(event: Event, item: OutlineItem): void {
        event.stopPropagation();
        const key = toPointer(item.path);
        this.collapsed.update(set => {
            const next = new Set(set);
            next.has(key) ? next.delete(key) : next.add(key);
            return next;
        });
    }

    isSelected(item: OutlineItem): boolean {
        return !this.store.showProblems() && samePath(item.path, this.store.selected());
    }

    /** Whether the selection is somewhere inside this item (a field of an operation, say). */
    contains(item: OutlineItem): boolean {
        return item.path.length > 0 && startsWith(this.store.selected(), item.path) && !this.isSelected(item);
    }

    /** 'error', 'warning' or null: the worst problem inside this item (not inside its listed children). */
    level(item: OutlineItem): 'error' | 'warning' | null {
        const issues = item.path.length === 0
            ? this.store.issues().filter(i => !['paths', 'definitions', 'parameters', 'responses'].includes(String(i.path[0])))
            : this.store.issuesUnder(item.path);
        if (issues.length === 0) {
            return null;
        }
        return issues.some(i => i.level === 'error') ? 'error' : 'warning';
    }
}
