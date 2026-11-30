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
        expect(met).toContain('No failing cases and no call gaps.');

        const failing = all.map((r, i) => (i < 5 ? { ...r, pass: false, passes: 1 } : r));
        expect(summarise(failing, { label: 'x', date: 'd', runs: 3, fullSet: true })).toContain(
            'at least 37 of 41): not met.',
        );
    });

    it('lists failures by part and cause, run errors, and the reasons, escaping table cells', () => {
        const noisy = verdict({
            complete: { pass: false, cause: 'server', reason: 'Misses | the\nsecond part.' },
            scoped: { pass: false, cause: 'server', reason: 'No count.' },
        });
        const gap = verdict({ right_sources: { pass: false, cause: 'calls', reason: 'Never searched.' } });
        const results = [
            passing('Q1-01'),
            result('Q2-01', [
                run(1, noisy),
                run(2, undefined, 'ConversationError: turn 1: stopped'),
                run(3, verdict()),
            ]),
            result('Q2-02', [run(1, undefined, 'a'), run(2, undefined, 'b'), run(3, noisy)]),
            result('Q2-03', [run(1, gap), run(2, verdict()), run(3, verdict())]),
        ];
        const md = summarise(results, { label: 'r', date: 'd', runs: 3, fullSet: false });
        expect(md).toContain("it scores the server's tool outputs (design §10.3)");
        expect(md).toContain('its answers are not scored');
        expect(md).not.toContain('Re-judged');
        expect(md).toContain('**2 of 4 cases pass.**');
        expect(md).toContain('Runs that pass only because every failed part was a call gap: 1 (Q2-03).');
        expect(md).toContain(
            '| Q2-01 | Q2.1 | search_and_retrieve | none | 1 of 3 | **fail** | complete, scoped, 1 run error | — |',
        );
        expect(md).toContain(
            '| Q2-02 | Q2.2 | search_and_retrieve | none | 0 of 3 | **fail** | complete, scoped, 2 run errors | — |',
        );
        expect(md).toContain('| Q2-03 | Q2.3 | search_and_retrieve | none | 3 of 3 | pass | — | right_sources |');
        expect(md).toContain('| Q1-01 | Q1.1 | search_and_retrieve | none | 3 of 3 | pass | — | — |');
        expect(md).toContain('| complete | 2 | Q2-01, Q2-02 | 0 | — |');
        expect(md).toContain('| right_sources | 0 | — | 1 | Q2-03 |');
        expect(md).toContain('| (run error) | 3 | Q2-01, Q2-02 | — | — |');
        expect(md).toContain('### Q2-01 (fail)');
        expect(md).toContain(
            '- Run 1: fail: complete (server): Misses \\| the second part. · scoped (server): No count.',
        );
        expect(md).toContain('- Run 2: error: ConversationError: turn 1: stopped');
        expect(md).toContain('- Run 3: pass');
        expect(md).toContain('### Q2-03 (pass)');
        expect(md).toContain('- Run 1: pass: right_sources (calls): Never searched.');
        expect(md).not.toContain('### Q1-01');
        expect(md.endsWith('\n')).toBe(true);
    });

    it('counts a failed part without a cause, from an older verdict, as a server failure', () => {
        const old: Verdict = {
            parts: { ...verdict().parts, grounded: { pass: false, reason: 'Invented.' } },
            summary: 's',
            pass: false,
        };
        const md = summarise([result('Q1-01', [run(1, old), run(2, old), run(3, old)])], {
            label: 'r',
            date: 'd',
            runs: 3,
            fullSet: false,
            rejudgeOf: 'results/2026-11-30-run1',
        });
        expect(md).toContain('- Re-judged: the conversations recorded in results/2026-11-30-run1/, scored again');
        expect(md).toContain('| grounded | 3 | Q1-01 | 0 | — |');
        expect(md).toContain('Runs that pass only because every failed part was a call gap: 0.');
    });

    it('handles an empty result list', () => {
        expect(summarise([], { label: 'r', date: 'd', runs: 3, fullSet: false })).toContain('**0 of 0 cases pass.**');
    });
});
