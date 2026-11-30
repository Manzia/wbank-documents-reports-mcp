import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { main, type MainDeps } from '../src/main.ts';
import type { RateLimiter } from '../src/pacer.ts';
import type { Models } from '../src/run.ts';
import type { CaseResult } from '../src/types.ts';
import type { ClaudeClient } from '../src/judge.ts';
import type { Keyed } from '../src/keys.ts';
import {
    claudeRefusal,
    direct,
    fakeClaude,
    fakeGemini,
    fakeModels,
    fakeServer,
    geminiCalls,
    geminiText,
    passingVerdict,
    turnRecord,
    verdictReply,
    type FakeClaude,
} from './helpers.ts';

const EVALUATION_DIR = resolve(__dirname, '..', '..');

let dir: string;
let out: string[];
let err: string[];
let connected: RateLimiter[];

// A copy of the evaluation set with its own results directory, so nothing is written into the repo.
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eval-main-'));
    cpSync(join(EVALUATION_DIR, 'case.schema.json'), join(dir, 'case.schema.json'));
    cpSync(join(EVALUATION_DIR, 'cases'), join(dir, 'cases'), {
        recursive: true,
        filter: (src) => !src.endsWith('.mjs'),
    });
    out = [];
    err = [];
    connected = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Q1-03: a tool call, then an answer, per run. The judge fails Q1-06 on grounded and passes everything else.
const scriptedModels = (): Models => {
    const gemini = fakeGemini((params) =>
        (params.contents as unknown[]).length === 1
            ? geminiCalls([{ id: 'c1', name: 'wb___search_documents', args: { query: 'x' } }])
            : geminiText('Answer [p. 1].'),
    );
    const claude = fakeClaude((params) =>
        String(params.messages[0].content).includes('"id": "Q1-06"')
            ? verdictReply({ ...passingVerdict, grounded: { pass: false, reason: 'Invented report number.' } })
            : verdictReply(passingVerdict),
    );
    return fakeModels(gemini, claude);
};

const deps = (overrides: Partial<MainDeps> = {}): MainDeps => ({
    evaluationDir: dir,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    today: () => '2026-11-29',
    createModels: async () => scriptedModels(),
    createJudge: async () => {
        throw new Error('no judge key may be read here');
    },
    connect: async (limiter) => {
        connected.push(limiter);
        return fakeServer();
    },
    ...overrides,
});

describe('main --dry-run', () => {
    it('validates every case and prints the plan without reading a secret or calling a model or the server', async () => {
        const createModels = async (): Promise<Models> => {
            throw new Error('no key may be read in a dry run');
        };
        expect(await main(['--dry-run'], deps({ createModels }))).toBe(0);
        expect(out[0]).toBe('All 41 cases are valid.');
        const plan = out.join('\n');
        expect(plan).toContain('Cases: 41 of 41');
        expect(plan).toContain('Runs per case: 3 (a case passes with at least 2)');
        expect(plan).toContain('Conversations: 123, each judged once');
        expect(plan).toContain(
            'Agent: gemini-3.8-flash on the Gemini API; no system instruction, no skill, default settings',
        );
        expect(plan).toContain('Judge: claude-haiku-5-5 on the Claude API, effort high');
        expect(plan).toContain(
            'Keys: Secrets Manager wbank-documents-reports-mcp/gemini/access-WdKi1A and wbank-documents-reports-mcp/claude/access (read only for a real run)',
        );
        expect(plan).toContain('Server: https://worldbank-mcp.manzia.com/mcp');
        expect(plan).toContain('Pacing: at most 200 tool calls per 5 minutes; at most 2 cases in flight');
        expect(plan).toContain('Results: results/2026-11-29-run/');
        expect(out.at(-1)).toBe('Dry run: no secret was read and nothing was sent to either model or the server.');
        expect(err).toEqual([]);
        expect(connected).toEqual([]);
    });

    it('limits the plan with --case and --runs', async () => {
        expect(await main(['--dry-run', '--case', 'Q3-11,Q1-09', '--runs', '1', '--label', 'fix'], deps())).toBe(0);
        const plan = out.join('\n');
        expect(plan).toContain('Cases: 2 of 41');
        expect(plan).toMatch(/Q1-09 +search_and_retrieve +2 turns/);
        expect(plan).toMatch(/Q3-11 +project_centred_reading +1 turn /);
        expect(plan).toContain('Conversations: 2, each judged once');
        expect(plan).toContain('Results: results/2026-11-29-fix/');
    });

    it('fails on a broken case, naming the file', async () => {
        writeFileSync(join(dir, 'cases', 'Q1-01-digital-learning-uganda.json'), '{"id": "Q1-01"}');
        expect(await main(['--dry-run'], deps())).toBe(1);
        expect(err[0]).toMatch(/problems in the evaluation set:$/);
        expect(err).toContain("  Q1-01-digital-learning-uganda.json: $: missing 'query_id'");
        expect(out).toEqual([]);
    });

    it('warns about reference answers not yet reviewed', async () => {
        const file = join(dir, 'cases', 'Q1-02-philippines-procurement-plans.json');
        const data = JSON.parse(readFileSync(file, 'utf8'));
        data.reference_answer.review = 'pending';
        writeFileSync(file, JSON.stringify(data));
        expect(await main(['--dry-run'], deps())).toBe(0);
        expect(err).toEqual(['Warning: reference answers not reviewed: Q1-02']);
    });
});

