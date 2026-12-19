import { ChangeDetectionStrategy, Component, ElementRef, HostListener, computed, inject, signal, viewChild } from '@angular/core';
import { DetailComponent } from './detail/detail.component';
import { EditorStore } from './editor.store';
import { OutlineComponent } from './outline/outline.component';
import { Issue } from './spec/checks';
import { SAMPLE_FILE_NAME, SAMPLE_YAML } from './spec/sample';

/**
 * The whole screen: a toolbar, the outline on the left and the selected part on the right. Before
 * a file is open it is a welcome page; the problems button swaps the right side for the full list.
 */
@Component({
    selector: 'app-root',
    standalone: true,
    imports: [OutlineComponent, DetailComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './app.component.html',
    styleUrl: './app.component.css',
})
export class AppComponent {
    readonly store = inject(EditorStore);
    readonly dragging = signal(false);
    private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');

    /** Problems grouped by the top-level part of the document they are in. */
    readonly problemGroups = computed(() => {
        const names: Record<string, string> = {
            paths: 'Paths', definitions: 'Models', parameters: 'Shared parameters', responses: 'Shared responses',
            securityDefinitions: 'Security schemes', security: 'Security', info: 'Info', tags: 'Tags',
        };
        const groups = new Map<string, Issue[]>();
        const sorted = [...this.store.issues()].sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error'));
        for (const issue of sorted) {
            const name = names[String(issue.path[0])] ?? 'General';
            groups.set(name, [...(groups.get(name) ?? []), issue]);
        }
        return [...groups.entries()].map(([name, issues]) => ({ name, issues }));
    });

    where(issue: Issue): string {
        if (issue.path[0] === 'paths' && issue.path.length >= 2) {
            const method = issue.path.length >= 3 && typeof issue.path[2] === 'string' && !String(issue.path[2]).startsWith('x-') && issue.path[2] !== 'parameters'
                ? String(issue.path[2]).toUpperCase() + ' ' : '';
            const rest = issue.path.slice(method ? 3 : 2);
            return method + issue.path[1] + (rest.length ? ' › ' + rest.map(s => (typeof s === 'number' ? `#${s + 1}` : s)).join(' › ') : '');
        }
        return issue.path.length === 0 ? '(top)' : issue.path.map(s => (typeof s === 'number' ? `#${s + 1}` : s)).join(' › ');
    }

    // --- opening --------------------------------------------------------------------------------

    async open(): Promise<void> {
        if (!this.mayDiscard()) {
            return;
        }
        if (!(await this.store.openWithPicker())) {
            this.fileInput()?.nativeElement.click();
        }
    }

    async picked(event: Event): Promise<void> {
        const input = event.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (file) {
            await this.store.openFile(file);
        }
    }

    openSample(): void {
        if (this.mayDiscard()) {
            this.store.load(SAMPLE_YAML, SAMPLE_FILE_NAME);
        }
    }

    newDocument(kind: 'yaml' | 'json'): void {
        if (this.mayDiscard()) {
            this.store.newDocument(kind);
        }
    }

    private mayDiscard(): boolean {
        return !this.store.dirty() || confirm(`"${this.store.fileName()}" has unsaved changes. Discard them?`);
    }

    // --- dropping a file ------------------------------------------------------------------------

    @HostListener('window:dragover', ['$event'])
    onDragOver(event: DragEvent): void {
        if (event.dataTransfer?.types.includes('Files')) {
            event.preventDefault();
            this.dragging.set(true);
        }
    }

    @HostListener('window:dragleave', ['$event'])
    onDragLeave(event: DragEvent): void {
        if (!event.relatedTarget) {
            this.dragging.set(false);
        }
    }

    @HostListener('window:drop', ['$event'])
    async onDrop(event: DragEvent): Promise<void> {
        event.preventDefault();
        this.dragging.set(false);
        const item = event.dataTransfer?.items?.[0];
        const file = event.dataTransfer?.files?.[0];
        if (!file || !this.mayDiscard()) {
            return;
        }
        const handle = await (item as any)?.getAsFileSystemHandle?.().catch(() => null);
        if (handle?.kind === 'file') {
            await this.store.openHandle(handle);
        } else {
            await this.store.openFile(file);
        }
    }

    // --- keyboard and leaving -------------------------------------------------------------------

    @HostListener('window:keydown', ['$event'])
    onKey(event: KeyboardEvent): void {
        if (!(event.ctrlKey || event.metaKey) || !this.store.loaded()) {
            return;
        }
        const key = event.key.toLowerCase();
        if (key === 's') {
            event.preventDefault();
            (document.activeElement as HTMLElement | null)?.blur();
            void (event.shiftKey ? this.store.saveAs() : this.store.save());
            return;
        }
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes((event.target as HTMLElement).tagName)) {
            return;
        }
        if (key === 'z' && !event.shiftKey) {
            event.preventDefault();
            this.store.undo();
        } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
            event.preventDefault();
            this.store.redo();
        }
    }

    @HostListener('window:beforeunload', ['$event'])
    onLeave(event: BeforeUnloadEvent): void {
        if (this.store.dirty()) {
            event.preventDefault();
        }
    }
}
