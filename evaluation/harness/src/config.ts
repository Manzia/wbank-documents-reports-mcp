// Design §10.3 (OPS-004). The agent under test is Gemini 3.8 Flash on the Gemini API and the judge Claude
// Haiku 5.5 on the Claude API, both pinned. The agent connects to the public endpoint and gets nothing but the
// server's tools and the case's turns.
export const ENDPOINT = 'https://worldbank-mcp.manzia.com/mcp';
export const REGION = 'us-east-1';
export const AGENT_MODEL_ID = 'gemini-3.8-flash';
export const JUDGE_MODEL_ID = 'claude-haiku-5-5';

// API keys, read at run time with the default AWS credential chain; a dry run reads neither.
export const GEMINI_KEY = {
    secretId: 'arn:aws:secretsmanager:us-east-1:365677123675:secret:wbank-documents-reports-mcp/gemini/access-WdKi1A',
    field: 'gemini-api-key',
};
// The server's key (OPS-001, mcp-server/server/src/haiku/client.ts).
export const CLAUDE_KEY = { secretId: 'wbank-documents-reports-mcp/claude/access', field: 'claude-api-key' };

// Model calls per user turn; a turn that needs more is recorded as an error.
export const AGENT_MAX_STEPS = 40;
// Haiku 5.5 defaults to `medium`. No temperature: Haiku 5.5 rejects any sampling parameter (OPS-001).
export const JUDGE_EFFORT = 'high';
export const JUDGE_MAX_TOKENS = 16_000;
export const MODEL_TIMEOUT_MS = 10 * 60_000;
export const MODEL_ATTEMPTS = 6;

// Plan G16: the per-IP WAF rule allows 300 requests per 5 minutes, so tool calls stay at or under 200.
export const TOOL_CALL_LIMIT = 200;
export const TOOL_CALL_WINDOW_MS = 5 * 60_000;
export const CASES_IN_FLIGHT = 2;
// --rejudge calls only the judge, so more cases can be judged at once.
export const REJUDGE_CASES_IN_FLIGHT = 4;
// A tool call is abandoned after this long without a progress notification, and after MAX_TOTAL in any case.
export const TOOL_CALL_TIMEOUT_MS = 120_000;
export const TOOL_CALL_MAX_TOTAL_MS = 10 * 60_000;

export const DEFAULT_RUNS = 3;
export const MAX_RUNS = 10;
export const DEFAULT_LABEL = 'run';
// Launch gate (design §10.3): at least 37 of the 41 cases pass.
export const GATE = { pass: 37, of: 41 };

// Tool output shown to the judge, in characters. Over the budget, the longest outputs are cut to a common length.
export const JUDGE_TOOL_OUTPUT_BUDGET = 800_000;

// A case passes when at least two thirds of its runs pass: 2 of 3 by default.
export const runsNeeded = (runs: number): number => Math.ceil((2 * runs) / 3);
