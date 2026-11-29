export interface Clock {
    now: () => number;
    sleep: (ms: number) => Promise<void>;
}

export const realClock: Clock = {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

// At most `limit` starts in any `windowMs` (plan G16). Shared by every conversation in a run; callers wait in
// arrival order.
export class RateLimiter {
    private readonly starts: number[] = [];
    private queue: Promise<void> = Promise.resolve();
    private readonly limit: number;
    private readonly windowMs: number;
    private readonly clock: Clock;

    constructor(limit: number, windowMs: number, clock: Clock = realClock) {
        this.limit = limit;
        this.windowMs = windowMs;
        this.clock = clock;
    }

    acquire(): Promise<void> {
        const turn = this.queue.then(() => this.take());
        this.queue = turn.catch(() => undefined);
        return turn;
    }

    private async take(): Promise<void> {
        for (;;) {
            const now = this.clock.now();
            while (this.starts.length > 0 && this.starts[0] <= now - this.windowMs) this.starts.shift();
            if (this.starts.length < this.limit) {
                this.starts.push(now);
                return;
            }
            await this.clock.sleep(this.starts[0] + this.windowMs - now);
        }
    }
}

// Runs `work` over `items` with at most `limit` in flight; results keep the items' order.
export const mapLimited = async <T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> => {
    const results = new Array<R>(items.length);
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < items.length) {
            const i = next++;
            results[i] = await work(items[i]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
};
