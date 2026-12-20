import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { EditorStore } from '../editor.store';
import { isObject } from '../spec/json-path';
import { TypeChoice, choiceOf, customLabel, parameterChoices, schemaChoices } from '../spec/types';

/**
 * One select for "what type is this": text, a number, a data type of the document, a list of
 * those. A type the list cannot express (an inline object with fields, say) shows as "custom" and
 * is left as it is unless another choice is made.
 */
@Component({
    selector: 'app-type-picker',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <select [attr.aria-label]="label()" [class.custom]="current() === null && hasValue()" (change)="picked($event)">
            @if (allowNone()) {
                <option value="" [selected]="!hasValue()">{{ noneLabel() }}</option>
            }
            @if (current() === null && hasValue()) {
                <option value="" selected>{{ custom() }}</option>
            }
            @for (choice of choices(); track choice.key) {
                <option [value]="choice.key" [selected]="choice.key === current()">{{ choice.label }}</option>
            }
        </select>
    `,
    styles: [`
        :host { display: block; min-width: 0; }
        select { width: 100%; min-width: 0; }
        select.custom { font-style: italic; }
    `],
})
export class TypePickerComponent {
    private readonly store = inject(EditorStore);

    /** The schema (or parameter) whose type is shown. */
    readonly value = input<unknown>(undefined);
    /** schema: any type, data types included; param: plain values and lists; form: param plus file. */
    readonly mode = input<'schema' | 'param' | 'form'>('schema');
    readonly allowNone = input(false);
    readonly noneLabel = input('(nothing)');
    readonly label = input('Type');

    /** The chosen key, or null for "none". */
    readonly chosen = output<string | null>();

    readonly dataTypes = computed(() => {
        const definitions = this.store.data()?.['definitions'];
        return isObject(definitions) ? Object.keys(definitions).filter(k => !k.startsWith('x-')) : [];
    });

    readonly choices = computed<TypeChoice[]>(() =>
        this.mode() === 'schema' ? schemaChoices(this.dataTypes()) : parameterChoices(this.mode() === 'form'));

    readonly hasValue = computed(() => isObject(this.value()));
    readonly current = computed(() => choiceOf(this.value()));
    readonly custom = computed(() => customLabel(this.value()));

    picked(event: Event): void {
        const key = (event.target as HTMLSelectElement).value;
        this.chosen.emit(key === '' ? null : key);
    }
}
