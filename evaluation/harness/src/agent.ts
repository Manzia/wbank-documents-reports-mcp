import type {
    Content,
    FunctionCall,
    FunctionDeclaration,
    GenerateContentParameters,
    GenerateContentResponse,
    Part,
    Tool,
} from '@google/genai';
import { AGENT_MAX_STEPS, AGENT_MODEL_ID } from './config.ts';
import type { Keyed } from './keys.ts';
import type { ServerTool, ToolServer } from './mcp.ts';
import type { Case, ToolCallRecord, TurnRecord } from './types.ts';

// The part of the Gemini SDK client the agent uses.
export interface GeminiClient {
    models: { generateContent: (params: GenerateContentParameters) => Promise<GenerateContentResponse> };
}

export class ConversationError extends Error {
    override readonly name = 'ConversationError';
}

// The server's tools as function declarations, their JSON schemas passed on as they are.
export const toGeminiTools = (tools: ServerTool[]): Tool[] => [
    {
        functionDeclarations: tools.map((t): FunctionDeclaration => ({
            name: t.name,
            ...(t.description ? { description: t.description } : {}),
            parametersJsonSchema: t.inputSchema,
        })),
    },
];

const answerText = (parts: Part[]): string =>
    parts
        .filter((p) => typeof p.text === 'string' && !p.thought)
        .map((p) => p.text)
        .join('')
        .trim();

export interface AgentDeps {
    gemini: Keyed<GeminiClient>;
    server: ToolServer;
    now?: () => number;
}

// Design §10.3: the agent gets the case's turns and the server's tools, and nothing else: no system instruction,
// no skill, default model settings. Automatic function calling is off, so every tool call goes through the
// harness (pacing, records). The model's content goes back into the history unchanged, thought signatures
// included. Each turn is pushed to `turns` when it starts and filled in as it goes, so a failure keeps everything
// up to it.
export const runConversation = async (c: Case, deps: AgentDeps, turns: TurnRecord[]): Promise<void> => {
    const now = deps.now ?? Date.now;
    const tools = toGeminiTools(deps.server.tools);
    const contents: Content[] = [];
    for (const [i, { user }] of c.turns.entries()) {
        const record: TurnRecord = {
            turn: i + 1,
            user,
            answer: '',
            stopReason: '',
            steps: 0,
            toolCalls: [],
            usage: { inputTokens: 0, outputTokens: 0 },
        };
        turns.push(record);
        contents.push({ role: 'user', parts: [{ text: user }] });
        for (;;) {
            if (record.steps === AGENT_MAX_STEPS) {
                throw new ConversationError(`turn ${record.turn}: no answer after ${AGENT_MAX_STEPS} model calls`);
            }
            record.steps++;
            const response = await deps.gemini((client) =>
                client.models.generateContent({
                    model: AGENT_MODEL_ID,
                    contents: [...contents],
                    config: { tools, automaticFunctionCalling: { disable: true } },
                }),
            );
            const usage = response.usageMetadata;
            record.usage.inputTokens += usage?.promptTokenCount ?? 0;
            record.usage.outputTokens += (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0);
            const candidate = response.candidates?.[0];
            if (!candidate?.content?.parts) {
                const blocked = response.promptFeedback?.blockReason;
                record.stopReason = candidate?.finishReason ?? blocked ?? '';
                throw new ConversationError(
                    `turn ${record.turn}: the model returned no content (${record.stopReason || 'no reason'})`,
                );
            }
            contents.push(candidate.content);
            record.stopReason = candidate.finishReason ?? '';
            const parts = candidate.content.parts;
            const calls = parts.flatMap((p) => (p.functionCall ? [p.functionCall] : []));
            if (record.stopReason !== 'STOP') {
                record.answer = answerText(parts);
                throw new ConversationError(`turn ${record.turn}: stopped with ${record.stopReason || 'no reason'}`);
            }
            if (calls.length === 0) {
                record.answer = answerText(parts);
                break;
            }
            // Parallel calls run together, and all their responses go back in one turn.
            const records = await Promise.all(
                calls.map(async (call: FunctionCall): Promise<ToolCallRecord> => {
                    const startedAt = now();
                    const outcome = await deps.server.call(call.name ?? '', call.args);
                    return {
                        turn: record.turn,
                        name: call.name ?? '',
                        input: call.args ?? {},
                        output: outcome.output,
                        isError: outcome.isError,
                        startedAt: new Date(startedAt).toISOString(),
                        durationMs: now() - startedAt,
                    };
                }),
            );
            record.toolCalls.push(...records);
            contents.push({
                role: 'user',
                parts: records.map((r, j) => ({
                    functionResponse: {
                        ...(calls[j].id ? { id: calls[j].id } : {}),
                        name: r.name,
                        response: r.isError ? { error: r.output } : { output: r.output },
                    },
                })),
            });
        }
    }
};
