import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runConversation, type GeminiClient } from './agent.ts';
import { AGENT_MODEL_ID, CASES_IN_FLIGHT, ENDPOINT, JUDGE_MODEL_ID, runsNeeded } from './config.ts';
import { judgeRun, type ClaudeClient } from './judge.ts';
import type { Keyed } from './keys.ts';
import type { ToolServer } from './mcp.ts';
import { mapLimited } from './pacer.ts';
import { summarise, type RunInfo } from './report.ts';
import type { Case, CaseResult, RunRecord, TurnRecord } from './types.ts';

export interface Models {
    agent: Keyed<GeminiClient>;
    judge: Keyed<ClaudeClient>;
}

export interface RunDeps {
    models: Models;
    server: ToolServer;
    log: (line: string) => void;
    now?: () => number;
}

const message = (error: unknown): string =>
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);

// One run: the conversation, then the judge. Any failure is recorded on the run, which then fails; it never stops
// the other runs or cases.
export const runOnce = async (c: Case, run: number, deps: RunDeps): Promise<RunRecord> => {
    const now = deps.now ?? Date.now;
    const started = now();
    const turns: TurnRecord[] = [];
    const record: RunRecord = { run, startedAt: new Date(started).toISOString(), durationMs: 0, turns, pass: false };
    try {
        await runConversation(c, { gemini: deps.models.agent, server: deps.server, now }, turns);
        record.verdict = await judgeRun(c, turns, deps.models.judge);
        record.pass = record.verdict.pass;
    } catch (error) {
        record.error = message(error);
    }
    record.durationMs = now() - started;
    return record;
};

// Runs of one case go one after another, so at most CASES_IN_FLIGHT conversations are open at once.
export const runCase = async (c: Case, runs: number, deps: RunDeps): Promise<CaseResult> => {
    const records: RunRecord[] = [];
    for (let run = 1; run <= runs; run++) {
        const record = await runOnce(c, run, deps);
        deps.log(
            `${c.id} run ${run}/${runs}: ${record.error ? `error (${record.error})` : record.pass ? 'pass' : 'fail'}`,
        );
        records.push(record);
    }
    const passes = records.filter((r) => r.pass).length;
    const needed = runsNeeded(runs);
    return {
        id: c.id,
        query_id: c.query_id,
        tier: c.tier,
        region: c.region,
        endpoint: ENDPOINT,
        agentModel: AGENT_MODEL_ID,
        judgeModel: JUDGE_MODEL_ID,
        runsNeeded: needed,
        runs: records,
        passes,
        pass: passes >= needed,
    };
};

// Each case's file is written when the case finishes, so a stopped run keeps what it has done.
export const runEvaluation = async (
    cases: Case[],
    runs: number,
    outDir: string,
    info: RunInfo,
    deps: RunDeps,
): Promise<CaseResult[]> => {
    const results = await mapLimited(cases, CASES_IN_FLIGHT, async (c) => {
        const result = await runCase(c, runs, deps);
        writeFileSync(join(outDir, `${c.id}.json`), `${JSON.stringify(result, null, 2)}\n`);
        deps.log(`${c.id}: ${result.pass ? 'PASS' : 'FAIL'} (${result.passes} of ${runs} runs)`);
        return result;
    });
    writeFileSync(join(outDir, 'summary.md'), summarise(results, info));
    return results;
};
