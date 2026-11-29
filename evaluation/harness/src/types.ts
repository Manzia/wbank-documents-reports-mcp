// The parts of evaluation/case.schema.json the harness reads.
export interface Source {
    kind: 'project' | 'document' | 'search';
    role: string;
    required?: boolean;
    turn?: number;
    [field: string]: unknown;
}

export interface Case {
    id: string;
    query_id: string;
    group: string;
    tier: string;
    region: string;
    task: string;
    query_wording: string;
    turns: { user: string }[];
    expected_sources: Source[];
    reference_answer: { review: 'pending' | 'done'; as_of: string; turns: { turn: number; text: string[] }[] };
    rubric: Record<RubricPart, string[]>;
    stability: 'stable' | 'may_change';
    notes?: string;
}

export const RUBRIC_PARTS = ['right_sources', 'grounded', 'complete', 'scoped'] as const;
export type RubricPart = (typeof RUBRIC_PARTS)[number];

export interface ToolCallRecord {
    turn: number;
    name: string;
    input: unknown;
    output: string;
    isError: boolean;
    startedAt: string;
    durationMs: number;
}

export interface TurnRecord {
    turn: number;
    user: string;
    answer: string;
    stopReason: string;
    steps: number;
    toolCalls: ToolCallRecord[];
    usage: { inputTokens: number; outputTokens: number };
}

export interface PartVerdict {
    pass: boolean;
    reason: string;
}

export interface Verdict {
    parts: Record<RubricPart, PartVerdict>;
    summary: string;
    pass: boolean;
}

export interface RunRecord {
    run: number;
    startedAt: string;
    durationMs: number;
    turns: TurnRecord[];
    // Set when the conversation or the judging did not finish; the run then fails.
    error?: string;
    verdict?: Verdict;
    pass: boolean;
}

export interface CaseResult {
    id: string;
    query_id: string;
    tier: string;
    region: string;
    endpoint: string;
    agentModel: string;
    judgeModel: string;
    runsNeeded: number;
    runs: RunRecord[];
    passes: number;
    pass: boolean;
}
