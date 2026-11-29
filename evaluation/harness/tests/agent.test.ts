import { describe, expect, it } from '@jest/globals';
import { runConversation, toGeminiTools } from '../src/agent.ts';
import { AGENT_MAX_STEPS, AGENT_MODEL_ID } from '../src/config.ts';
import type { TurnRecord } from '../src/types.ts';
import { direct, fakeGemini, fakeServer, geminiCalls, geminiText, makeCase, TOOLS } from './helpers.ts';

describe('toGeminiTools', () => {
    it("declares the server's tools with their JSON schemas as they are", () => {
        expect(toGeminiTools(TOOLS)).toEqual([
            {
                functionDeclarations: [
                    {
                        name: 'wb___search_documents',
                        description: 'Search documents',
                        parametersJsonSchema: TOOLS[0].inputSchema,
                    },
                    { name: 'wb___read_document', parametersJsonSchema: { type: 'object' } },
                ],
            },
        ]);
    });
});

describe('runConversation', () => {
    it('runs the tool loop itself, with no system instruction and only the server tools', async () => {
        const calls = geminiCalls([
            { id: 'c1', name: 'wb___search_documents', args: { query: 'a' } },
            { id: 'c2', name: 'wb___search_documents', args: { query: 'b' } },
        ]);
        const gemini = fakeGemini((_, n) => (n === 1 ? calls : geminiText('Here are the documents.')));
        const server = fakeServer((name, args) => ({
            output: (args as { query: string }).query === 'b' ? 'not found' : `out ${name}`,
            isError: (args as { query: string }).query === 'b',
        }));
        let t = 0;
        const turns: TurnRecord[] = [];
        await runConversation(makeCase(), { gemini: direct(gemini), server, now: () => (t += 10) }, turns);

        expect(turns).toHaveLength(1);
        expect(turns[0]).toMatchObject({
            turn: 1,
            answer: 'Here are the documents.',
            stopReason: 'STOP',
            steps: 2,
            usage: { inputTokens: 200, outputTokens: 30 },
        });
        expect(turns[0].toolCalls.map((c) => [c.input, c.output, c.isError])).toEqual([
            [{ query: 'a' }, 'out wb___search_documents', false],
            [{ query: 'b' }, 'not found', true],
        ]);
        expect(turns[0].toolCalls[0].durationMs).toBeGreaterThan(0);
        expect(server.calls).toHaveLength(2);

        const [first, second] = gemini.requests;
        expect(first.model).toBe(AGENT_MODEL_ID);
        // Only the tools, and automatic function calling off: no system instruction, thinking or sampling settings.
        expect(first.config).toEqual({ tools: toGeminiTools(TOOLS), automaticFunctionCalling: { disable: true } });
        expect(first.contents).toEqual([{ role: 'user', parts: [{ text: makeCase().turns[0].user }] }]);
        // The model's content, thought signature included, goes back unchanged, then all responses in one turn.
        const history = second.contents as unknown[];
        expect(history).toHaveLength(3);
        expect(history[1]).toEqual(calls.candidates?.[0].content);
        expect(history[2]).toEqual({
            role: 'user',
            parts: [
                {
                    functionResponse: {
                        id: 'c1',
                        name: 'wb___search_documents',
                        response: { output: 'out wb___search_documents' },
                    },
                },
                { functionResponse: { id: 'c2', name: 'wb___search_documents', response: { error: 'not found' } } },
            ],
        });
    });

    it('runs the second turn on top of the first, and answers calls without an ID', async () => {
        const gemini = fakeGemini((_, n) =>
            n === 2
                ? geminiCalls([{ name: 'wb___read_document', args: {} }])
                : geminiText(n === 1 ? 'First.' : 'Second.'),
        );
        const c = makeCase({ turns: [{ user: 'one' }, { user: 'refine those results' }] });
        const turns: TurnRecord[] = [];
        await runConversation(c, { gemini: direct(gemini), server: fakeServer() }, turns);

        expect(turns.map((t) => [t.turn, t.user, t.answer, t.toolCalls.length])).toEqual([
            [1, 'one', 'First.', 0],
            [2, 'refine those results', 'Second.', 1],
        ]);
        const history = gemini.requests[2].contents as { role: string; parts: Record<string, unknown>[] }[];
        expect(history.map((m) => m.role)).toEqual(['user', 'model', 'user', 'model', 'user']);
        expect(history[1].parts).toEqual([
            { text: 'thinking…', thought: true, thoughtSignature: 'sig-text' },
            { text: 'First.' },
        ]);
        expect(history[4].parts).toEqual([
            { functionResponse: { name: 'wb___read_document', response: { output: 'ok' } } },
        ]);
    });

    it('fails the run on any finish reason but a normal stop, keeping the answer text', async () => {
        for (const reason of ['MAX_TOKENS', 'SAFETY', 'RECITATION', 'MALFORMED_FUNCTION_CALL']) {
            const gemini = fakeGemini(() => geminiText('Cut o', reason));
            const turns: TurnRecord[] = [];
            await expect(
                runConversation(makeCase(), { gemini: direct(gemini), server: fakeServer() }, turns),
            ).rejects.toThrow(`turn 1: stopped with ${reason}`);
            expect(turns[0]).toMatchObject({ answer: 'Cut o', stopReason: reason });
        }
        const noReason = fakeGemini(
            () => ({ ...geminiText('x'), candidates: [{ content: { role: 'model', parts: [] } }] }) as never,
        );
        await expect(
            runConversation(makeCase(), { gemini: direct(noReason), server: fakeServer() }, []),
        ).rejects.toThrow('turn 1: stopped with no reason');
    });

    it('fails on a blocked prompt or empty candidate, and on a turn that never ends', async () => {
        const blocked = fakeGemini(() => ({ promptFeedback: { blockReason: 'SAFETY' } }) as never);
        const turns: TurnRecord[] = [];
        await expect(
            runConversation(makeCase(), { gemini: direct(blocked), server: fakeServer() }, turns),
        ).rejects.toThrow('turn 1: the model returned no content (SAFETY)');
        expect(turns[0].stopReason).toBe('SAFETY');

        const empty = fakeGemini(() => ({ candidates: [{ finishReason: 'OTHER' }] }) as never);
        await expect(runConversation(makeCase(), { gemini: direct(empty), server: fakeServer() }, [])).rejects.toThrow(
            'turn 1: the model returned no content (OTHER)',
        );
        const nothing = fakeGemini(() => ({}) as never);
        await expect(
            runConversation(makeCase(), { gemini: direct(nothing), server: fakeServer() }, []),
        ).rejects.toThrow('turn 1: the model returned no content (no reason)');

        const endless = fakeGemini(() => geminiCalls([{ id: 'c', name: 'wb___search_documents', args: {} }]));
        const server = fakeServer();
        await expect(runConversation(makeCase(), { gemini: direct(endless), server }, [])).rejects.toThrow(
            `turn 1: no answer after ${AGENT_MAX_STEPS} model calls`,
        );
        expect(server.calls).toHaveLength(AGENT_MAX_STEPS);
    });

    it('passes API errors on to the caller, keeping the tool calls made before them', async () => {
        const gemini = fakeGemini((_, n) => {
            if (n === 1) return geminiCalls([{ id: 'c', name: 'wb___search_documents', args: { query: 'a' } }]);
            throw new Error('RESOURCE_EXHAUSTED');
        });
        const turns: TurnRecord[] = [];
        await expect(
            runConversation(makeCase(), { gemini: direct(gemini), server: fakeServer() }, turns),
        ).rejects.toThrow('RESOURCE_EXHAUSTED');
        expect(turns[0]).toMatchObject({ steps: 2, stopReason: 'STOP', answer: '' });
        expect(turns[0].toolCalls.map((c) => c.input)).toEqual([{ query: 'a' }]);
    });

    it('records a missing name or arguments as empty', async () => {
        const gemini = fakeGemini((_, n) => (n === 1 ? geminiCalls([{ id: 'c' } as never]) : geminiText('Done.')));
        const turns: TurnRecord[] = [];
        await runConversation(makeCase(), { gemini: direct(gemini), server: fakeServer() }, turns);
        expect(turns[0].toolCalls[0]).toMatchObject({ name: '', input: {} });
    });
});
