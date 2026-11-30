import { existsSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs, USAGE, UsageError, type Args } from './args.ts';
import { loadCases, selectCases } from './cases.ts';
import {
    AGENT_MODEL_ID,
    CASES_IN_FLIGHT,
    CLAUDE_KEY,
    ENDPOINT,
    GEMINI_KEY,
    JUDGE_EFFORT,
    JUDGE_MODEL_ID,
    runsNeeded,
    TOOL_CALL_LIMIT,
    TOOL_CALL_WINDOW_MS,
} from './config.ts';
import type { ClaudeClient } from './judge.ts';
import type { Keyed } from './keys.ts';
import type { ToolServer } from './mcp.ts';
import { RateLimiter, realClock, type Clock } from './pacer.ts';
import { loadRecorded, rejudgeEvaluation, RejudgeError } from './rejudge.ts';
import { runEvaluation, type Models } from './run.ts';
import type { Case, CaseResult } from './types.ts';

export interface MainDeps {
    evaluationDir: string;
    out: (line: string) => void;
    err: (line: string) => void;
    // UTC date, YYYY-MM-DD.
    today: () => string;
    // Reads both API keys; called only for a real run.
    createModels: () => Promise<Models>;
    // Reads only the Claude API key; called only for a real --rejudge.
    createJudge: () => Promise<Keyed<ClaudeClient>>;
    connect: (limiter: RateLimiter) => Promise<ToolServer>;
    clock?: Clock;
}

export const planText = (cases: Case[], total: number, args: Args, outDir: string): string[] => [
    'Evaluation plan',
    `  Cases: ${cases.length} of ${total}`,
    ...cases.map(
        (c) => `    ${c.id}  ${c.tier.padEnd(24)} ${c.turns.length} turn${c.turns.length > 1 ? 's' : ' '}  ${c.region}`,
    ),
    `  Runs per case: ${args.runs} (a case passes with at least ${runsNeeded(args.runs)})`,
    `  Conversations: ${cases.length * args.runs}, each judged once`,
    `  Agent: ${AGENT_MODEL_ID} on the Gemini API; no system instruction, no skill, default settings`,
    `  Judge: ${JUDGE_MODEL_ID} on the Claude API, effort ${JUDGE_EFFORT}`,
    `  Keys: Secrets Manager ${GEMINI_KEY.secretId.replace(/^.*:secret:/, '')} and ${CLAUDE_KEY.secretId} (read only for a real run)`,
    `  Server: ${ENDPOINT}`,
    `  Pacing: at most ${TOOL_CALL_LIMIT} tool calls per ${TOOL_CALL_WINDOW_MS / 60_000} minutes; at most ${CASES_IN_FLIGHT} cases in flight`,
    `  Results: ${outDir}/`,
];

export const rejudgePlanText = (
    cases: Case[],
    recorded: Map<string, CaseResult>,
    source: string,
    outDir: string,
): string[] => {
    const conversations = cases.reduce((n, c) => n + (recorded.get(c.id)?.runs.length ?? 0), 0);
    return [
        'Re-judge plan',
        `  Source: ${source}/ (${recorded.size} case${recorded.size > 1 ? 's' : ''})`,
        `  Cases: ${cases.length} of ${recorded.size}`,
        ...cases.map((c) => {
            const n = recorded.get(c.id)?.runs.length ?? 0;
            return `    ${c.id}  ${c.tier.padEnd(24)} ${n} run${n === 1 ? '' : 's'}`;
        }),
        `  Conversations: ${conversations}, judged again; no agent or server call`,
        `  Judge: ${JUDGE_MODEL_ID} on the Claude API, effort ${JUDGE_EFFORT}`,
        `  Key: Secrets Manager ${CLAUDE_KEY.secretId} (read only for a real run)`,
        `  Results: ${outDir}/`,
    ];
};