describe('main arguments', () => {
    it('prints usage for --help and for bad arguments', async () => {
        expect(await main(['--help'], deps())).toBe(0);
        expect(out[0]).toMatch(/^Usage: npm run eval --/);
        expect(await main(['--runs', 'x'], deps())).toBe(2);
        expect(err[0]).toMatch(/^--runs must be a whole number/);
        expect(await main(['--case', 'Q9-99', '--dry-run'], deps())).toBe(2);
        expect(err.at(-1)).toBe('unknown case ID: Q9-99');
    });

    it('rethrows anything that is not a usage error', async () => {
        await expect(main(null as unknown as string[], deps())).rejects.toThrow(TypeError);
    });
});

describe('main run', () => {
    it('runs the selected cases, writes one JSON file per case and the summary', async () => {
        expect(await main(['--case', 'Q1-03,Q1-06', '--runs', '3', '--label', 'test'], deps())).toBe(0);

        expect(connected).toHaveLength(1);
        const outDir = join(dir, 'results', '2026-11-29-test');
        expect(readdirSync(outDir).sort()).toEqual(['Q1-03.json', 'Q1-06.json', 'summary.md']);
        const q103 = JSON.parse(readFileSync(join(outDir, 'Q1-03.json'), 'utf8')) as CaseResult;
        expect(q103).toMatchObject({
            id: 'Q1-03',
            endpoint: 'https://worldbank-mcp.manzia.com/mcp',
            agentModel: 'gemini-3.8-flash',
            judgeModel: 'claude-haiku-5-5',
            runsNeeded: 2,
            passes: 3,
            pass: true,
        });
        expect(q103.runs).toHaveLength(3);
        expect(q103.runs[0].turns[0]).toMatchObject({ answer: 'Answer [p. 1].', steps: 2, stopReason: 'STOP' });
        expect(q103.runs[0].turns[0].toolCalls[0]).toMatchObject({ name: 'wb___search_documents', output: 'ok' });
        expect(q103.runs[0].verdict?.parts.grounded.pass).toBe(true);
        const q106 = JSON.parse(readFileSync(join(outDir, 'Q1-06.json'), 'utf8')) as CaseResult;
        expect(q106).toMatchObject({ passes: 0, pass: false });

        const summary = readFileSync(join(outDir, 'summary.md'), 'utf8');
        expect(summary).toContain('- Agent: gemini-3.8-flash on the Gemini API');
        expect(summary).toContain('Judge: claude-haiku-5-5 on the Claude API');
        expect(summary).toContain('**1 of 2 cases pass.**');
        expect(summary).not.toContain('Launch gate');
        expect(summary).toContain('| Q1-06 | Q1.6 | search_and_retrieve | none | 0 of 3 | **fail** | grounded | — |');
        expect(summary).toContain('| grounded | 3 | Q1-06 | 0 | — |');
        expect(summary).toContain('- Run 1: fail: grounded (server): Invented report number.');
        expect(out).toContain('Q1-03 run 1/3: pass');
        expect(out).toContain('Q1-06: FAIL (0 of 3 runs)');
        expect(out.at(-1)).toBe(`1 of 2 cases pass. See ${outDir}/summary.md`);
    });

    it('records a run that errors and carries on', async () => {
        const gemini = fakeGemini(() => {
            throw new Error('model unavailable');
        });
        const models = fakeModels(
            gemini,
            fakeClaude(() => verdictReply(passingVerdict)),
        );
        expect(await main(['--case', 'Q1-03', '--runs', '1'], deps({ createModels: async () => models }))).toBe(0);
        const result = JSON.parse(
            readFileSync(join(dir, 'results', '2026-11-29-run', 'Q1-03.json'), 'utf8'),
        ) as CaseResult;
        expect(result.runs[0]).toMatchObject({ pass: false, error: 'Error: model unavailable' });
        expect(result.runs[0].turns).toMatchObject([{ turn: 1, steps: 1, answer: '', toolCalls: [] }]);
        expect(result.runs[0].verdict).toBeUndefined();
        expect(out).toContain('Q1-03 run 1/1: error (Error: model unavailable)');
    });

    it('stops before connecting when a key cannot be read', async () => {
        const createModels = async (): Promise<Models> => {
            throw new Error('secret wbank-documents-reports-mcp/claude/access has no claude-api-key');
        };
        await expect(main(['--case', 'Q1-03'], deps({ createModels }))).rejects.toThrow('has no claude-api-key');
        expect(connected).toEqual([]);
        expect(existsSync(join(dir, 'results'))).toBe(false);
    });

    it('refuses to overwrite an existing results directory', async () => {
        mkdirSync(join(dir, 'results', '2026-11-29-run'), { recursive: true });
        expect(await main(['--case', 'Q1-03'], deps())).toBe(1);
        expect(err.at(-1)).toMatch(/2026-11-29-run already exists; choose another --label\.$/);
        expect(connected).toEqual([]);
    });
});

