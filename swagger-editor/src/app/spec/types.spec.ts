import { applyToParameter, applyToSchema, choiceOf, parameterChoices, schemaChoices } from './types';

describe('type choices', () => {
    it('recognises what a schema is', () => {
        expect(choiceOf({ type: 'string', format: 'date' })).toBe('prim:string');
        expect(choiceOf({ $ref: '#/definitions/Book' })).toBe('ref:Book');
        expect(choiceOf({ type: 'array', items: { $ref: '#/definitions/Book' } })).toBe('arr-ref:Book');
        expect(choiceOf({ type: 'array', items: { type: 'integer' } })).toBe('arr:integer');
        expect(choiceOf({ type: 'object' })).toBe('prim:object');
        // What a single choice cannot express is "custom", and left alone.
        expect(choiceOf({ type: 'object', properties: { a: { type: 'string' } } })).toBeNull();
        expect(choiceOf({ allOf: [{ $ref: '#/definitions/A' }] })).toBeNull();
        expect(choiceOf({ type: 'array', items: { type: 'array', items: { type: 'string' } } })).toBeNull();
        expect(choiceOf(undefined)).toBeNull();
    });

    it('offers data types for schemas, plain values for parameters', () => {
        const forSchemas = schemaChoices(['Book']).map(c => c.label);
        expect(forSchemas).toContain('Book');
        expect(forSchemas).toContain('list of Book');
        expect(parameterChoices().map(c => c.label)).not.toContain('object');
        expect(parameterChoices(true).map(c => c.label)).toContain('file');
    });

    it('changes the type of a schema in place, keeping its description', () => {
        const before = { description: 'When it is due', type: 'string', format: 'date', example: '2026-01-01' };
        const after = applyToSchema(before, 'arr-ref:Book');
        expect(after).toEqual({ description: 'When it is due', type: 'array', items: { $ref: '#/definitions/Book' }, example: '2026-01-01' });
        expect(Object.keys(after)).toEqual(['description', 'type', 'items', 'example']);
        expect(applyToSchema(undefined, 'ref:Error')).toEqual({ $ref: '#/definitions/Error' });
    });

    it('changes the type of a parameter, keeping its name, place and description', () => {
        const before = { name: 'limit', in: 'query', type: 'integer', format: 'int32', description: 'How many' };
        const after = applyToParameter(before, 'arr:string');
        expect(Object.keys(after)).toEqual(['name', 'in', 'type', 'items', 'description']);
        expect(after['items']).toEqual({ type: 'string' });
        expect(after['format']).toBeUndefined();
    });
});
