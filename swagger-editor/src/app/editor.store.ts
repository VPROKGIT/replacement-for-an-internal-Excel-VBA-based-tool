import { Injectable, WritableSignal, computed, signal } from '@angular/core';
import { Issue, checkDocument } from './spec/checks';
import { addEntry, appendItem, deleteAt, moveEntry, newDocument, newValueAt, renameEntry, setAt } from './spec/edits';
import { Path, Segment, getAt, isObject, startsWith } from './spec/json-path';
import { FileKind, ParsedFile, SpecError, newSpecText, parseSpec, serializeSpec } from './spec/spec-file';

export interface Toast {
    message: string;
    kind: 'info' | 'error';
    undoable?: boolean;
}

interface Snapshot {
    id: number;
    data: Record<string, unknown>;
    /** What was open when the state was left: shown again when coming back to it. */
    selected: Segment[];
}

const HISTORY_LIMIT = 200;
const PICKER_TYPES = [{
    description: 'Swagger files',
    accept: { 'application/json': ['.json'], 'application/yaml': ['.yaml', '.yml'] },
}];

/**
 * The open document and what the screen shows of it. Every change goes through {@link change},
 * which works on a copy and keeps the previous state for undo; a state that has been shown is
 * never modified afterwards.
 */
@Injectable({ providedIn: 'root' })
export class EditorStore {
    readonly data = signal<Record<string, unknown> | null>(null);
    readonly fileName = signal<string | null>(null);
    readonly kind = signal<FileKind>('yaml');
    readonly selected = signal<Segment[]>([]);
    readonly showProblems = signal(false);
    /** Show the complete form of a WS or data type instead of its simplified screen. */
    readonly fullForm = signal(false);
    readonly toast = signal<Toast | null>(null);
    readonly keepsFormatting = signal(true);
    readonly savesInPlace = signal(false);

    private readonly stateId = signal(0);
    private readonly savedStateId = signal(0);
    private readonly undoStack = signal<Snapshot[]>([]);
    private readonly redoStack = signal<Snapshot[]>([]);

    readonly loaded = computed(() => this.data() !== null);
    readonly dirty = computed(() => this.stateId() !== this.savedStateId());
    readonly canUndo = computed(() => this.undoStack().length > 0);
    readonly canRedo = computed(() => this.redoStack().length > 0);
    readonly issues = computed<Issue[]>(() => (this.data() ? checkDocument(this.data()) : []));
    readonly errorCount = computed(() => this.issues().filter(i => i.level === 'error').length);
    readonly warningCount = computed(() => this.issues().length - this.errorCount());

    private parsed: ParsedFile | null = null;
    private handle: FileSystemFileHandle | null = null;
    private nextStateId = 1;
    private toastTimer: ReturnType<typeof setTimeout> | undefined;

    /** Problems at or under a place in the document. */
    issuesUnder(path: Path): Issue[] {
        return this.issues().filter(i => startsWith(i.path, path));
    }

    valueAt(path: Path): unknown {
        return getAt(this.data(), path);
    }

    // --- files ----------------------------------------------------------------------------------

    get canPickFiles(): boolean {
        return 'showOpenFilePicker' in window;
    }

    async openWithPicker(): Promise<boolean> {
        if (!this.canPickFiles) {
            return false;
        }
        try {
            const [handle] = await (window as any).showOpenFilePicker({ types: PICKER_TYPES });
            await this.openHandle(handle);
        } catch (e) {
            this.reportUnlessCancelled(e, 'Could not open the file');
        }
        return true;
    }

    async openHandle(handle: FileSystemFileHandle): Promise<void> {
        const file = await handle.getFile();
        this.load(await file.text(), file.name, handle);
    }

    async openFile(file: File): Promise<void> {
        this.load(await file.text(), file.name, null);
    }

    load(text: string, name: string, handle: FileSystemFileHandle | null = null): boolean {
        let parsed: ParsedFile;
        try {
            parsed = parseSpec(text, name);
        } catch (e) {
            this.show({ kind: 'error', message: `${name}: ${e instanceof SpecError || e instanceof Error ? e.message : e}` });
            return false;
        }
        this.parsed = parsed;
        this.handle = handle;
        this.data.set(parsed.data);
        this.kind.set(parsed.kind);
        this.fileName.set(name);
        this.selected.set([]);
        this.showProblems.set(false);
        this.undoStack.set([]);
        this.redoStack.set([]);
        this.stateId.set(this.nextStateId++);
        this.savedStateId.set(this.stateId());
        this.keepsFormatting.set(serializeSpec(parsed, parsed.data) === text);
        this.savesInPlace.set(handle !== null);
        this.toast.set(null);
        return true;
    }

