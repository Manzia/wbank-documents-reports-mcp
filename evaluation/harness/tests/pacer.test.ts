import { describe, expect, it } from '@jest/globals';
import { mapLimited, RateLimiter, realClock, type Clock } from '../src/pacer.ts';

// A clock whose sleep advances time at once and records the wait.
const fakeClock = (): Clock & { waits: number[] } => {
    let t = 0;
    const waits: number[] = [];
    return {
        waits,
        now: () => t,
        sleep: async (ms) => {
            waits.push(ms);
            t += ms;
        },
    };
};

describe('RateLimiter', () => {
    it('lets `limit` calls through per window, then waits for the oldest to leave it', async () => {
        const clock = fakeClock();
        const limiter = new RateLimiter(3, 1000, clock);
        const at: number[] = [];
        await Promise.all(Array.from({ length: 7 }, () => limiter.acquire().then(() => at.push(clock.now()))));
        expect(at).toEqual([0, 0, 0, 1000, 1000, 1000, 2000]);
        for (let i = 0; i + 3 < at.length; i++) expect(at[i + 3] - at[i]).toBeGreaterThanOrEqual(1000);
    });

    it('keeps at most 200 tool calls in any 5 minutes', async () => {
        const clock = fakeClock();
        const limiter = new RateLimiter(200, 300_000, clock);
        const at: number[] = [];
        for (let i = 0; i < 450; i++) {
            await limiter.acquire();
            at.push(clock.now());
        }
        for (let i = 0; i + 200 < at.length; i++) expect(at[i + 200] - at[i]).toBeGreaterThanOrEqual(300_000);
        expect(clock.waits.length).toBeGreaterThan(0);
    });

    it('keeps serving after a failed sleep', async () => {
        let t = 0;
        let fail = true;
        const clock: Clock = {
            now: () => t,
            sleep: async (ms) => {
                if (fail) {
                    fail = false;
                    throw new Error('sleep failed');
                }
                t += ms;
            },
        };
        const limiter = new RateLimiter(1, 1000, clock);
        await limiter.acquire();
        await expect(limiter.acquire()).rejects.toThrow('sleep failed');
        await limiter.acquire();
        expect(t).toBe(1000);
    });

    it('real clock sleeps', async () => {
        const start = realClock.now();
        await realClock.sleep(5);
        expect(realClock.now() - start).toBeGreaterThanOrEqual(4);
    });
});

describe('mapLimited', () => {
    it('keeps at most `limit` items in flight and the results in order', async () => {
        let inFlight = 0;
        let peak = 0;
        const results = await mapLimited([5, 1, 4, 2, 3], 2, async (n) => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await new Promise((r) => setTimeout(r, n));
            inFlight--;
            return n * 10;
        });
        expect(results).toEqual([50, 10, 40, 20, 30]);
        expect(peak).toBe(2);
    });

    it('handles fewer items than the limit, and none', async () => {
        expect(await mapLimited([1], 2, async (n) => n)).toEqual([1]);
        expect(await mapLimited([], 2, async (n: number) => n)).toEqual([]);
    });
});
