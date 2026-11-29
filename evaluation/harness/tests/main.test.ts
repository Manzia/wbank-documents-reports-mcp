import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { mockClient } from 'aws-sdk-client-mock';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { main, type MainDeps } from '../src/main.ts';
import type { RateLimiter } from '../src/pacer.ts';
import type { CaseResult } from '../src/types.ts';
import { fakeServer, passingVerdict, textReply, toolReply, verdictReply } from './helpers.ts';

const EVALUATION_DIR = resolve(__dirname, '..', '..');
const bedrockMock = mockClient(BedrockRuntimeClient);

let dir: string;
let out: string[];
let err: string[];
let connected: RateLimiter[];

// A copy of the evaluation set with its own results directory, so nothing is written into the repo.
beforeEach(() => {
    bedrockMock.reset();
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

const deps = (overrides: Partial<MainDeps> = {}): MainDeps => ({
    evaluationDir: dir,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    today: () => '2026-11-29',
    createBedrock: () => new BedrockRuntimeClient({ region: 'us-east-1' }),
    connect: async (limiter) => {
        connected.push(limiter);
        return fakeServer();
    },
    ...overrides,
});

describe('main --dry-run', () => {
    it('validates every case and prints the plan without calling Bedrock or the server', async () => {
        const createBedrock = (): BedrockRuntimeClient => {
            throw new Error('Bedrock must not be created');
        };
        expect(await main(['--dry-run'], deps({ createBedrock }))).toBe(0);
        expect(out[0]).toBe('All 41 cases are valid.');
        const plan = out.join('\n');
        expect(plan).toContain('Cases: 41 of 41');
        expect(plan).toContain('Runs per case: 3 (a case passes with at least 2)');
        expect(plan).toContain('Conversations: 123, each judged once');
        expect(plan).toContain(
            'Agent: us.anthropic.claude-sonnet-5-5 on Bedrock (us-east-1); no system prompt, no skill',
        );
        expect(plan).toContain('Judge: us.anthropic.claude-opus-5-5 on Bedrock (us-east-1)');
        expect(plan).toContain('Server: https://worldbank-mcp.manzia.com/mcp');
        expect(plan).toContain('Pacing: at most 200 tool calls per 5 minutes; at most 2 cases in flight');
        expect(plan).toContain('Results: results/2026-11-29-run/');
        expect(out.at(-1)).toBe('Dry run: nothing was sent to Bedrock or the server.');
        expect(err).toEqual([]);
        expect(connected).toEqual([]);
        expect(bedrockMock.calls()).toHaveLength(0);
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
        // Q1-03: tool call, answer, verdict; per run. Q1-06: answers but the judge fails grounded.
        bedrockMock
            .on(ConverseCommand)
            .callsFake((input: { modelId: string; messages: { content: { text?: string }[] }[] }) => {
                const first = input.messages[0].content[0].text ?? '';
                if (input.modelId.includes('opus')) {
                    return first.includes('"id": "Q1-06"')
                        ? verdictReply({
                              ...passingVerdict,
                              grounded: { pass: false, reason: 'Invented report number.' },
                          })
                        : verdictReply(passingVerdict);
                }
                return input.messages.length === 1
                    ? toolReply([{ id: 't1', name: 'wb___search_documents', input: { query: 'x' } }])
                    : textReply('Answer [p. 1].');
            });
        expect(await main(['--case', 'Q1-03,Q1-06', '--runs', '3', '--label', 'test'], deps())).toBe(0);

        expect(connected).toHaveLength(1);
        const outDir = join(dir, 'results', '2026-11-29-test');
        expect(readdirSync(outDir).sort()).toEqual(['Q1-03.json', 'Q1-06.json', 'summary.md']);
        const q103 = JSON.parse(readFileSync(join(outDir, 'Q1-03.json'), 'utf8')) as CaseResult;
        expect(q103).toMatchObject({
            id: 'Q1-03',
            endpoint: 'https://worldbank-mcp.manzia.com/mcp',
            agentModel: 'us.anthropic.claude-sonnet-5-5',
            judgeModel: 'us.anthropic.claude-opus-5-5',
            runsNeeded: 2,
            passes: 3,
            pass: true,
        });
        expect(q103.runs).toHaveLength(3);
        expect(q103.runs[0].turns[0]).toMatchObject({ answer: 'Answer [p. 1].', steps: 2 });
        expect(q103.runs[0].turns[0].toolCalls[0]).toMatchObject({ name: 'wb___search_documents', output: 'ok' });
        expect(q103.runs[0].verdict?.parts.grounded.pass).toBe(true);
        const q106 = JSON.parse(readFileSync(join(outDir, 'Q1-06.json'), 'utf8')) as CaseResult;
        expect(q106).toMatchObject({ passes: 0, pass: false });

        const summary = readFileSync(join(outDir, 'summary.md'), 'utf8');
        expect(summary).toContain('**1 of 2 cases pass.**');
        expect(summary).not.toContain('Launch gate');
        expect(summary).toContain('| Q1-06 | Q1.6 | search_and_retrieve | none | 0 of 3 | **fail** | grounded |');
        expect(summary).toContain('| grounded | 3 | Q1-06 |');
        expect(summary).toContain('- Run 1: grounded: Invented report number.');
        expect(out).toContain('Q1-03 run 1/3: pass');
        expect(out).toContain('Q1-06: FAIL (0 of 3 runs)');
        expect(out.at(-1)).toBe(`1 of 2 cases pass. See ${outDir}/summary.md`);
    });

    it('records a run that errors and carries on', async () => {
        bedrockMock.on(ConverseCommand).rejects(new Error('model unavailable'));
        expect(await main(['--case', 'Q1-03', '--runs', '1'], deps())).toBe(0);
        const result = JSON.parse(
            readFileSync(join(dir, 'results', '2026-11-29-run', 'Q1-03.json'), 'utf8'),
        ) as CaseResult;
        expect(result.runs[0]).toMatchObject({ pass: false, error: 'Error: model unavailable' });
        expect(result.runs[0].turns).toMatchObject([{ turn: 1, steps: 1, answer: '', toolCalls: [] }]);
        expect(result.runs[0].verdict).toBeUndefined();
        expect(out).toContain('Q1-03 run 1/1: error (Error: model unavailable)');
    });

    it('refuses to overwrite an existing results directory', async () => {
        mkdirSync(join(dir, 'results', '2026-11-29-run'), { recursive: true });
        expect(await main(['--case', 'Q1-03'], deps())).toBe(1);
        expect(err.at(-1)).toMatch(/2026-11-29-run already exists; choose another --label\.$/);
        expect(connected).toEqual([]);
    });
});
