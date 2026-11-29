import { describe, expect, it } from '@jest/globals';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadCases, selectCases, validate } from '../src/cases.ts';
import { makeCase } from './helpers.ts';

const EVALUATION_DIR = resolve(__dirname, '..', '..');

describe('validate', () => {
    it('accepts what the schema allows and reports what it forbids', () => {
        const s = { type: 'object', required: ['a'], properties: { a: { type: 'string', pattern: '^x$' } } };
        expect(validate({ a: 'x' }, s)).toEqual([]);
        expect(validate({}, { type: 'object', required: ['a'] })).toHaveLength(1);
        expect(validate({ b: 1 }, { type: 'object', additionalProperties: false })).toHaveLength(1);
        expect(validate({ b: 1 }, { type: 'object', additionalProperties: { type: 'string' } })).toHaveLength(1);
        expect(validate('y', { enum: ['x'] })).toHaveLength(1);
        expect(validate('y', { type: 'string', pattern: '^x$', minLength: 2 })).toHaveLength(2);
        expect(validate([], { type: 'array', minItems: 1 })).toHaveLength(1);
        expect(validate([1, 2], { type: 'array', maxItems: 1, items: { type: 'string' } })).toHaveLength(3);
        expect(validate(0, { type: 'integer', minimum: 1 })).toHaveLength(1);
        expect(validate(1, { type: 'number' })).toEqual([]);
        expect(validate(null, { type: 'object' })).toEqual(['$: expected object, got null']);
        expect(validate('a', { type: 'string', oneOf: [] })).toHaveLength(1);
    });

    it('follows $ref into $defs', () => {
        const s = { $defs: { n: { type: 'integer' } }, type: 'object', properties: { a: { $ref: '#/$defs/n' } } };
        expect(validate({ a: 'x' }, s)).toEqual(['$.a: expected integer, got string']);
    });
});

describe('loadCases', () => {
    it('loads the 41 cases of the evaluation set without errors', () => {
        const { cases, errors } = loadCases(EVALUATION_DIR);
        expect(errors).toEqual([]);
        expect(cases).toHaveLength(41);
        expect(cases[0].id).toBe('Q1-01');
    });

    it('reports broken files and keeps the valid ones', () => {
        const dir = mkdtempSync(join(tmpdir(), 'eval-cases-'));
        try {
            cpSync(join(EVALUATION_DIR, 'case.schema.json'), join(dir, 'case.schema.json'));
            const casesDir = join(dir, 'cases');
            mkdirSync(casesDir);
            const write = (name: string, data: unknown): void =>
                writeFileSync(join(casesDir, name), typeof data === 'string' ? data : JSON.stringify(data));
            cpSync(join(EVALUATION_DIR, 'cases', 'Q1-01-digital-learning-uganda.json'), join(casesDir, 'Q1-01-a.json'));
            cpSync(join(EVALUATION_DIR, 'cases', 'Q1-01-digital-learning-uganda.json'), join(casesDir, 'Q1-01-b.json'));
            cpSync(
                join(EVALUATION_DIR, 'cases', 'Q1-02-philippines-procurement-plans.json'),
                join(casesDir, 'Q9-x.json'),
            );
            write('Q1-03-bad.json', '{ not json');
            write('Q1-04-invalid.json', { id: 'Q1-04' });
            const twoTurns = makeCase({ id: 'Q1-05', query_id: 'Q1.5', turns: [{ user: 'a' }, { user: 'b' }] });
            write('Q1-05-turns.json', twoTurns);
            write('notes.txt', 'ignored');

            const { cases, errors } = loadCases(dir);
            expect(cases.map((c) => c.id)).toEqual(['Q1-01', 'Q1-01']);
            expect(errors).toEqual(
                expect.arrayContaining([
                    expect.stringMatching(/^Q1-03-bad\.json: not valid JSON/),
                    expect.stringMatching(/^Q1-04-invalid\.json: \$: missing 'query_id'/),
                    'Q1-05-turns.json: not one reference answer per turn',
                    'Q9-x.json: file name does not start with the case ID Q1-02',
                    'case ID Q1-01 is used twice',
                ]),
            );
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('fails on an empty set', () => {
        const dir = mkdtempSync(join(tmpdir(), 'eval-cases-'));
        try {
            cpSync(join(EVALUATION_DIR, 'case.schema.json'), join(dir, 'case.schema.json'));
            mkdirSync(join(dir, 'cases'));
            cpSync(join(EVALUATION_DIR, 'README.md'), join(dir, 'cases', 'README.md'));
            expect(loadCases(dir).errors).toEqual([`no case files in ${join(dir, 'cases')}`]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('selectCases', () => {
    const cases = [makeCase({ id: 'Q1-01' }), makeCase({ id: 'Q1-02' }), makeCase({ id: 'Q2-01' })];

    it('returns every case when none is named, else the named ones in set order', () => {
        expect(selectCases(cases, [])).toHaveLength(3);
        expect(selectCases(cases, ['Q2-01', 'Q1-01']).map((c) => c.id)).toEqual(['Q1-01', 'Q2-01']);
    });

    it('rejects an unknown ID', () => {
        expect(() => selectCases(cases, ['Q1-01', 'Q9-99'])).toThrow('unknown case ID: Q9-99');
    });
});
