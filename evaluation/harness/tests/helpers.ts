import type { ConverseCommandOutput } from '@aws-sdk/client-bedrock-runtime';
import type { ServerTool, ToolOutcome, ToolServer } from '../src/mcp.ts';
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
        inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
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

export const textReply = (text: string, stopReason = 'end_turn'): ConverseCommandOutput =>
    ({
        output: {
            message: { role: 'assistant', content: [{ reasoningContent: { reasoningText: { text: '' } } }, { text }] },
        },
        stopReason,
        usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
        metrics: { latencyMs: 1 },
        $metadata: {},
    }) as ConverseCommandOutput;

export const toolReply = (uses: { id: string; name: string; input: unknown }[]): ConverseCommandOutput =>
    ({
        output: {
            message: {
                role: 'assistant',
                content: uses.map((u) => ({ toolUse: { toolUseId: u.id, name: u.name, input: u.input } })),
            },
        },
        stopReason: 'tool_use',
        usage: { inputTokens: 50, outputTokens: 5, totalTokens: 55 },
        metrics: { latencyMs: 1 },
        $metadata: {},
    }) as ConverseCommandOutput;

export const passingVerdict = {
    right_sources: { pass: true, reason: 'Used the expected search.' },
    grounded: { pass: true, reason: 'All claims cited.' },
    complete: { pass: true, reason: 'Answered.' },
    scoped: { pass: true, reason: 'Limits stated.' },
    summary: 'Good answer.',
};

export const verdictReply = (input: unknown, id = 'v1'): ConverseCommandOutput =>
    toolReply([{ id, name: 'record_verdict', input }]);

export const turnRecord = (overrides: Partial<TurnRecord> = {}): TurnRecord => ({
    turn: 1,
    user: 'Find documents on digital learning in Uganda.',
    answer: 'Three documents.',
    stopReason: 'end_turn',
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
