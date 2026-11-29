import { describe, expect, it } from '@jest/globals';
import { parseVerdict } from '../src/judge.ts';
import { summarise } from '../src/report.ts';
import type { CaseResult, RunRecord, Verdict } from '../src/types.ts';
import { passingVerdict } from './helpers.ts';

const verdict = (overrides: Record<string, unknown> = {}): Verdict =>
    parseVerdict({ ...passingVerdict, ...overrides }) as Verdict;

const run = (n: number, v?: Verdict, error?: string): RunRecord => ({
    run: n,
    startedAt: '2026-11-29T00:00:00.000Z',
    durationMs: 1,
    turns: [],
    ...(v ? { verdict: v } : {}),
    ...(error ? { error } : {}),
    pass: !error && (v?.pass ?? false),
});

const result = (id: string, runs: RunRecord[]): CaseResult => {
    const passes = runs.filter((r) => r.pass).length;
    return {
        id,
        query_id: id.replace('-0', '.').replace('-', '.'),
        tier: 'search_and_retrieve',
        region: 'none',
        endpoint: 'https://worldbank-mcp.manzia.com/mcp',
        agentModel: 'a',
        judgeModel: 'j',
        runsNeeded: 2,
        runs,
        passes,
        pass: passes >= 2,
    };
};

const passing = (id: string): CaseResult => result(id, [run(1, verdict()), run(2, verdict()), run(3, verdict())]);

describe('summarise', () => {
    it('reports the launch gate on a full set', () => {
        const all = Array.from({ length: 41 }, (_, i) => passing(`Q${i}`));
        const met = summarise(all, { label: 'launch', date: '2026-12-01', runs: 3, fullSet: true });
        expect(met).toContain('# Evaluation 2026-12-01-launch');
        expect(met).toContain('**41 of 41 cases pass.**');
        expect(met).toContain('Launch gate (design §10.3, at least 37 of 41): met.');
        expect(met).toContain('No failing cases.');

        const failing = all.map((r, i) => (i < 5 ? { ...r, pass: false, passes: 1 } : r));
        expect(summarise(failing, { label: 'x', date: 'd', runs: 3, fullSet: true })).toContain(
            'at least 37 of 41): not met.',
        );
    });

    it('lists failures by rubric part, run errors, and the reasons, escaping table cells', () => {
        const noisy = verdict({
            complete: { pass: false, reason: 'Misses | the\nsecond part.' },
            scoped: { pass: false, reason: 'No note.' },
        });
        const results = [
            passing('Q1-01'),
            result('Q2-01', [
                run(1, noisy),
                run(2, undefined, 'ConversationError: turn 1: stopped'),
                run(3, verdict()),
            ]),
            result('Q2-02', [run(1, undefined, 'a'), run(2, undefined, 'b'), run(3, noisy)]),
        ];
        const md = summarise(results, { label: 'r', date: 'd', runs: 3, fullSet: false });
        expect(md).toContain('**1 of 3 cases pass.**');
        expect(md).toContain(
            '| Q2-01 | Q2.1 | search_and_retrieve | none | 1 of 3 | **fail** | complete, scoped, 1 run error |',
        );
        expect(md).toContain(
            '| Q2-02 | Q2.2 | search_and_retrieve | none | 0 of 3 | **fail** | complete, scoped, 2 run errors |',
        );
        expect(md).toContain('| Q1-01 | Q1.1 | search_and_retrieve | none | 3 of 3 | pass | — |');
        expect(md).toContain('| complete | 2 | Q2-01, Q2-02 |');
        expect(md).toContain('| right_sources | 0 | — |');
        expect(md).toContain('| (run error) | 3 | Q2-01, Q2-02 |');
        expect(md).toContain('- Run 1: complete: Misses \\| the second part. · scoped: No note.');
        expect(md).toContain('- Run 2: error: ConversationError: turn 1: stopped');
        expect(md).toContain('- Run 3: pass');
        expect(md.endsWith('\n')).toBe(true);
    });

    it('handles an empty result list', () => {
        expect(summarise([], { label: 'r', date: 'd', runs: 3, fullSet: false })).toContain('**0 of 0 cases pass.**');
    });
});
