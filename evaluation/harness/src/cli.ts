import { resolve } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { GoogleGenAI } from '@google/genai';
import { CLAUDE_KEY, GEMINI_KEY, MODEL_ATTEMPTS, MODEL_TIMEOUT_MS, REGION } from './config.ts';
import { ApiKey, claudeKeyRejected, geminiKeyRejected, keyed } from './keys.ts';
import { main } from './main.ts';
import { connectServer } from './mcp.ts';

// AWS credentials come from the default chain (Roy runs with the wb-mcp profile); they are used only to read the
// two API keys.
process.exitCode = await main(process.argv.slice(2), {
    evaluationDir: resolve(import.meta.dirname, '..', '..'),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    today: () => new Date().toISOString().slice(0, 10),
    createJudge: async () => {
        const claudeKey = new ApiKey(new SecretsManagerClient({ region: REGION }), CLAUDE_KEY);
        await claudeKey.get();
        return keyed(
            claudeKey,
            (apiKey) => new Anthropic({ apiKey, timeout: MODEL_TIMEOUT_MS, maxRetries: MODEL_ATTEMPTS - 1 }),
            claudeKeyRejected,
        );
    },
    createModels: async () => {
        const secrets = new SecretsManagerClient({ region: REGION });
        const geminiKey = new ApiKey(secrets, GEMINI_KEY);
        const claudeKey = new ApiKey(secrets, CLAUDE_KEY);
        await Promise.all([geminiKey.get(), claudeKey.get()]);
        return {
            agent: keyed(
                geminiKey,
                (apiKey) =>
                    new GoogleGenAI({
                        apiKey,
                        httpOptions: { timeout: MODEL_TIMEOUT_MS, retryOptions: { attempts: MODEL_ATTEMPTS } },
                    }),
                geminiKeyRejected,
            ),
            judge: keyed(
                claudeKey,
                (apiKey) => new Anthropic({ apiKey, timeout: MODEL_TIMEOUT_MS, maxRetries: MODEL_ATTEMPTS - 1 }),
                claudeKeyRejected,
            ),
        };
    },
    connect: (limiter) => connectServer({ limiter }),
});
