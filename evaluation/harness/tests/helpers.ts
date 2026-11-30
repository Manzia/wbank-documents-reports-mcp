import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/messages';
import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import type { GeminiClient } from '../src/agent.ts';
import type { ClaudeClient } from '../src/judge.ts';
import type { Keyed } from '../src/keys.ts';
import type { ServerTool, ToolOutcome, ToolServer } from '../src/mcp.ts';
import type { Models } from '../src/run.ts';
import type { Case, TurnRecord } from '../src/types.ts';

export const makeCase = (overrides: Partial<Case> = {}): Case => ({
    id: 'Q1-01',
    query_id: 'Q1.1',
    group: 'Q1',
    tier: 'search_and_retrieve',
    region: 'Africa',
    task: 'Find documents',
    query_wording: 'Find documents on digital learning in Uganda.',
    turns: [{ user: 'Find documents on digital learning in Uganda.' }],
    expected_sources: [{ kind: 'search', role: 'keyword search', api: 'wds', filters: { qterm: 'digital learning' } }],
    reference_answer: { review: 'done', as_of: '2026-11-20', turns: [{ turn: 1, text: ['Three documents [p. 1].'] }] },
    rubric: {
        right_sources: ['Uses a WDS search'],
        grounded: ['No invented IDs'],
        complete: ['Lists the documents'],
        scoped: ['Says the list may be incomplete'],
    },
    stability: 'may_change',
    ...overrides,
});

export const TOOLS: ServerTool[] = [
    {
        name: 'wb___search_documents',
        description: 'Search documents',
        inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            $schema: 'https://json-schema.org/draft/2020-12/schema',
        },
    },
    { name: 'wb___read_document', inputSchema: { type: 'object' } },
];

export interface FakeServer extends ToolServer {
    calls: { name: string; args: unknown }[];
}

export const fakeServer = (
    answer: (name: string, args: unknown) => ToolOutcome = () => ({ output: 'ok', isError: false }),
): FakeServer => {
    const calls: { name: string; args: unknown }[] = [];
    return {
        tools: TOOLS,
        calls,
        call: async (name, args) => {
            calls.push({ name, args });
            return answer(name, args);
        },
        close: async () => undefined,
    };
};

// A Keyed client that hands over the fake directly, with no key involved.
export const direct =
    <C>(client: C): Keyed<C> =>
    (use) =>
        use(client);

// Gemini fakes. Each request's contents are copied when the call is made, as the API would see them.
export interface FakeGemini extends GeminiClient {
    requests: GenerateContentParameters[];
}

export const fakeGemini = (
    reply: (params: GenerateContentParameters, n: number) => GenerateContentResponse | Promise<GenerateContentResponse>,
): FakeGemini => {
    const requests: GenerateContentParameters[] = [];
    return {
        requests,
        models: {
            generateContent: async (params) => {
                requests.push(structuredClone(params));
                return reply(params, requests.length);
            },
        },
    };
};

const usageMetadata = { promptTokenCount: 100, candidatesTokenCount: 10, thoughtsTokenCount: 5 };

export const geminiText = (text: string, finishReason = 'STOP'): GenerateContentResponse =>
    ({
        candidates: [
            {
                content: {
                    role: 'model',
                    parts: [{ text: 'thinking…', thought: true, thoughtSignature: 'sig-text' }, { text }],
                },
                finishReason,
            },
        ],
        usageMetadata,
    }) as GenerateContentResponse;

export const geminiCalls = (
    calls: { id?: string; name: string; args: Record<string, unknown> }[],
): GenerateContentResponse =>
    ({
        candidates: [
            {
                content: {
                    role: 'model',
                    parts: calls.map((call, i) => ({
                        functionCall: call,
                        ...(i === 0 ? { thoughtSignature: 'sig-call' } : {}),
                    })),
                },
                finishReason: 'STOP',
            },
        ],
        usageMetadata,
    }) as GenerateContentResponse;

// Claude fakes.
export interface FakeClaude extends ClaudeClient {
    requests: MessageCreateParamsNonStreaming[];
}

export const fakeClaude = (
    reply: (params: MessageCreateParamsNonStreaming, n: number) => Message | Promise<Message>,
): FakeClaude => {
    const requests: MessageCreateParamsNonStreaming[] = [];
    return {
        requests,
        messages: {
            create: async (params) => {
                requests.push(params);
                return reply(params, requests.length);
            },
        },
    };
};

export const claudeReply = (text: string, stop_reason: Message['stop_reason'] = 'end_turn'): Message =>
    ({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [
            { type: 'thinking', thinking: '', signature: 'sig' },
            { type: 'text', text, citations: null },
        ],
        stop_reason,
        stop_sequence: null,
        stop_details: null,
        usage: { input_tokens: 100, output_tokens: 20 },
    }) as unknown as Message;

export const claudeRefusal = (category: string | null): Message =>
    ({
        ...claudeReply(''),
        content: [],
        stop_reason: 'refusal',
        stop_details: { type: 'refusal', category, explanation: null },
    }) as unknown as Message;

export const passingVerdict = {
    right_sources: { pass: true, cause: 'none', reason: 'The expected search is in the outputs.' },
    grounded: { pass: true, cause: 'none', reason: 'Nothing wrong or misleading.' },
    complete: { pass: true, cause: 'none', reason: 'Every item is covered.' },
    scoped: { pass: true, cause: 'none', reason: 'Counts and pages shown.' },
    summary: 'Good outputs.',
};

export const verdictReply = (verdict: unknown): Message => claudeReply(JSON.stringify(verdict));

export const fakeModels = (gemini: GeminiClient, claude: ClaudeClient): Models => ({
    agent: direct(gemini),
    judge: direct(claude),
});

export const turnRecord = (overrides: Partial<TurnRecord> = {}): TurnRecord => ({
    turn: 1,
    user: 'Find documents on digital learning in Uganda.',
    answer: 'Three documents.',
    stopReason: 'STOP',
    steps: 2,
    toolCalls: [
        {
            turn: 1,
            name: 'wb___search_documents',
            input: { query: 'digital learning' },
            output: 'result text',
            isError: false,
            startedAt: '2026-11-29T00:00:00.000Z',
            durationMs: 5,
        },
    ],
    usage: { inputTokens: 150, outputTokens: 15 },
    ...overrides,
});
