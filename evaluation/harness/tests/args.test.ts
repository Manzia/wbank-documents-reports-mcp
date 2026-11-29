import { describe, expect, it } from '@jest/globals';
import { parseArgs } from '../src/args.ts';

describe('parseArgs', () => {
    it('defaults to every case, 3 runs and the label "run"', () => {
        expect(parseArgs([])).toEqual({ dryRun: false, help: false, caseIds: [], runs: 3, label: 'run' });
    });

    it('reads every option, in both forms', () => {
        expect(
            parseArgs(['--dry-run', '--case', 'q3-11', '--case=Q3-12,Q3-11', '--runs', '1', '--label=fix-160']),
        ).toEqual({ dryRun: true, help: false, caseIds: ['Q3-11', 'Q3-12'], runs: 1, label: 'fix-160' });
        expect(parseArgs(['-h']).help).toBe(true);
        expect(parseArgs(['--help']).help).toBe(true);
    });

    it('rejects bad values and unknown arguments', () => {
        expect(() => parseArgs(['--runs', '0'])).toThrow('--runs must be a whole number from 1 to 10, got 0');
        expect(() => parseArgs(['--runs', '2.5'])).toThrow('--runs must be');
        expect(() => parseArgs(['--runs', '11'])).toThrow('--runs must be');
        expect(() => parseArgs(['--runs'])).toThrow('--runs needs a value');
        expect(() => parseArgs(['--case='])).toThrow('--case needs a value');
        expect(() => parseArgs(['--label', '../x'])).toThrow('--label may hold');
        expect(() => parseArgs(['--endpoint', 'https://example.com'])).toThrow('unknown argument --endpoint');
    });
});
