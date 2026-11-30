import { AGENT_MODEL_ID, ENDPOINT, GATE, JUDGE_EFFORT, JUDGE_MODEL_ID } from './config.ts';
import { RUBRIC_PARTS, type Cause, type CaseResult, type RubricPart, type RunRecord } from './types.ts';

export interface RunInfo {
    label: string;
    date: string;
    runs: number;
    // Every case of the set ran, so the launch gate applies.
    fullSet: boolean;
    // Set by --rejudge: the results directory whose conversations were judged again.
    rejudgeOf?: string;
}

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

// A failed part without a cause comes from a verdict before OPS-006 and counts as a server failure.
const failedFor = (run: RunRecord, p: RubricPart, cause: Cause): boolean => {
    const part = run.verdict?.parts[p];
    return part !== undefined && !part.pass && (part.cause ?? 'server') === cause;
};

const partsFailed = (r: CaseResult, cause: Cause): RubricPart[] =>
    RUBRIC_PARTS.filter((p) => r.runs.some((run) => failedFor(run, p, cause)));

const unique = (ids: string[]): string => [...new Set(ids)].join(', ') || '—';

export const summarise = (results: CaseResult[], info: RunInfo): string => {
    const passed = results.filter((r) => r.pass).length;
    const needed = results[0]?.runsNeeded ?? 0;
    const allRuns = results.flatMap((r) => r.runs.map((run) => ({ id: r.id, run })));
    const gapOnly = allRuns.filter(({ run }) => run.pass && run.verdict && run.verdict.allPartsPass === false);
    const lines = [
        `# Evaluation ${info.date}-${info.label}`,
        '',
        `- Endpoint: ${ENDPOINT}`,
        `- Agent: ${AGENT_MODEL_ID} on the Gemini API (no system instruction, no skill, default settings); it drives the tool calls, and its answers are not scored`,
        `- Judge: ${JUDGE_MODEL_ID} on the Claude API (effort ${JUDGE_EFFORT}); it scores the server's tool outputs (design §10.3)`,
        ...(info.rejudgeOf ? [`- Re-judged: the conversations recorded in ${info.rejudgeOf}/, scored again`] : []),
        `- Runs per case: ${info.runs}; a case passes with at least ${needed} passing runs`,
        '- A run passes when no rubric part failed for a server cause. A part the agent left unmet by not making a call (cause `calls`) is reported, not counted.',
        '',
        `**${passed} of ${results.length} cases pass.**`,
    ];
    if (info.fullSet) {
        const met = passed >= GATE.pass && results.length === GATE.of;
        lines.push('', `Launch gate (design §10.3, at least ${GATE.pass} of ${GATE.of}): ${met ? 'met' : 'not met'}.`);
    }
    lines.push(
        '',
        `Runs that pass only because every failed part was a call gap: ${gapOnly.length}${gapOnly.length ? ` (${unique(gapOnly.map((g) => g.id))})` : ''}.`,
    );

    lines.push(
        '',
        '## Cases',
        '',
        '| Case | Query | Tier | Region | Runs passed | Result | Server failures | Call gaps |',
    );
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const r of results) {
        const errors = r.runs.filter((run) => run.error).length;
        const server: string[] = partsFailed(r, 'server');
        if (errors > 0) server.push(`${errors} run error${errors > 1 ? 's' : ''}`);
        lines.push(
            `| ${r.id} | ${r.query_id} | ${r.tier} | ${r.region} | ${r.passes} of ${r.runs.length} | ${r.pass ? 'pass' : '**fail**'} | ${server.join(', ') || '—'} | ${partsFailed(r, 'calls').join(', ') || '—'} |`,
        );
    }

    lines.push('', '## Failures by rubric part', '', 'All runs, per part (a run can fail several parts).', '');
    lines.push('| Part | Runs failed (server) | Cases | Runs with a call gap | Cases |', '|---|---|---|---|---|');
    for (const p of RUBRIC_PARTS) {
        const server = allRuns.filter(({ run }) => failedFor(run, p, 'server')).map((x) => x.id);
        const calls = allRuns.filter(({ run }) => failedFor(run, p, 'calls')).map((x) => x.id);
        lines.push(`| ${p} | ${server.length} | ${unique(server)} | ${calls.length} | ${unique(calls)} |`);
    }
    const errored = allRuns.filter(({ run }) => run.error).map((x) => x.id);
    lines.push(`| (run error) | ${errored.length} | ${unique(errored)} | — | — |`);

    const withDetail = results.filter((r) => !r.pass || r.runs.some((run) => run.verdict?.allPartsPass === false));
    lines.push('', '## Details', '');
    if (withDetail.length === 0) lines.push('No failing cases and no call gaps.');
    for (const r of withDetail) {
        lines.push(`### ${r.id} (${r.pass ? 'pass' : 'fail'})`, '');
        for (const run of r.runs) {
            if (run.error) lines.push(`- Run ${run.run}: error: ${cell(run.error)}`);
            else if (run.verdict && run.verdict.allPartsPass === false) {
                const reasons = RUBRIC_PARTS.filter((p) => !run.verdict?.parts[p].pass).map((p) => {
                    const part = run.verdict?.parts[p];
                    return `${p} (${part?.cause ?? 'server'}): ${cell(part?.reason ?? '')}`;
                });
                lines.push(`- Run ${run.run}: ${run.pass ? 'pass' : 'fail'}: ${reasons.join(' · ')}`);
            } else lines.push(`- Run ${run.run}: pass`);
        }
        lines.push('');
    }
    return `${lines.join('\n').trimEnd()}\n`;
};