    /** Starts an empty API, not yet saved anywhere. */
    newDocument(kind: FileKind): void {
        const name = kind === 'json' ? 'new-api.json' : 'new-api.yaml';
        this.load(newSpecText(newDocument(), kind), name);
        // Nothing on disk yet, so the first save asks where.
        this.savedStateId.set(-1);
    }

    text(): string {
        return this.parsed && this.data() ? serializeSpec(this.parsed, this.data()) : '';
    }

    async save(): Promise<void> {
        if (!this.loaded()) {
            return;
        }
        if (!this.handle) {
            return this.saveAs();
        }
        try {
            await this.write(this.handle);
            this.markSaved(`Saved ${this.fileName()}`);
        } catch (e) {
            this.reportUnlessCancelled(e, 'Could not save the file');
        }
    }

    async saveAs(): Promise<void> {
        if (!this.loaded()) {
            return;
        }
        const name = this.fileName() ?? 'api.yaml';
        if ('showSaveFilePicker' in window) {
            try {
                const handle: FileSystemFileHandle = await (window as any).showSaveFilePicker({ suggestedName: name, types: PICKER_TYPES });
                await this.write(handle);
                this.handle = handle;
                this.savesInPlace.set(true);
                this.fileName.set(handle.name);
                this.markSaved(`Saved ${handle.name}`);
            } catch (e) {
                this.reportUnlessCancelled(e, 'Could not save the file');
            }
            return;
        }
        const type = this.kind() === 'json' ? 'application/json' : 'application/yaml';
        const url = URL.createObjectURL(new Blob([this.text()], { type }));
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        link.click();
        URL.revokeObjectURL(url);
        this.markSaved(`Downloaded ${name} - replace the original file with it`);
    }

    private async write(handle: FileSystemFileHandle): Promise<void> {
        const writable = await (handle as any).createWritable();
        await writable.write(this.text());
        await writable.close();
    }

    private markSaved(message: string): void {
        this.savedStateId.set(this.stateId());
        this.keepsFormatting.set(true);
        this.show({ kind: 'info', message });
    }

    private reportUnlessCancelled(e: unknown, what: string): void {
        if (e instanceof DOMException && e.name === 'AbortError') {
            return;
        }
        this.show({ kind: 'error', message: `${what}: ${e instanceof Error ? e.message : e}` });
    }

    // --- history --------------------------------------------------------------------------------

