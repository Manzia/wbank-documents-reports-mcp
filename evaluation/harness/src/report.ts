import { AGENT_MODEL_ID, ENDPOINT, GATE, JUDGE_EFFORT, JUDGE_MODEL_ID } from './config.ts';
import { RUBRIC_PARTS, type CaseResult, type RubricPart } from './types.ts';

export interface RunInfo {
    label: string;
    date: string;
    runs: number;
    // Every case of the set ran, so the launch gate applies.
    fullSet: boolean;
}

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

const failedParts = (r: CaseResult): RubricPart[] =>
    RUBRIC_PARTS.filter((p) => r.runs.some((run) => run.verdict && !run.verdict.parts[p].pass));

export const summarise = (results: CaseResult[], info: RunInfo): string => {
    const passed = results.filter((r) => r.pass).length;
    const needed = results[0]?.runsNeeded ?? 0;
    const lines = [
        `# Evaluation ${info.date}-${info.label}`,
        '',
        `- Endpoint: ${ENDPOINT}`,
        `- Agent: ${AGENT_MODEL_ID} on the Gemini API (no system instruction, no skill, default settings)`,
        `- Judge: ${JUDGE_MODEL_ID} on the Claude API (effort ${JUDGE_EFFORT})`,
        `- Runs per case: ${info.runs}; a case passes with at least ${needed} passing runs`,
        '',
        `**${passed} of ${results.length} cases pass.**`,
    ];
    if (info.fullSet) {
        const met = passed >= GATE.pass && results.length === GATE.of;
        lines.push('', `Launch gate (design §10.3, at least ${GATE.pass} of ${GATE.of}): ${met ? 'met' : 'not met'}.`);
    }

    lines.push('', '## Cases', '', '| Case | Query | Tier | Region | Runs passed | Result | Failed parts |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const r of results) {
        const errors = r.runs.filter((run) => run.error).length;
        const parts: string[] = failedParts(r);
        if (errors > 0) parts.push(`${errors} run error${errors > 1 ? 's' : ''}`);
        lines.push(
            `| ${r.id} | ${r.query_id} | ${r.tier} | ${r.region} | ${r.passes} of ${r.runs.length} | ${r.pass ? 'pass' : '**fail**'} | ${parts.join(', ') || '—'} |`,
        );
    }

    const failing = results.filter((r) => !r.pass);
    lines.push('', '## Failures by rubric part', '');
    if (failing.length === 0) lines.push('No failing cases.');
    else {
        lines.push('Failing runs of failing cases, per part (a run can fail several parts).', '');
        lines.push('| Part | Failing runs | Cases |', '|---|---|---|');
        for (const p of RUBRIC_PARTS) {
            const hits = failing.flatMap((r) =>
                r.runs.filter((run) => run.verdict && !run.verdict.parts[p].pass).map(() => r.id),
            );
            lines.push(`| ${p} | ${hits.length} | ${[...new Set(hits)].join(', ') || '—'} |`);
        }
        const errored = failing.flatMap((r) => r.runs.filter((run) => run.error).map(() => r.id));
        lines.push(`| (run error) | ${errored.length} | ${[...new Set(errored)].join(', ') || '—'} |`);

        lines.push('', '## Failure details', '');
        for (const r of failing) {
            lines.push(`### ${r.id}`, '');
            for (const run of r.runs) {
                if (run.error) lines.push(`- Run ${run.run}: error: ${cell(run.error)}`);
                else if (run.verdict && !run.verdict.pass) {
                    const reasons = RUBRIC_PARTS.filter((p) => !run.verdict?.parts[p].pass).map(
                        (p) => `${p}: ${cell(run.verdict?.parts[p].reason ?? '')}`,
                    );
                    lines.push(`- Run ${run.run}: ${reasons.join(' · ')}`);
                } else lines.push(`- Run ${run.run}: pass`);
            }
            lines.push('');
        }
    }
    return `${lines.join('\n').trimEnd()}\n`;
};
