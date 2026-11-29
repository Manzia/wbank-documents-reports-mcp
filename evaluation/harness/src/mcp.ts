import {
    Client,
    StreamableHTTPClientTransport,
    type CallToolResult,
    type Transport,
} from '@modelcontextprotocol/client';
import { ENDPOINT, TOOL_CALL_MAX_TOTAL_MS, TOOL_CALL_TIMEOUT_MS } from './config.ts';
import type { RateLimiter } from './pacer.ts';

export interface ServerTool {
    name: string;
    description?: string;
    inputSchema: Record<string, unknown>;
}

export interface ToolOutcome {
    output: string;
    isError: boolean;
}

export interface ToolServer {
    tools: ServerTool[];
    call: (name: string, args: unknown) => Promise<ToolOutcome>;
    close: () => Promise<void>;
}

export interface ConnectOptions {
    limiter: RateLimiter;
    // Tests pass an in-memory transport; a run always uses the public endpoint.
    transport?: Transport;
}

// What the agent reads: text blocks as they are, anything else as JSON.
export const resultText = (result: CallToolResult): string => {
    const parts = (result.content ?? []).map((block) => (block.type === 'text' ? block.text : JSON.stringify(block)));
    if (parts.length === 0 && result.structuredContent !== undefined)
        parts.push(JSON.stringify(result.structuredContent));
    return parts.join('\n\n');
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// One stateless connection per run, shared by every conversation: the server keeps no session state, and this
// keeps requests other than tool calls to initialize and tools/list.
export const connectServer = async (options: ConnectOptions): Promise<ToolServer> => {
    const client = new Client({ name: 'wbank-mcp-evaluation', version: '1.0.0' });
    await client.connect(options.transport ?? new StreamableHTTPClientTransport(new URL(ENDPOINT)));
    const tools: ServerTool[] = [];
    let cursor: string | undefined;
    do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        for (const t of page.tools) {
            tools.push({
                name: t.name,
                description: t.description,
                inputSchema: t.inputSchema as Record<string, unknown>,
            });
        }
        cursor = page.nextCursor;
    } while (cursor);
    return {
        tools,
        call: async (name, args) => {
            await options.limiter.acquire();
            try {
                const result = await client.callTool(
                    { name, arguments: (args ?? {}) as Record<string, unknown> },
                    {
                        timeout: TOOL_CALL_TIMEOUT_MS,
                        resetTimeoutOnProgress: true,
                        maxTotalTimeout: TOOL_CALL_MAX_TOTAL_MS,
                        // Asking for progress keeps long reads alive; the notifications themselves aren't recorded.
                        onprogress: () => undefined,
                    },
                );
                return { output: resultText(result), isError: result.isError === true };
            } catch (error) {
                // A failed call goes back to the agent as a tool error, as an MCP client app would show it.
                return { output: `Tool call failed: ${errorText(error)}`, isError: true };
            }
        },
        close: () => client.close(),
    };
};