const rejudge = async (args: Args, cases: Case[], deps: MainDeps, date: string): Promise<number> => {
    const source = join('results', args.rejudge as string);
    let recorded: Map<string, CaseResult>;
    try {
        recorded = loadRecorded(join(deps.evaluationDir, source));
    } catch (error) {
        if (!(error instanceof RejudgeError)) throw error;
        deps.err(error.message);
        return 1;
    }
    const known = new Set(cases.map((c) => c.id));
    const strays = [...recorded.keys()].filter((id) => !known.has(id));
    if (strays.length > 0) {
        deps.err(`${source} has results for cases not in the set: ${strays.join(', ')}`);
        return 1;
    }
    const absent = args.caseIds.filter((id) => !recorded.has(id));
    if (absent.length > 0) {
        deps.err(`not in ${source}: ${absent.join(', ')}`);
        return 2;
    }
    const wanted = new Set(args.caseIds);
    const selected = cases.filter((c) => recorded.has(c.id) && (wanted.size === 0 || wanted.has(c.id)));
    const outDir = join(deps.evaluationDir, 'results', `${date}-${args.label}`);
    for (const line of rejudgePlanText(selected, recorded, source, relative(deps.evaluationDir, outDir))) {
        deps.out(line);
    }
    if (args.dryRun) {
        deps.out('Dry run: no secret was read and nothing was sent to the judge.');
        return 0;
    }
    if (existsSync(outDir)) {
        deps.err(`${outDir} already exists; choose another --label.`);
        return 1;
    }
    const judge = await deps.createJudge();
    mkdirSync(outDir, { recursive: true });
    const runs = recorded.get(selected[0].id)?.runs.length ?? 0;
    const results = await rejudgeEvaluation(
        selected,
        recorded,
        source,
        outDir,
        { label: args.label, date, runs, fullSet: selected.length === cases.length, rejudgeOf: source },
        { judge, log: deps.out },
    );
    deps.out(`${results.filter((r) => r.pass).length} of ${results.length} cases pass. See ${outDir}/summary.md`);
    return 0;
};

// Returns the exit code: 0 done, 1 the cases or the results directory are wrong, 2 bad arguments.
export const main = async (argv: string[], deps: MainDeps): Promise<number> => {
    let args: Args;
    try {
        args = parseArgs(argv);
    } catch (error) {
        if (!(error instanceof UsageError)) throw error;
        deps.err(`${error.message}\n\n${USAGE}`);
        return 2;
    }
    if (args.help) {
        deps.out(USAGE);
        return 0;
    }

    const { cases, errors } = loadCases(deps.evaluationDir);
    if (errors.length > 0) {
        deps.err(`${errors.length} problem${errors.length > 1 ? 's' : ''} in the evaluation set:`);
        for (const e of errors) deps.err(`  ${e}`);
        return 1;
    }
    let selected: Case[];
    try {
        selected = selectCases(cases, args.caseIds);
    } catch (error) {
        deps.err((error as Error).message);
        return 2;
    }
    deps.out(`All ${cases.length} cases are valid.`);
    const pending = cases.filter((c) => c.reference_answer.review !== 'done').map((c) => c.id);
    if (pending.length > 0) deps.err(`Warning: reference answers not reviewed: ${pending.join(', ')}`);

    const date = deps.today();
    if (args.rejudge !== undefined) return rejudge(args, cases, deps, date);
    const outDir = join(deps.evaluationDir, 'results', `${date}-${args.label}`);
    for (const line of planText(selected, cases.length, args, relative(deps.evaluationDir, outDir))) deps.out(line);
    if (args.dryRun) {
        deps.out('Dry run: no secret was read and nothing was sent to either model or the server.');
        return 0;
    }
    if (existsSync(outDir)) {
        deps.err(`${outDir} already exists; choose another --label.`);
        return 1;
    }

    const models = await deps.createModels();
    const limiter = new RateLimiter(TOOL_CALL_LIMIT, TOOL_CALL_WINDOW_MS, deps.clock ?? realClock);
    const server = await deps.connect(limiter);
    deps.out(`Connected: ${server.tools.length} tools (${server.tools.map((t) => t.name).join(', ')})`);
    mkdirSync(outDir, { recursive: true });
    try {
        const results = await runEvaluation(
            selected,
            args.runs,
            outDir,
            { label: args.label, date, runs: args.runs, fullSet: selected.length === cases.length },
            { models, server, log: deps.out, now: deps.clock?.now },
        );
        deps.out(`${results.filter((r) => r.pass).length} of ${results.length} cases pass. See ${outDir}/summary.md`);
    } finally {
        await server.close();
    }
    return 0;
};
