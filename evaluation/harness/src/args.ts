import { DEFAULT_LABEL, DEFAULT_RUNS, MAX_RUNS } from './config.ts';

export interface Args {
    dryRun: boolean;
    help: boolean;
    caseIds: string[];
    runs: number;
    label: string;
    // A results directory (its name under results/) whose conversations are judged again.
    rejudge?: string;
}

export const USAGE = `Usage: npm run eval -- [--dry-run] [--case <ID>]... [--runs <n>] [--label <name>]
       npm run eval -- --rejudge <results dir> [--dry-run] [--case <ID>]... [--label <name>]

  --dry-run       Validate every case and print the run plan; reads no secret, calls no model or server.
  --case <ID>     Run only this case (e.g. Q3-11). Repeat it, or separate IDs with commas.
  --runs <n>      Runs per case (default ${DEFAULT_RUNS}, at most ${MAX_RUNS}).
  --label <name>  Results go to results/<date>-<name>/ (default "${DEFAULT_LABEL}"; letters, digits, dashes).
  --rejudge <dir> Judge the conversations recorded in results/<dir>/ again, with no agent or server call; only the
                  Claude API key is read. Default label: the directory's own label plus "-rejudge".`;

export class UsageError extends Error {
    override readonly name = 'UsageError';
}

export const parseArgs = (argv: string[]): Args => {
    const args: Args = { dryRun: false, help: false, caseIds: [], runs: DEFAULT_RUNS, label: DEFAULT_LABEL };
    let runsGiven = false;
    let labelGiven = false;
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
                runsGiven = true;
                break;
            }
            case '--label': {
                const v = value();
                if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/.test(v)) {
                    throw new UsageError(`--label may hold letters, digits and dashes only, got ${v}`);
                }
                args.label = v;
                labelGiven = true;
                break;
            }
            case '--rejudge': {
                const v = value();
                if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,59}$/.test(v)) {
                    throw new UsageError(`--rejudge takes a directory name under results/, got ${v}`);
                }
                args.rejudge = v;
                break;
            }
            default:
                throw new UsageError(`unknown argument ${arg}`);
        }
    }
    args.caseIds = [...new Set(args.caseIds)];
    if (args.rejudge !== undefined) {
        if (runsGiven) throw new UsageError('--runs does not apply to --rejudge: the recorded runs are judged');
        if (!labelGiven) args.label = `${args.rejudge.replace(/^\d{4}-\d{2}-\d{2}-/, '')}-rejudge`.slice(0, 40);
    }
    return args;
};
