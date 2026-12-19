import { TestBed } from '@angular/core/testing';
import { AppComponent } from './app.component';
import { EditorStore } from './editor.store';
import { SAMPLE_YAML } from './spec/sample';

describe('AppComponent', () => {
    beforeEach(async () => {
        await TestBed.configureTestingModule({ imports: [AppComponent] }).compileComponents();
    });

    function open() {
        const fixture = TestBed.createComponent(AppComponent);
        const store = TestBed.inject(EditorStore);
        store.load(SAMPLE_YAML, 'library-api.yaml');
        fixture.detectChanges();
        return { fixture, store, page: fixture.nativeElement as HTMLElement };
    }

    function texts(page: HTMLElement, selector: string): string[] {
        return Array.from(page.querySelectorAll(selector)).map(e => e.textContent!.replace(/\s+/g, ' ').trim());
    }

    it('starts on the welcome page', () => {
        const fixture = TestBed.createComponent(AppComponent);
        fixture.detectChanges();
        expect((fixture.nativeElement as HTMLElement).querySelector('.welcome h1')?.textContent).toContain('Edit a Swagger file');
    });

    it('outlines the API and shows it as valid', () => {
        const { page } = open();
        const labels = texts(page, 'app-outline .row .label');
        expect(labels).toContain('/books');
        expect(labels).toContain('Add a book');
        expect(labels).toContain('Book');
        expect(texts(page, 'app-outline .row .method')).toContain('post');
        expect(page.querySelector('.pill')?.textContent).toContain('Valid OpenAPI 2.0');
    });

    it('shows an operation with its parameters and responses in the page', () => {
        const { fixture, store, page } = open();
        store.select(['paths', '/books', 'get']);
        fixture.detectChanges();
        expect(page.querySelector('app-detail .chip')?.textContent).toContain('Operation');
        expect(page.querySelector('app-detail h1')?.textContent).toContain('/books');
        // Name and summary are separate elements: joined with a space, as they look on screen.
        const entries = Array.from(page.querySelectorAll('app-detail .entry-open'))
            .map(e => Array.from(e.children).map(c => c.textContent!.trim()).join(' '));
        expect(entries).toContain('limit \u2192 limit');
        expect(entries).toContain('author query \u00b7 string');
        expect(entries).toContain('200 The books \u00b7 array of \u2192 Book');
    });

    it('marks a missing mandatory field next to the field and in the toolbar', () => {
        const { fixture, store, page } = open();
        store.setValue(['info', 'version'], undefined);
        store.select(['info']);
        fixture.detectChanges();
        expect(page.querySelector('.pill')?.textContent).toContain('1 error(s)');
        expect(page.querySelector('app-detail .issues')?.textContent).toContain('"version" is required here.');
        const version = Array.from(page.querySelectorAll('app-detail .field')).find(f => f.querySelector('code')?.textContent === 'version');
        expect(version?.querySelector('.req')).not.toBeNull();
    });

    it('refuses an OpenAPI 3 file, saying so', () => {
        const store = TestBed.inject(EditorStore);
        expect(store.load('openapi: 3.0.0\ninfo: {title: x, version: "1"}\npaths: {}', 'v3.yaml')).toBeFalse();
        expect(store.toast()?.message).toContain('Swagger / OpenAPI 2.0 only');
    });
});
