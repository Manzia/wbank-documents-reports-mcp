import { DEFAULT_LABEL, DEFAULT_RUNS, MAX_RUNS } from './config.ts';

export interface Args {
    dryRun: boolean;
    help: boolean;
    caseIds: string[];
    runs: number;
    label: string;
}

export const USAGE = `Usage: npm run eval -- [--dry-run] [--case <ID>]... [--runs <n>] [--label <name>]

  --dry-run       Validate every case and print the run plan; reads no secret, calls no model or server.
  --case <ID>     Run only this case (e.g. Q3-11). Repeat it, or separate IDs with commas.
  --runs <n>      Runs per case (default ${DEFAULT_RUNS}, at most ${MAX_RUNS}).
  --label <name>  Results go to results/<date>-<name>/ (default "${DEFAULT_LABEL}"; letters, digits, dashes).`;

export class UsageError extends Error {
    override readonly name = 'UsageError';
}

export const parseArgs = (argv: string[]): Args => {
    const args: Args = { dryRun: false, help: false, caseIds: [], runs: DEFAULT_RUNS, label: DEFAULT_LABEL };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? arg.split(/=(.*)/s, 2) : [arg, undefined];
        const value = (): string => {
            const v = inline ?? argv[++i];
            if (v === undefined || v === '') throw new UsageError(`${flag} needs a value`);
            return v;
        };
        switch (flag) {
            case '--dry-run':
                args.dryRun = true;
                break;
            case '--help':
            case '-h':
                args.help = true;
                break;
            case '--case':
                args.caseIds.push(
                    ...value()
                        .split(',')
                        .map((id) => id.trim().toUpperCase())
                        .filter(Boolean),
                );
                break;
            case '--runs': {
                const v = value();
                const n = Number(v);
                if (!Number.isInteger(n) || n < 1 || n > MAX_RUNS) {
                    throw new UsageError(`--runs must be a whole number from 1 to ${MAX_RUNS}, got ${v}`);
                }
                args.runs = n;
                break;
            }
            case '--label': {
                const v = value();
                if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/.test(v)) {
                    throw new UsageError(`--label may hold letters, digits and dashes only, got ${v}`);
                }
                args.label = v;
                break;
            }
            default:
                throw new UsageError(`unknown argument ${arg}`);
        }
    }
    args.caseIds = [...new Set(args.caseIds)];
    return args;
};
