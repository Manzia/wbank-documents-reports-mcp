import { beforeEach, describe, expect, it } from '@jest/globals';
import Anthropic from '@anthropic-ai/sdk';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { ApiError } from '@google/genai';
import { mockClient } from 'aws-sdk-client-mock';
import { CLAUDE_KEY, GEMINI_KEY } from '../src/config.ts';
import { ApiKey, claudeKeyRejected, geminiKeyRejected, keyed, redact } from '../src/keys.ts';

const secretsMock = mockClient(SecretsManagerClient);
const secrets = new SecretsManagerClient({ region: 'us-east-1' });
const secret = (fields: Record<string, string>) => ({ SecretString: JSON.stringify(fields) });

beforeEach(() => {
    secretsMock.reset();
});

describe('ApiKey', () => {
    it('reads the field once, and again only when asked to', async () => {
        secretsMock
            .on(GetSecretValueCommand)
            .resolvesOnce(secret({ 'gemini-api-key': 'key-1' }))
            .resolvesOnce(secret({ 'gemini-api-key': 'key-2' }));
        const key = new ApiKey(secrets, GEMINI_KEY);
        expect(await Promise.all([key.get(), key.get()])).toEqual(['key-1', 'key-1']);
        expect(await key.reread()).toBe('key-2');
        expect(await key.get()).toBe('key-2');
        const calls = secretsMock.commandCalls(GetSecretValueCommand);
        expect(calls).toHaveLength(2);
        expect(calls[0].args[0].input).toEqual({ SecretId: GEMINI_KEY.secretId });
    });

    it('fails, naming the secret but no value, when the field is missing or the secret is not JSON', async () => {
        secretsMock
            .on(GetSecretValueCommand)
            .resolvesOnce(secret({ other: 'x' }))
            .resolvesOnce({ SecretString: 'not json' })
            .resolvesOnce({})
            .resolvesOnce(secret({ 'claude-api-key': 'key' }));
        const key = new ApiKey(secrets, CLAUDE_KEY);
        const message = `secret ${CLAUDE_KEY.secretId} has no claude-api-key`;
        await expect(key.get()).rejects.toThrow(message);
        await expect(key.get()).rejects.toThrow(message);
        await expect(key.get()).rejects.toThrow(message);
        // A failed read is not cached.
        expect(await key.get()).toBe('key');
    });
});

describe('keyed', () => {
    const rejected = (error: unknown): boolean => (error as Error).message === 'rejected';

    it('builds one client per key value and reuses it', async () => {
        secretsMock.on(GetSecretValueCommand).resolves(secret({ 'gemini-api-key': 'k1' }));
        const created: string[] = [];
        const use = keyed(new ApiKey(secrets, GEMINI_KEY), (apiKey) => (created.push(apiKey), { apiKey }), rejected);
        expect(await use(async (c) => c.apiKey)).toBe('k1');
        expect(await use(async (c) => c.apiKey)).toBe('k1');
        expect(created).toEqual(['k1']);
    });

    it('re-reads a rejected key once and retries with it', async () => {
        secretsMock
            .on(GetSecretValueCommand)
            .resolvesOnce(secret({ 'gemini-api-key': 'old' }))
            .resolvesOnce(secret({ 'gemini-api-key': 'new' }));
        const use = keyed(new ApiKey(secrets, GEMINI_KEY), (apiKey) => ({ apiKey }), rejected);
        const seen: string[] = [];
        const result = await use(async (c) => {
            seen.push(c.apiKey);
            if (c.apiKey === 'old') throw new Error('rejected');
            return 'ok';
        });
        expect(result).toBe('ok');
        expect(seen).toEqual(['old', 'new']);
        expect(secretsMock.commandCalls(GetSecretValueCommand)).toHaveLength(2);
    });

    it('gives up after the second rejection, and never retries other errors', async () => {
        secretsMock.on(GetSecretValueCommand).resolves(secret({ 'gemini-api-key': 'k' }));
        const use = keyed(new ApiKey(secrets, GEMINI_KEY), (apiKey) => ({ apiKey }), rejected);
        let attempts = 0;
        await expect(
            use(async () => {
                attempts++;
                throw new Error('rejected');
            }),
        ).rejects.toThrow('rejected');
        expect(attempts).toBe(2);

        attempts = 0;
        await expect(
            use(async () => {
                attempts++;
                throw new Error('server error');
            }),
        ).rejects.toThrow('server error');
        expect(attempts).toBe(1);
    });

    it('replaces the key in any error message', async () => {
        secretsMock.on(GetSecretValueCommand).resolves(secret({ 'gemini-api-key': 'sekret-123' }));
        const use = keyed(new ApiKey(secrets, GEMINI_KEY), (apiKey) => ({ apiKey }), rejected);
        await expect(
            use(async (c) => {
                throw new Error(`bad request for key=${c.apiKey}`);
            }),
        ).rejects.toThrow('bad request for key=[api key]');
    });
});

describe('redact', () => {
    it('leaves other values alone', () => {
        expect(redact('text', 'k')).toBe('text');
        const error = new Error('fine');
        expect(redact(error, '')).toBe(error);
        expect((redact(new Error('no key here'), 'k1') as Error).message).toBe('no key here');
    });
});

describe('key rejection', () => {
    it('recognises a rejected Gemini key', () => {
        expect(
            geminiKeyRejected(
                new ApiError({ status: 400, message: 'API key not valid. Please pass a valid API key.' }),
            ),
        ).toBe(true);
        expect(geminiKeyRejected(new ApiError({ status: 400, message: 'reason: API_KEY_INVALID' }))).toBe(true);
        expect(geminiKeyRejected(new ApiError({ status: 401, message: 'unauthenticated' }))).toBe(true);
        expect(geminiKeyRejected(new ApiError({ status: 403, message: 'permission denied' }))).toBe(true);
        expect(geminiKeyRejected(new ApiError({ status: 400, message: 'invalid argument' }))).toBe(false);
        expect(geminiKeyRejected(new ApiError({ status: 429, message: 'quota' }))).toBe(false);
        expect(geminiKeyRejected(new Error('API key'))).toBe(false);
    });

    it('recognises a rejected Claude key', () => {
        expect(
            claudeKeyRejected(new Anthropic.AuthenticationError(401, undefined, 'invalid x-api-key', new Headers())),
        ).toBe(true);
        expect(claudeKeyRejected(new Anthropic.RateLimitError(429, undefined, 'slow down', new Headers()))).toBe(false);
        expect(claudeKeyRejected(new Error('401'))).toBe(false);
    });
});
