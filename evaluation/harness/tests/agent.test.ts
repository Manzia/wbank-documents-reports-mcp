import { beforeEach, describe, expect, it } from '@jest/globals';
import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandInput } from '@aws-sdk/client-bedrock-runtime';
import { mockClient } from 'aws-sdk-client-mock';
import { runConversation, toBedrockTools } from '../src/agent.ts';
import { AGENT_MAX_STEPS, AGENT_MODEL_ID } from '../src/config.ts';
import type { TurnRecord } from '../src/types.ts';
import { fakeServer, makeCase, TOOLS, textReply, toolReply } from './helpers.ts';

const bedrockMock = mockClient(BedrockRuntimeClient);
const bedrock = new BedrockRuntimeClient({ region: 'us-east-1' });
const inputs = (): ConverseCommandInput[] => bedrockMock.commandCalls(ConverseCommand).map((c) => c.args[0].input);

beforeEach(() => {
    bedrockMock.reset();
});

describe('toBedrockTools', () => {
    it("passes the server's tools on as they are, with the name as a fallback description", () => {
        expect(toBedrockTools(TOOLS)).toEqual([
            {
                toolSpec: {
                    name: 'wb___search_documents',
                    description: 'Search documents',
                    inputSchema: { json: TOOLS[0].inputSchema },
                },
            },
            {
                toolSpec: {
                    name: 'wb___read_document',
                    description: 'wb___read_document',
                    inputSchema: { json: { type: 'object' } },
                },
            },
        ]);
    });
});

describe('runConversation', () => {
    it('runs the tool loop with no system prompt and only the server tools', async () => {
        const calls = toolReply([
            { id: 't1', name: 'wb___search_documents', input: { query: 'a' } },
            { id: 't2', name: 'wb___search_documents', input: { query: 'b' } },
        ]);
        bedrockMock.on(ConverseCommand).resolvesOnce(calls).resolvesOnce(textReply('Here are the documents.'));
        const server = fakeServer((name, args) => ({
            output: (args as { query: string }).query === 'b' ? '' : `out ${name}`,
            isError: (args as { query: string }).query === 'b',
        }));
        let t = 0;
        const turns: TurnRecord[] = [];
        await runConversation(makeCase(), { bedrock, server, now: () => (t += 10) }, turns);

        expect(turns).toHaveLength(1);
        expect(turns[0]).toMatchObject({
            turn: 1,
            answer: 'Here are the documents.',
            stopReason: 'end_turn',
            steps: 2,
            usage: { inputTokens: 150, outputTokens: 15 },
        });
        expect(turns[0].toolCalls.map((c) => [c.input, c.output, c.isError])).toEqual([
            [{ query: 'a' }, 'out wb___search_documents', false],
            [{ query: 'b' }, '', true],
        ]);
        expect(turns[0].toolCalls[0].durationMs).toBeGreaterThan(0);
        expect(server.calls).toHaveLength(2);

        const [first, second] = inputs();
        expect(first.modelId).toBe(AGENT_MODEL_ID);
        expect(first.system).toBeUndefined();
        expect(first.toolConfig?.tools).toEqual(toBedrockTools(TOOLS));
        expect(first.toolConfig?.toolChoice).toBeUndefined();
        // The assistant message (thinking blocks included) is replayed unchanged, then all results in one message.
        const history = second.messages ?? [];
        expect(history).toHaveLength(3);
        expect(history[1]).toEqual(calls.output?.message);
        expect(history[2].content).toEqual([
            { toolResult: { toolUseId: 't1', content: [{ text: 'out wb___search_documents' }], status: 'success' } },
            { toolResult: { toolUseId: 't2', content: [{ text: '(empty result)' }], status: 'error' } },
        ]);
    });

    it('runs the second turn on top of the first', async () => {
        bedrockMock.on(ConverseCommand).resolvesOnce(textReply('First.')).resolvesOnce(textReply('Second.'));
        const c = makeCase({ turns: [{ user: 'one' }, { user: 'refine those results' }] });
        const turns: TurnRecord[] = [];
        await runConversation(c, { bedrock, server: fakeServer() }, turns);

        expect(turns.map((t) => [t.turn, t.user, t.answer])).toEqual([
            [1, 'one', 'First.'],
            [2, 'refine those results', 'Second.'],
        ]);
        const history = inputs()[1].messages ?? [];
        expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
        expect(history[1].content?.[1]).toEqual({ text: 'First.' });
    });

    it('records the turn and fails the run when the model stops for another reason', async () => {
        bedrockMock.on(ConverseCommand).resolves(textReply('Cut o', 'max_tokens'));
        const turns: TurnRecord[] = [];
        await expect(runConversation(makeCase(), { bedrock, server: fakeServer() }, turns)).rejects.toThrow(
            'turn 1: stopped with max_tokens',
        );
        expect(turns[0].answer).toBe('Cut o');
    });

    it('fails on a missing message, a tool_use without a call, and a turn that never ends', async () => {
        bedrockMock.on(ConverseCommand).resolves({ stopReason: 'end_turn', $metadata: {} });
        await expect(runConversation(makeCase(), { bedrock, server: fakeServer() }, [])).rejects.toThrow(
            'turn 1: the model returned no message',
        );

        bedrockMock.reset();
        bedrockMock.on(ConverseCommand).resolves({ ...toolReply([]), stopReason: 'tool_use' });
        await expect(runConversation(makeCase(), { bedrock, server: fakeServer() }, [])).rejects.toThrow(
            'turn 1: tool_use without a tool call',
        );

        bedrockMock.reset();
        bedrockMock.on(ConverseCommand).resolves(toolReply([{ id: 't', name: 'wb___search_documents', input: {} }]));
        const server = fakeServer();
        await expect(runConversation(makeCase(), { bedrock, server }, [])).rejects.toThrow(
            `turn 1: no answer after ${AGENT_MAX_STEPS} model calls`,
        );
        expect(server.calls).toHaveLength(AGENT_MAX_STEPS);
    });

    it('passes Bedrock errors on to the caller, keeping the tool calls made before them', async () => {
        bedrockMock
            .on(ConverseCommand)
            .resolvesOnce(toolReply([{ id: 't', name: 'wb___search_documents', input: { query: 'a' } }]))
            .rejects(new Error('ThrottlingException'));
        const turns: TurnRecord[] = [];
        await expect(runConversation(makeCase(), { bedrock, server: fakeServer() }, turns)).rejects.toThrow(
            'ThrottlingException',
        );
        expect(turns).toHaveLength(1);
        expect(turns[0]).toMatchObject({ steps: 2, stopReason: 'tool_use', answer: '' });
        expect(turns[0].toolCalls.map((c) => c.input)).toEqual([{ query: 'a' }]);
    });
});