describe('main --rejudge', () => {
    const noModels = async (): Promise<Models> => {
        throw new Error('--rejudge may not read the Gemini key');
    };
    const noServer = async (): Promise<never> => {
        throw new Error('--rejudge may not connect to the server');
    };
    const judgeWith = (claude: FakeClaude): Partial<MainDeps> => ({
        createModels: noModels,
        connect: noServer,
        createJudge: async (): Promise<Keyed<ClaudeClient>> => direct(claude),
    });
    const record = (runs: CaseResult['runs'], id = 'Q1-03'): CaseResult => ({
        id,
        query_id: 'Q1.3',
        tier: 'search_and_retrieve',
        region: 'none',
        endpoint: 'https://worldbank-mcp.manzia.com/mcp',
        agentModel: 'gemini-3.8-flash',
        judgeModel: 'claude-haiku-5-5',
        runsNeeded: 2,
        runs,
        passes: 0,
        pass: false,
    });
    const writeSource = (name: string, files: Record<string, unknown>): void => {
        const src = join(dir, 'results', name);
        mkdirSync(src, { recursive: true });
        for (const [file, data] of Object.entries(files)) {
            writeFileSync(join(src, file), typeof data === 'string' ? data : JSON.stringify(data));
        }
    };

    it('judges the recorded conversations again, reading only the Claude key', async () => {
        expect(await main(['--case', 'Q1-03,Q1-06', '--label', 'test'], deps())).toBe(0);
        out = [];
        // Q1-03 has a call gap (passes); Q1-06 a server failure.
        const claude = fakeClaude((params) =>
            String(params.messages[0].content).includes('"id": "Q1-06"')
                ? verdictReply({ ...passingVerdict, scoped: { pass: false, cause: 'server', reason: 'No count.' } })
                : verdictReply({ ...passingVerdict, complete: { pass: false, cause: 'calls', reason: 'Not read.' } }),
        );
        expect(await main(['--rejudge', '2026-11-29-test'], deps(judgeWith(claude)))).toBe(0);
        expect(claude.requests).toHaveLength(6);
        expect(String(claude.requests[0].messages[0].content)).not.toContain('Answer [p. 1].');

        const outDir = join(dir, 'results', '2026-11-29-test-rejudge');
        expect(readdirSync(outDir).sort()).toEqual(['Q1-03.json', 'Q1-06.json', 'summary.md']);
        const before = JSON.parse(readFileSync(join(dir, 'results', '2026-11-29-test', 'Q1-03.json'), 'utf8'));
        const q103 = JSON.parse(readFileSync(join(outDir, 'Q1-03.json'), 'utf8')) as CaseResult;
        expect(q103).toMatchObject({ passes: 3, pass: true, rejudgeOf: 'results/2026-11-29-test' });
        expect(q103.runs.map((r) => r.turns)).toEqual(before.runs.map((r: { turns: unknown }) => r.turns));
        expect(q103.runs[0].verdict).toMatchObject({ pass: true, allPartsPass: false });
        const q106 = JSON.parse(readFileSync(join(outDir, 'Q1-06.json'), 'utf8')) as CaseResult;
        expect(q106).toMatchObject({ passes: 0, pass: false });

        const summary = readFileSync(join(outDir, 'summary.md'), 'utf8');
        expect(summary).toContain('- Re-judged: the conversations recorded in results/2026-11-29-test/, scored again');
        expect(summary).toContain('Runs that pass only because every failed part was a call gap: 3 (Q1-03).');
        expect(out[0]).toBe('All 41 cases are valid.');
        expect(out).toContain('Re-judge plan');
        expect(out).toContain('  Conversations: 6, judged again; no agent or server call');
        expect(out.at(-1)).toBe(`1 of 2 cases pass. See ${outDir}/summary.md`);
    });

    it('keeps a failed conversation, judges again a run whose judging failed, and records a new judge error', async () => {
        const turns = [turnRecord()];
        writeSource('2026-11-30-run1', {
            'Q1-03.json': record([
                { run: 1, startedAt: 't', durationMs: 1, turns, error: 'Error: model unavailable', pass: false },
                {
                    run: 2,
                    startedAt: 't',
                    durationMs: 1,
                    turns,
                    error: 'JudgeError: the judge refused (x)',
                    pass: false,
                },
                { run: 3, startedAt: 't', durationMs: 1, turns, pass: true },
            ]),
            'summary.md': '# old',
        });
        const claude = fakeClaude((_, n) => (n === 1 ? verdictReply(passingVerdict) : claudeRefusal('cyber')));
        expect(await main(['--rejudge', '2026-11-30-run1'], deps(judgeWith(claude)))).toBe(0);
        expect(claude.requests).toHaveLength(2);
        const result = JSON.parse(
            readFileSync(join(dir, 'results', '2026-11-29-run1-rejudge', 'Q1-03.json'), 'utf8'),
        ) as CaseResult;
        expect(result.runs[0]).toMatchObject({ error: 'Error: model unavailable', pass: false });
        expect(result.runs[0].verdict).toBeUndefined();
        expect(result.runs[1]).toMatchObject({ pass: true });
        expect(result.runs[1].error).toBeUndefined();
        expect(result.runs[2]).toMatchObject({ error: 'JudgeError: the judge refused (cyber)', pass: false });
        expect(result).toMatchObject({ passes: 1, pass: false, runsNeeded: 2 });
        expect(out).toContain('Q1-03 run 1/3: error (Error: model unavailable)');
    });

    it('prints the plan in a dry run without reading a key', async () => {
        writeSource('2026-11-30-run1', { 'Q1-03.json': record([]), 'Q1-06.json': record([], 'Q1-06') });
        expect(await main(['--rejudge', '2026-11-30-run1', '--dry-run', '--case', 'Q1-06'], deps())).toBe(0);
        expect(out).toContain('  Source: results/2026-11-30-run1/ (2 cases)');
        expect(out).toContain('  Cases: 1 of 2');
        expect(out).toContain(
            '  Key: Secrets Manager wbank-documents-reports-mcp/claude/access (read only for a real run)',
        );
        expect(out).toContain('  Results: results/2026-11-29-run1-rejudge/');
        expect(out.at(-1)).toBe('Dry run: no secret was read and nothing was sent to the judge.');
    });

    it('refuses a missing, empty or malformed source, cases outside it, and an existing results directory', async () => {
        expect(await main(['--rejudge', 'nope', '--dry-run'], deps())).toBe(1);
        expect(err.at(-1)).toMatch(/results\/nope does not exist$/);

        writeSource('empty', { 'summary.md': 'x' });
        expect(await main(['--rejudge', 'empty', '--dry-run'], deps())).toBe(1);
        expect(err.at(-1)).toMatch(/holds no case results$/);

        writeSource('broken', { 'Q1-03.json': '{' });
        expect(await main(['--rejudge', 'broken', '--dry-run'], deps())).toBe(1);
        expect(err.at(-1)).toBe('Q1-03.json is not JSON');

        writeSource('other', { 'Q1-03.json': { hello: 1 } });
        expect(await main(['--rejudge', 'other', '--dry-run'], deps())).toBe(1);
        expect(err.at(-1)).toBe('Q1-03.json is not a case result');

        writeSource('stray', { 'Q9-99.json': record([], 'Q9-99') });
        expect(await main(['--rejudge', 'stray', '--dry-run'], deps())).toBe(1);
        expect(err.at(-1)).toBe('results/stray has results for cases not in the set: Q9-99');

        writeSource('one', { 'Q1-03.json': record([]) });
        expect(await main(['--rejudge', 'one', '--case', 'Q1-06', '--dry-run'], deps())).toBe(2);
        expect(err.at(-1)).toBe('not in results/one: Q1-06');

        mkdirSync(join(dir, 'results', '2026-11-29-one-rejudge'));
        expect(await main(['--rejudge', 'one'], deps())).toBe(1);
        expect(err.at(-1)).toMatch(/2026-11-29-one-rejudge already exists; choose another --label\.$/);
    });
});
