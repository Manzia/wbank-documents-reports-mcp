import Anthropic from '@anthropic-ai/sdk';
import { GetSecretValueCommand, type SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { ApiError } from '@google/genai';

export interface KeySource {
    secretId: string;
    field: string;
}

export class KeyError extends Error {
    override readonly name = 'KeyError';
}

// An API key from Secrets Manager, read once per run and again only when the API rejects it. Its value is never
// logged or written anywhere.
export class ApiKey {
    private value: Promise<string> | undefined;
    private readonly secrets: SecretsManagerClient;
    private readonly source: KeySource;

    constructor(secrets: SecretsManagerClient, source: KeySource) {
        this.secrets = secrets;
        this.source = source;
    }

    get(): Promise<string> {
        this.value ??= this.read();
        return this.value;
    }

    reread(): Promise<string> {
        this.value = undefined;
        return this.get();
    }

    private async read(): Promise<string> {
        const { secretId, field } = this.source;
        const secret = await this.secrets.send(new GetSecretValueCommand({ SecretId: secretId }));
        let key: unknown;
        try {
            key = (JSON.parse(secret.SecretString ?? '') as Record<string, unknown>)[field];
        } catch {
            key = undefined;
        }
        if (typeof key !== 'string' || key === '') {
            this.value = undefined;
            throw new KeyError(`secret ${secretId} has no ${field}`);
        }
        return key;
    }
}

// Runs `use` with a client built from the key. If the API rejects the key, the key is read again and the call
// made once more. Any error that leaves here has the key replaced, should a message ever quote it.
export type Keyed<C> = <R>(use: (client: C) => Promise<R>) => Promise<R>;

export const keyed = <C>(
    key: ApiKey,
    create: (apiKey: string) => C,
    rejected: (error: unknown) => boolean,
): Keyed<C> => {
    let current: { apiKey: string; client: C } | undefined;
    const client = async (fresh: boolean): Promise<{ apiKey: string; client: C }> => {
        const apiKey = await (fresh ? key.reread() : key.get());
        if (current?.apiKey !== apiKey) current = { apiKey, client: create(apiKey) };
        return current;
    };
    return async (use) => {
        let attempt = await client(false);
        try {
            try {
                return await use(attempt.client);
            } catch (error) {
                if (!rejected(error)) throw error;
                attempt = await client(true);
                return await use(attempt.client);
            }
        } catch (error) {
            throw redact(error, attempt.apiKey);
        }
    };
};

export const redact = (error: unknown, apiKey: string): unknown => {
    if (error instanceof Error && apiKey && error.message.includes(apiKey)) {
        error.message = error.message.split(apiKey).join('[api key]');
    }
    return error;
};

// The Gemini API answers a bad key with 400 "API key not valid", or 401/403.
export const geminiKeyRejected = (error: unknown): boolean =>
    error instanceof ApiError &&
    (error.status === 401 || error.status === 403 || (error.status === 400 && /API[ _]key/i.test(error.message)));

export const claudeKeyRejected = (error: unknown): boolean => error instanceof Anthropic.AuthenticationError;