    private change<T>(apply: (data: Record<string, unknown>) => T): T | undefined {
        const before = this.data();
        if (!before) {
            return undefined;
        }
        const next = structuredClone(before);
        let result: T;
        try {
            result = apply(next);
        } catch (e) {
            this.show({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
            return undefined;
        }
        if (JSON.stringify(next) === JSON.stringify(before)) {
            return result; // nothing changed: no undo step
        }
        this.undoStack.update(stack => [...stack.slice(-(HISTORY_LIMIT - 1)), { id: this.stateId(), data: before, selected: this.selected() }]);
        this.redoStack.set([]);
        this.data.set(next);
        this.stateId.set(this.nextStateId++);
        if (this.toast()?.kind === 'error') {
            this.dismissToast(); // an earlier refusal is no longer the news
        }
        return result;
    }

    undo(): void {
        this.step(this.undoStack, this.redoStack);
    }

    redo(): void {
        this.step(this.redoStack, this.undoStack);
    }

    private step(from: WritableSignal<Snapshot[]>, to: WritableSignal<Snapshot[]>): void {
        const stack = from();
        const snapshot = stack[stack.length - 1];
        if (!snapshot || !this.data()) {
            return;
        }
        from.set(stack.slice(0, -1));
        to.update(s => [...s, { id: this.stateId(), data: this.data()!, selected: this.selected() }]);
        this.data.set(snapshot.data);
        this.stateId.set(snapshot.id);
        // Back to what was open at the time, so undoing a rename shows the thing renamed.
        this.selectNearest(snapshot.selected);
        this.toast.set(null);
    }

    // --- selection ------------------------------------------------------------------------------

    select(path: Path): void {
        this.selected.set([...path]);
        this.showProblems.set(false);
        this.fullForm.set(false);
    }

    /** Opens the complete form of something that normally has a simplified screen. */
    openFullForm(path: Path): void {
        this.select(path);
        this.fullForm.set(true);
    }

    /** The place itself if it is an object or list, else the closest one containing it. */
    selectNearest(path: Path): void {
        let target = [...path];
        while (target.length > 0) {
            const value = getAt(this.data(), target);
            if (isObject(value) || Array.isArray(value)) {
                break;
            }
            target = target.slice(0, -1);
        }
        this.select(target);
    }

    /** Opens what a "$ref" points to, if it is in this document. */
    openRef(ref: unknown): void {
        if (typeof ref === 'string' && ref.startsWith('#/')) {
            const path = ref.slice(2).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
            if (getAt(this.data(), path) !== undefined) {
                this.selectNearest(path);
            }
        }
    }

    // --- changes --------------------------------------------------------------------------------

    /** Any change made of several steps, recorded as one undo step. */
    update(apply: (data: Record<string, unknown>) => void): boolean {
        return this.change(data => {
            apply(data);
            return true;
        }) === true;
    }

    /** Sets a value; undefined removes the field. */
    setValue(path: Path, value: unknown): void {
        this.change(data => (value === undefined ? deleteAt(data, path) : setAt(data, path, value)));
    }

    /** Replaces the whole document (from the source view); it must still be Swagger 2.0. */
    replaceDocument(value: unknown): boolean {
        if (!isObject(value) || value['swagger'] !== '2.0') {
            this.show({ kind: 'error', message: 'The document must stay an object with "swagger": "2.0".' });
            return false;
        }
        this.change(data => {
            for (const key of Object.keys(data)) {
                delete data[key];
            }
            Object.assign(data, value);
        });
        this.selectNearest(this.selected());
        return true;
    }

    rename(mapPath: Path, oldKey: string, newKey: string): void {
        const updated = this.change(data => renameEntry(data, mapPath, oldKey, newKey));
        if (updated === undefined) {
            return;
        }
        const selected = this.selected();
        if (selected.length > mapPath.length && String(selected[mapPath.length]) === oldKey && startsWith(selected, mapPath)) {
            const next = [...selected];
            next[mapPath.length] = newKey;
            this.selected.set(next);
        }
        if (updated > 0) {
            this.show({ kind: 'info', undoable: true, message: `Renamed "${oldKey}" to "${newKey}" and updated ${updated} reference(s) to it.` });
        }
    }

    move(parentPath: Path, key: Segment, direction: -1 | 1): void {
        const moved = this.change(data => moveEntry(data, parentPath, key, direction));
        const selected = this.selected();
        // A selected list item moves with its index.
        if (moved && typeof key === 'number' && selected.length > parentPath.length && startsWith(selected, parentPath)
            && Number(selected[parentPath.length]) === key) {
            const next = [...selected];
            next[parentPath.length] = key + direction;
            this.selected.set(next);
        }
    }

    /** Adds a named entry, starting from what the specification requires, and opens it. */
    addEntry(mapPath: Path, key: string, open = true): boolean {
        const data = this.data();
        if (!data) {
            return false;
        }
        const value = newValueAt(data, [...mapPath, key]);
        const ok = this.change(d => {
            addEntry(d, mapPath, key, value);
            return true;
        });
        if (ok && open && (isObject(value) || Array.isArray(value))) {
            this.select([...mapPath, key]);
        }
        return ok === true;
    }

    addItem(listPath: Path, value?: unknown, open = true): void {
        const data = this.data();
        if (!data) {
            return;
        }
        const length = Array.isArray(getAt(data, listPath)) ? (getAt(data, listPath) as unknown[]).length : 0;
        const item = value !== undefined ? value : newValueAt(data, [...listPath, length]);
        const index = this.change(d => appendItem(d, listPath, item));
        if (index !== undefined && open && (isObject(item) || Array.isArray(item))) {
            this.select([...listPath, index]);
        }
    }

    remove(path: Path): void {
        if (path.length === 0) {
            return;
        }
        const name = String(path[path.length - 1]);
        const done = this.change(data => {
            deleteAt(data, path);
            return true;
        });
        if (!done) {
            return;
        }
        if (startsWith(this.selected(), path)) {
            this.selectNearest(path.slice(0, -1));
        }
        this.show({ kind: 'info', undoable: true, message: typeof path[path.length - 1] === 'number' ? 'Item removed.' : `Removed "${name}".` });
    }

    // --- messages -------------------------------------------------------------------------------

    show(toast: Toast): void {
        clearTimeout(this.toastTimer);
        this.toast.set(toast);
        if (toast.kind === 'info') {
            this.toastTimer = setTimeout(() => this.toast.set(null), 6000);
        }
    }

    dismissToast(): void {
        clearTimeout(this.toastTimer);
        this.toast.set(null);
    }
}
