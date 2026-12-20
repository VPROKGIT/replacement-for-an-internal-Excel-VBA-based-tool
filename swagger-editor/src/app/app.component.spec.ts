import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AppComponent } from './app.component';
import { EditorStore } from './editor.store';
import { SAMPLE_YAML } from './spec/sample';

describe('AppComponent', () => {
    let fixture: ComponentFixture<AppComponent>;
    let store: EditorStore;
    let page: HTMLElement;

    beforeEach(async () => {
        await TestBed.configureTestingModule({ imports: [AppComponent] }).compileComponents();
        fixture = TestBed.createComponent(AppComponent);
        store = TestBed.inject(EditorStore);
        page = fixture.nativeElement as HTMLElement;
    });

    function open() {
        store.load(SAMPLE_YAML, 'library-api.yaml');
        fixture.detectChanges();
    }

    function texts(selector: string): string[] {
        return Array.from(page.querySelectorAll(selector)).map(e => e.textContent!.replace(/\s+/g, ' ').trim());
    }

    /** Sets an input or select as a person would, and lets the screen catch up. */
    function change(element: Element | null, value: string): void {
        const input = element as HTMLInputElement;
        input.value = value;
        input.dispatchEvent(new Event('change'));
        fixture.detectChanges();
    }

    function optionValue(select: Element | null, label: string): string {
        return Array.from((select as HTMLSelectElement).options).find(o => o.textContent!.trim() === label)!.value;
    }

    it('starts on the welcome page', () => {
        fixture.detectChanges();
        expect(page.querySelector('.welcome h1')?.textContent).toContain('Edit a Swagger file');
    });

    it('lists the web services and the data types on the left, as in the sketch', () => {
        open();
        const boxes = texts('app-outline .box h2');
        expect(boxes[0]).toContain('WS');
        expect(boxes[1]).toContain('Data types');
        const labels = texts('app-outline .row .label');
        expect(labels).toEqual(jasmine.arrayContaining(['API settings', '/books', '/books/{bookId}', '/loans', 'NewBook', 'Book', 'Loan', 'Error']));
        expect(texts('app-outline .row .methods')).toContain('GP');
        expect(page.querySelector('.pill')?.textContent).toContain('Valid OpenAPI 2.0');
    });

    it('shows a web service with its URL, method tabs, input and return', () => {
        open();
        store.select(['paths', '/books']);
        fixture.detectChanges();
        expect((page.querySelector('#ws-url') as HTMLInputElement).value).toBe('/books');
        expect(texts('app-ws .tab')).toEqual(['GET', 'POST', 'PUT', 'DELETE']);
        expect(texts('app-ws .tab.active')).toEqual(['GET']);
        const input = page.querySelectorAll('app-ws .block')[0];
        expect(input.textContent).toContain('shared parameter limit');
        expect((input.querySelector('.row.param:not(.head) input.mono') as HTMLInputElement).value).toBe('author');
        const codes = Array.from(page.querySelectorAll('app-ws .block')[1].querySelectorAll('input.code')).map(i => (i as HTMLInputElement).value);
        expect(codes).toEqual(['200', 'default']);
    });

    it('adds a method from its empty tab, and edits a response type with the picker', () => {
        open();
        store.select(['paths', '/loans', 'put']);
        fixture.detectChanges();
        expect(page.querySelector('app-ws .tab-body.absent')?.textContent).toContain('no PUT method');
        (Array.from(page.querySelectorAll('app-ws button')).find(b => b.textContent!.includes('+ Add PUT')) as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(store.valueAt(['paths', '/loans', 'put', 'responses', '200'])).toEqual({ description: 'OK' });

        const picker = page.querySelectorAll('app-ws .block')[1].querySelector('.row.response app-type-picker select');
        change(picker, optionValue(picker, 'list of Loan'));
        expect(store.valueAt(['paths', '/loans', 'put', 'responses', '200'])).toEqual({
            description: 'OK', schema: { type: 'array', items: { $ref: '#/definitions/Loan' } },
        });
        expect(store.issues()).toEqual([]);
    });

    it('shows a data type as a table of fields; renaming a field renames it in "required" too', () => {
        open();
        store.select(['definitions', 'Loan']);
        fixture.detectChanges();
        expect(Array.from(page.querySelectorAll('app-data-type .row:not(.head) input.mono')).map(i => (i as HTMLInputElement).value))
            .toEqual(['bookId', 'due']);
        change(page.querySelector('app-data-type .row:not(.head) input.mono'), 'book');
        expect(Object.keys(store.valueAt(['definitions', 'Loan', 'properties']) as object)).toEqual(['book', 'due']);
        expect(store.valueAt(['definitions', 'Loan', 'required'])).toEqual(['book', 'due']);
    });

    it('undoing a rename shows the renamed thing again', () => {
        open();
        store.select(['paths', '/loans', 'post']);
        fixture.detectChanges();
        change(page.querySelector('#ws-url'), '/lendings');
        expect(store.selected()).toEqual(['paths', '/lendings', 'post']);
        store.undo();
        fixture.detectChanges();
        expect(store.selected()).toEqual(['paths', '/loans', 'post']);
        expect((page.querySelector('#ws-url') as HTMLInputElement).value).toBe('/loans');
        store.redo();
        expect(store.selected()).toEqual(['paths', '/lendings', 'post']);
    });

    it('"All fields" opens the complete form, and the outline brings the simple screen back', () => {
        open();
        store.select(['paths', '/books', 'get']);
        fixture.detectChanges();
        (Array.from(page.querySelectorAll('app-ws button')).filter(b => b.textContent!.trim() === 'All fields')[1] as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(page.querySelector('app-ws')).toBeNull();
        expect(page.querySelector('app-detail .chip')?.textContent).toContain('Operation');
        (Array.from(page.querySelectorAll('app-outline .row')).find(r => r.textContent!.includes('/books/{bookId}')) as HTMLElement).click();
        fixture.detectChanges();
        expect(page.querySelector('app-ws')).not.toBeNull();
    });

    it('marks a missing mandatory field next to the field and in the toolbar', () => {
        open();
        store.setValue(['info', 'version'], undefined);
        store.select(['info']);
        fixture.detectChanges();
        expect(page.querySelector('.pill')?.textContent).toContain('1 error(s)');
        expect(page.querySelector('app-detail .issues')?.textContent).toContain('"version" is required here.');
    });

    it('refuses an OpenAPI 3 file, saying so', () => {
        expect(store.load('openapi: 3.0.0\ninfo: {title: x, version: "1"}\npaths: {}', 'v3.yaml')).toBeFalse();
        expect(store.toast()?.message).toContain('Swagger / OpenAPI 2.0 only');
    });
});
