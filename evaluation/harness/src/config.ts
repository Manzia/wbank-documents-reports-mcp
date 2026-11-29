// Design §10.3. The agent under test and the judge are pinned Bedrock inference profiles; the agent connects to
// the public endpoint and gets nothing but the server's tools and the case's turns.
export const ENDPOINT = 'https://worldbank-mcp.manzia.com/mcp';
export const REGION = 'us-east-1';
export const AGENT_MODEL_ID = 'us.anthropic.claude-sonnet-5-5';
export const JUDGE_MODEL_ID = 'us.anthropic.claude-opus-5-5';

export const AGENT_MAX_TOKENS = 32_000;
// Model calls per user turn; a turn that needs more is recorded as an error.
export const AGENT_MAX_STEPS = 40;
export const JUDGE_MAX_TOKENS = 16_000;
export const BEDROCK_TIMEOUT_MS = 15 * 60_000;

// Plan G16: the per-IP WAF rule allows 300 requests per 5 minutes, so tool calls stay at or under 200.
export const TOOL_CALL_LIMIT = 200;
export const TOOL_CALL_WINDOW_MS = 5 * 60_000;
export const CASES_IN_FLIGHT = 2;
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
