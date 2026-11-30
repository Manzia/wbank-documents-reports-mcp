import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JUDGE_MODEL_ID, REJUDGE_CASES_IN_FLIGHT, runsNeeded } from './config.ts';
import { judgeRun, type ClaudeClient } from './judge.ts';
import type { Keyed } from './keys.ts';
import { mapLimited } from './pacer.ts';
import { summarise, type RunInfo } from './report.ts';
import type { Case, CaseResult, RunRecord } from './types.ts';

// Design §10.3 (OPS-006): score recorded conversations again with the current judge, calling neither the agent nor
// the server. A run whose conversation failed keeps its error; one whose judging failed is judged again.

export class RejudgeError extends Error {
    override readonly name = 'RejudgeError';
}

const message = (error: unknown): string =>
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);

const conversationFailed = (run: RunRecord): boolean => run.error !== undefined && !run.error.startsWith('JudgeError');

// The recorded case results of a results directory, by case ID.
export const loadRecorded = (dir: string): Map<string, CaseResult> => {
    if (!existsSync(dir)) throw new RejudgeError(`${dir} does not exist`);
    const recorded = new Map<string, CaseResult>();
    for (const file of readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()) {
        let data: CaseResult;
        try {
            data = JSON.parse(readFileSync(join(dir, file), 'utf8')) as CaseResult;
        } catch {
            throw new RejudgeError(`${file} is not JSON`);
        }
        if (typeof data?.id !== 'string' || !Array.isArray(data.runs)) {
            throw new RejudgeError(`${file} is not a case result`);
        }
        recorded.set(data.id, data);
    }
    if (recorded.size === 0) throw new RejudgeError(`${dir} holds no case results`);
    return recorded;
};

export const rejudgeRun = async (c: Case, run: RunRecord, judge: Keyed<ClaudeClient>): Promise<RunRecord> => {
    const rest: RunRecord = { ...run };
    delete rest.verdict;
    delete rest.error;
    if (conversationFailed(run)) return { ...rest, error: run.error, pass: false };
    try {
        const verdict = await judgeRun(c, run.turns, judge);
        return { ...rest, verdict, pass: verdict.pass };
    } catch (error) {
        return { ...rest, error: message(error), pass: false };
    }
};

export const rejudgeCase = async (
    c: Case,
    recorded: CaseResult,
    source: string,
    judge: Keyed<ClaudeClient>,
    log: (line: string) => void,
): Promise<CaseResult> => {
    const runs: RunRecord[] = [];
    for (const run of recorded.runs) {
        const record = await rejudgeRun(c, run, judge);
        log(
            `${c.id} run ${run.run}/${recorded.runs.length}: ${record.error ? `error (${record.error})` : record.pass ? 'pass' : 'fail'}`,
        );
        runs.push(record);
    }
    const passes = runs.filter((r) => r.pass).length;
    const needed = runsNeeded(runs.length);
    return {
        ...recorded,
        judgeModel: JUDGE_MODEL_ID,
        runsNeeded: needed,
        runs,
        passes,
        pass: passes >= needed,
        rejudgeOf: source,
    };
};

export const rejudgeEvaluation = async (
    cases: Case[],
    recorded: Map<string, CaseResult>,
    source: string,
    outDir: string,
    info: RunInfo,
    deps: { judge: Keyed<ClaudeClient>; log: (line: string) => void },
): Promise<CaseResult[]> => {
    const results = await mapLimited(cases, REJUDGE_CASES_IN_FLIGHT, async (c) => {
        const result = await rejudgeCase(c, recorded.get(c.id) as CaseResult, source, deps.judge, deps.log);
        writeFileSync(join(outDir, `${c.id}.json`), `${JSON.stringify(result, null, 2)}\n`);
        deps.log(`${c.id}: ${result.pass ? 'PASS' : 'FAIL'} (${result.passes} of ${result.runs.length} runs)`);
        return result;
    });
    writeFileSync(join(outDir, 'summary.md'), summarise(results, info));
    return results;
};
