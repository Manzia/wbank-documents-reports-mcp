import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Case } from './types.ts';

type Schema = Record<string, unknown>;

// The JSON Schema keywords case.schema.json uses (as in cases/cases.test.mjs); any other keyword is an error, so a
// schema change can't silently go unchecked.
const KNOWN = new Set([
    '$schema',
    '$id',
    'title',
    'description',
    '$defs',
    'type',
    'enum',
    'pattern',
    'minLength',
    'minItems',
    'maxItems',
    'items',
    'properties',
    'required',
    'additionalProperties',
    '$ref',
    'minimum',
]);

const typeOf = (v: unknown): string => {
    if (Array.isArray(v)) return 'array';
    if (v === null) return 'null';
    if (Number.isInteger(v)) return 'integer';
    return typeof v;
};

export const validate = (value: unknown, s: Schema, path = '$', root: Schema = s): string[] => {
    const errors: string[] = [];
    for (const k of Object.keys(s)) if (!KNOWN.has(k)) errors.push(`${path}: schema keyword '${k}' not supported`);
    if (typeof s.$ref === 'string') {
        const target = s.$ref
            .replace(/^#\//, '')
            .split('/')
            .reduce<Schema>((o, k) => o[k] as Schema, root);
        return errors.concat(validate(value, target, path, root));
    }
    const t = typeOf(value);
    if (s.type && !(s.type === t || (s.type === 'number' && t === 'integer'))) {
        return [...errors, `${path}: expected ${String(s.type)}, got ${t}`];
    }
    if (Array.isArray(s.enum) && !s.enum.includes(value)) {
        errors.push(`${path}: ${JSON.stringify(value)} not in ${JSON.stringify(s.enum)}`);
    }
    if (typeof value === 'string') {
        if (typeof s.minLength === 'number' && value.length < s.minLength)
            errors.push(`${path}: shorter than ${s.minLength}`);
        if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(value)) {
            errors.push(`${path}: ${JSON.stringify(value)} does not match ${s.pattern}`);
        }
    }
    if (t === 'integer' && typeof s.minimum === 'number' && (value as number) < s.minimum) {
        errors.push(`${path}: below ${s.minimum}`);
    }
    if (Array.isArray(value)) {
        if (typeof s.minItems === 'number' && value.length < s.minItems)
            errors.push(`${path}: fewer than ${s.minItems} items`);
        if (typeof s.maxItems === 'number' && value.length > s.maxItems)
            errors.push(`${path}: more than ${s.maxItems} items`);
        if (s.items) value.forEach((v, i) => errors.push(...validate(v, s.items as Schema, `${path}[${i}]`, root)));
    }
    if (t === 'object') {
        const obj = value as Record<string, unknown>;
        const properties = (s.properties ?? {}) as Record<string, Schema>;
        for (const r of (s.required ?? []) as string[]) if (!(r in obj)) errors.push(`${path}: missing '${r}'`);
        for (const [k, v] of Object.entries(obj)) {
            if (k in properties) errors.push(...validate(v, properties[k], `${path}.${k}`, root));
            else if (s.additionalProperties === false) errors.push(`${path}: unexpected property '${k}'`);
            else if (typeof s.additionalProperties === 'object') {
                errors.push(...validate(v, s.additionalProperties as Schema, `${path}.${k}`, root));
            }
        }
    }
    return errors;
};

export interface LoadedCases {
    cases: Case[];
    // One line per problem, prefixed with the file name.
    errors: string[];
}

// Every case is checked, whatever a run selects, so a run never starts from a broken set.
export const loadCases = (evaluationDir: string): LoadedCases => {
    const casesDir = join(evaluationDir, 'cases');
    const schema = JSON.parse(readFileSync(join(evaluationDir, 'case.schema.json'), 'utf8')) as Schema;
    const files = readdirSync(casesDir)
        .filter((f) => f.endsWith('.json'))
        .sort();
    const cases: Case[] = [];
    const errors: string[] = [];
    for (const file of files) {
        let data: unknown;
        try {
            data = JSON.parse(readFileSync(join(casesDir, file), 'utf8'));
        } catch (error) {
            errors.push(`${file}: not valid JSON (${(error as Error).message})`);
            continue;
        }
        const problems = validate(data, schema);
        if (problems.length === 0) {
            const c = data as Case;
            if (!file.startsWith(`${c.id}-`)) problems.push(`file name does not start with the case ID ${c.id}`);
            if (c.reference_answer.turns.length !== c.turns.length) problems.push('not one reference answer per turn');
        }
        if (problems.length > 0) errors.push(...problems.map((p) => `${file}: ${p}`));
        else cases.push(data as Case);
    }
    const ids = cases.map((c) => c.id);
    for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) errors.push(`case ID ${id} is used twice`);
    if (files.length === 0) errors.push(`no case files in ${casesDir}`);
    return { cases, errors };
};

// Keeps the set's order. An unknown ID is an error, not an empty run.
export const selectCases = (cases: Case[], ids: string[]): Case[] => {
    if (ids.length === 0) return cases;
    const known = new Set(cases.map((c) => c.id));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length > 0) throw new Error(`unknown case ID: ${unknown.join(', ')}`);
    const wanted = new Set(ids);
    return cases.filter((c) => wanted.has(c.id));
};
