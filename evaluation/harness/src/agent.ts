import {
    ConverseCommand,
    type BedrockRuntimeClient,
    type ContentBlock,
    type Message,
    type Tool,
} from '@aws-sdk/client-bedrock-runtime';
import { AGENT_MAX_STEPS, AGENT_MAX_TOKENS, AGENT_MODEL_ID } from './config.ts';
import type { ServerTool, ToolServer } from './mcp.ts';
import type { Case, ToolCallRecord, TurnRecord } from './types.ts';

export class ConversationError extends Error {
    override readonly name = 'ConversationError';
}

export const toBedrockTools = (tools: ServerTool[]): Tool[] =>
    tools.map((t) => ({
        toolSpec: {
            name: t.name,
            // Bedrock rejects an empty description.
            description: t.description || t.name,
            inputSchema: { json: t.inputSchema as never },
        },
    }));

const answerText = (content: ContentBlock[]): string =>
    content
        .map((b) => b.text)
        .filter((t): t is string => typeof t === 'string')
        .join('\n\n')
        .trim();

export interface AgentDeps {
    bedrock: BedrockRuntimeClient;
    server: ToolServer;
    now?: () => number;
}

// Design §10.3: the agent gets the case's turns and the server's tools, and nothing else: no system prompt, no
// skill, default model settings. Its replies go back into the history unchanged, thinking blocks included. Each
// finished turn is pushed to `turns` as it completes, so a failure keeps what came before it.
export const runConversation = async (c: Case, deps: AgentDeps, turns: TurnRecord[]): Promise<void> => {
    const now = deps.now ?? Date.now;
    const tools = toBedrockTools(deps.server.tools);
    const messages: Message[] = [];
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
        messages.push({ role: 'user', content: [{ text: user }] });
        for (;;) {
            if (record.steps === AGENT_MAX_STEPS) {
                throw new ConversationError(`turn ${record.turn}: no answer after ${AGENT_MAX_STEPS} model calls`);
            }
            record.steps++;
            const response = await deps.bedrock.send(
                new ConverseCommand({
                    modelId: AGENT_MODEL_ID,
                    messages: [...messages],
                    toolConfig: { tools },
                    inferenceConfig: { maxTokens: AGENT_MAX_TOKENS },
                }),
            );
            record.usage.inputTokens += response.usage?.inputTokens ?? 0;
            record.usage.outputTokens += response.usage?.outputTokens ?? 0;
            const message = response.output?.message;
            if (!message?.content) throw new ConversationError(`turn ${record.turn}: the model returned no message`);
            messages.push(message);
            record.stopReason = response.stopReason ?? '';
            if (response.stopReason === 'tool_use') {
                const uses = message.content.flatMap((b) => (b.toolUse ? [b.toolUse] : []));
                if (uses.length === 0) throw new ConversationError(`turn ${record.turn}: tool_use without a tool call`);
                // Parallel calls run together, and all their results go back in one message.
                const calls = await Promise.all(
                    uses.map(async (use): Promise<ToolCallRecord> => {
                        const startedAt = now();
                        const outcome = await deps.server.call(use.name ?? '', use.input);
                        return {
                            turn: record.turn,
                            name: use.name ?? '',
                            input: use.input,
                            output: outcome.output,
                            isError: outcome.isError,
                            startedAt: new Date(startedAt).toISOString(),
                            durationMs: now() - startedAt,
                        };
                    }),
                );
                record.toolCalls.push(...calls);
                messages.push({
                    role: 'user',
                    content: calls.map((call, j) => ({
                        toolResult: {
                            toolUseId: uses[j].toolUseId,
                            content: [{ text: call.output || '(empty result)' }],
                            status: call.isError ? 'error' : 'success',
                        },
                    })),
                });
                continue;
            }
            record.answer = answerText(message.content);
            if (response.stopReason !== 'end_turn') {
                turns.push(record);
                throw new ConversationError(`turn ${record.turn}: stopped with ${record.stopReason || 'no reason'}`);
            }
            break;
        }
        turns.push(record);
    }
};
