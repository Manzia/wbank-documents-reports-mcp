import { describe, expect, it } from '@jest/globals';
import { InMemoryTransport, type JSONRPCMessage } from '@modelcontextprotocol/client';
import { connectServer, resultText } from '../src/mcp.ts';
import { RateLimiter } from '../src/pacer.ts';

type Request = { jsonrpc: '2.0'; id: number | string; method: string; params?: Record<string, unknown> };

// The server end of an in-memory pair, answering just what the harness asks for. Nothing goes over the network.
const fakeMcpServer = (handle: (req: Request, notify: (m: JSONRPCMessage) => void) => unknown) => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const seen: Request[] = [];
    serverSide.onmessage = (message) => {
        const req = message as Request;
        if (req.id === undefined) return;
        seen.push(req);
        const notify = (m: JSONRPCMessage): void => void serverSide.send(m);
        Promise.resolve(handle(req, notify)).then(
            (result) => serverSide.send({ jsonrpc: '2.0', id: req.id, result } as JSONRPCMessage),
            (error: Error) =>
                serverSide.send({
                    jsonrpc: '2.0',
                    id: req.id,
                    error: { code: -32002, message: error.message },
                } as JSONRPCMessage),
        );
    };
    void serverSide.start();
    return { transport: clientSide, seen };
};

const initialize = (req: Request) => ({
    protocolVersion: (req.params as { protocolVersion: string }).protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: 'fake', version: '1' },
});

const tool = (name: string) => ({ name, description: `${name} tool`, inputSchema: { type: 'object' } });

describe('connectServer', () => {
    it('lists every page of tools and calls them, paced by the limiter', async () => {
        const { transport, seen } = fakeMcpServer((req, notify) => {
            if (req.method === 'initialize') return initialize(req);
            if (req.method === 'tools/list') {
                return req.params?.cursor
                    ? { tools: [tool('wb___read_document')] }
                    : { tools: [tool('wb___search_documents')], nextCursor: 'p2' };
            }
            if (req.method === 'tools/call') {
                const token = (req.params?._meta as { progressToken?: string | number } | undefined)?.progressToken;
                if (token !== undefined) {
                    notify({
                        jsonrpc: '2.0',
                        method: 'notifications/progress',
                        params: { progressToken: token, progress: 1 },
                    } as JSONRPCMessage);
                }
                const name = req.params?.name;
                if (name === 'broken') throw new Error('blocked');
                return { content: [{ type: 'text', text: `called ${String(name)}` }], isError: name === 'fails' };
            }
            return {};
        });
        let acquired = 0;
        const limiter = { acquire: async () => void acquired++ } as unknown as RateLimiter;
        const server = await connectServer({ limiter, transport });

        expect(server.tools.map((t) => t.name)).toEqual(['wb___search_documents', 'wb___read_document']);
        expect(server.tools[0]).toEqual({
            name: 'wb___search_documents',
            description: 'wb___search_documents tool',
            inputSchema: { type: 'object' },
        });
        expect(await server.call('wb___search_documents', { query: 'roads' })).toEqual({
            output: 'called wb___search_documents',
            isError: false,
        });
        expect(await server.call('fails', undefined)).toEqual({ output: 'called fails', isError: true });
        expect(await server.call('broken', {})).toEqual({ output: 'Tool call failed: blocked', isError: true });
        expect(acquired).toBe(3);
        const call = seen.find((r) => r.method === 'tools/call');
        expect(call?.params).toMatchObject({ name: 'wb___search_documents', arguments: { query: 'roads' } });
        await server.close();
    });
});

describe('resultText', () => {
    it('keeps text blocks, writes other blocks as JSON, and falls back to structured content', () => {
        expect(
            resultText({
                content: [
                    { type: 'text', text: 'a' },
                    { type: 'image', data: 'xx', mimeType: 'image/png' },
                ],
            }),
        ).toBe('a\n\n{"type":"image","data":"xx","mimeType":"image/png"}');
        expect(resultText({ content: [], structuredContent: { n: 1 } })).toBe('{"n":1}');
        expect(resultText({ content: [] })).toBe('');
    });
});
