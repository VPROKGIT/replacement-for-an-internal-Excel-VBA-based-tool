import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { EditorStore } from '../editor.store';
import { Issue } from '../spec/checks';
import { renameEntry, usesOf } from '../spec/edits';
import { Segment, getAt, isObject } from '../spec/json-path';
import { applyToSchema } from '../spec/types';
import { TypePickerComponent } from '../type-picker/type-picker.component';

export interface FieldRow {
    name: string;
    path: Segment[];
    value: Record<string, unknown>;
    required: boolean;
}

/**
 * One data type (a model under "definitions") as a table of its fields: name, type, required,
 * description. A data type built from others ("allOf") lists what it combines, and its own fields
 * are those of its inline part. Everything else is in the complete form ("All fields").
 */
@Component({
    selector: 'app-data-type',
    standalone: true,
    imports: [TypePickerComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './data-type.component.html',
    styleUrl: './data-type.component.css',
})
export class DataTypeComponent {
    readonly store = inject(EditorStore);

    readonly name = computed(() => String(this.store.selected()[1]));
    readonly path = computed<Segment[]>(() => ['definitions', this.name()]);
    readonly model = computed(() => {
        const value = getAt(this.store.data(), this.path());
        return isObject(value) ? value : {};
    });

    /** The data types this one is built from, when it uses "allOf". */
    readonly combines = computed(() => {
        const parts = this.model()['allOf'];
        if (!Array.isArray(parts)) {
            return [];
        }
        return parts.filter(p => isObject(p) && typeof p['$ref'] === 'string')
            .map(p => String((p as Record<string, unknown>)['$ref']));
    });

    /** Where this data type's own fields live: the model itself, or the inline part of its "allOf". */
    readonly base = computed<Segment[]>(() => {
        const parts = this.model()['allOf'];
        if (Array.isArray(parts) && !isObject(this.model()['properties'])) {
            const inline = parts.findIndex(p => isObject(p) && typeof p['$ref'] !== 'string');
            if (inline >= 0) {
                return [...this.path(), 'allOf', inline];
            }
        }
        return this.path();
    });

    readonly baseValue = computed(() => {
        const value = getAt(this.store.data(), this.base());
        return isObject(value) ? value : {};
    });

    /** A data type that is not an object with fields (a list, an enum, a plain value). */
    readonly notAnObject = computed(() => {
        const model = this.model();
        const type = model['type'];
        return model['allOf'] === undefined && type !== undefined && type !== 'object';
    });

    readonly fields = computed<FieldRow[]>(() => {
        const properties = this.baseValue()['properties'];
        const required = this.baseValue()['required'];
        const requiredList = Array.isArray(required) ? required.map(String) : [];
        if (!isObject(properties)) {
            return [];
        }
        return Object.entries(properties).filter(([, v]) => isObject(v)).map(([name, value]) => ({
            name, path: [...this.base(), 'properties', name], value: value as Record<string, unknown>, required: requiredList.includes(name),
        }));
    });

    readonly usedBy = computed(() => usesOf(this.store.data(), this.path()));
    readonly issues = computed(() => this.store.issuesUnder(this.path()));

    issuesAt(path: Segment[]): Issue[] {
        return this.store.issuesUnder(path);
    }

    where(issue: Issue): string {
        return issue.path.slice(2).map(s => (typeof s === 'number' ? `#${s + 1}` : s)).join(' \u203a ');
    }

    refName(ref: string): string {
        return ref.slice(ref.lastIndexOf('/') + 1);
    }

    usedByLabel(path: Segment[]): string {
        if (path[0] === 'paths') {
            const method = typeof path[2] === 'string' && path[2] !== 'parameters' ? path[2].toUpperCase() + ' ' : '';
            return method + path[1];
        }
        return path.slice(0, 2).join(' \u203a ');
    }

    // --- actions ----------------------------------------------------------------------------------

    private text(event: Event): string {
        return (event.target as HTMLInputElement).value;
    }

    rename(event: Event): void {
        const input = event.target as HTMLInputElement;
        const next = input.value.trim();
        if (!next || next === this.name()) {
            input.value = this.name();
            return;
        }
        this.store.rename(['definitions'], this.name(), next);
        if (this.name() !== next) {
            input.value = this.name();
        }
    }

    setDescription(event: Event): void {
        const text = this.text(event);
        this.store.setValue([...this.path(), 'description'], text.trim() === '' ? undefined : text);
    }

    deleteType(): void {
        this.store.remove(this.path());
    }

    addField(input: HTMLInputElement): void {
        const name = input.value.trim();
        if (!name) {
            return;
        }
        if (this.fields().some(f => f.name === name)) {
            this.store.show({ kind: 'error', message: `"${this.name()}" already has a field "${name}".` });
            return;
        }
        if (this.store.addEntry([...this.base(), 'properties'], name, false)) {
            input.value = '';
        }
    }

    /** Renames a field, and its entry in the "required" list with it, as one change. */
    renameField(row: FieldRow, event: Event): void {
        const input = event.target as HTMLInputElement;
        const next = input.value.trim();
        if (!next || next === row.name) {
            input.value = row.name;
            return;
        }
        const base = this.base();
        const ok = this.store.update(data => {
            renameEntry(data, [...base, 'properties'], row.name, next);
            const required = getAt(data, [...base, 'required']);
            if (Array.isArray(required)) {
                const at = required.indexOf(row.name);
                if (at >= 0) {
                    required[at] = next;
                }
            }
        });
        if (!ok) {
            input.value = row.name;
        }
    }

    setType(row: FieldRow, key: string | null): void {
        if (key) {
            this.store.setValue(row.path, applyToSchema(row.value, key));
        }
    }

    setRequired(row: FieldRow, event: Event): void {
        const on = (event.target as HTMLInputElement).checked;
        const base = this.base();
        this.store.update(data => {
            const current = getAt(data, [...base, 'required']);
            const list = Array.isArray(current) ? current.filter(n => n !== row.name) : [];
            if (on) {
                // Kept in the order of the fields, so it reads like the table.
                const order = this.fields().map(f => f.name);
                list.push(row.name);
                list.sort((a, b) => order.indexOf(String(a)) - order.indexOf(String(b)));
            }
            const owner = getAt(data, base) as Record<string, unknown>;
            if (list.length > 0) {
                owner['required'] = list;
            } else {
                delete owner['required'];
            }
        });
    }

    setFieldDescription(row: FieldRow, event: Event): void {
        const text = this.text(event);
        this.store.setValue([...row.path, 'description'], text.trim() === '' ? undefined : text);
    }

    removeField(row: FieldRow): void {
        const base = this.base();
        this.store.update(data => {
            const properties = getAt(data, [...base, 'properties']) as Record<string, unknown>;
            delete properties[row.name];
            const owner = getAt(data, base) as Record<string, unknown>;
            if (Array.isArray(owner['required'])) {
                owner['required'] = owner['required'].filter(n => n !== row.name);
                if ((owner['required'] as unknown[]).length === 0) {
                    delete owner['required'];
                }
            }
        });
        this.store.show({ kind: 'info', undoable: true, message: `Removed the field "${row.name}".` });
    }

    move(row: FieldRow, direction: -1 | 1): void {
        this.store.move([...this.base(), 'properties'], row.name, direction);
    }
}
