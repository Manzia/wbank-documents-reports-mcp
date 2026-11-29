import { resolve } from 'node:path';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { BEDROCK_TIMEOUT_MS, REGION } from './config.ts';
import { main } from './main.ts';
import { connectServer } from './mcp.ts';

// Credentials come from the usual AWS chain (profile or environment); the harness reads no secrets.
process.exitCode = await main(process.argv.slice(2), {
    evaluationDir: resolve(import.meta.dirname, '..', '..'),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    today: () => new Date().toISOString().slice(0, 10),
    createBedrock: () =>
        new BedrockRuntimeClient({
            region: REGION,
            maxAttempts: 6,
            retryMode: 'adaptive',
            requestHandler: { requestTimeout: BEDROCK_TIMEOUT_MS },
        }),
    connect: (limiter) => connectServer({ limiter }),
});
