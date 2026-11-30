import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { forgetReformulations } from '../../../src/haiku/reformulate';
import {
    MAX_CLOSING_SCAN,
    runSearchProjects,
    searchProjects,
    type SearchProjectsInput,
} from '../../../src/tools/search-projects';
import { sharedCache } from '../../../src/upstream/transport';
import { bedrock, silenceWarnings } from '../haiku/fake-bedrock';
import { blockNetwork, fakeFetch, json } from '../upstream/fake-fetch';
import { listed, progressContext, recorded, routed, scriptHaiku, testVocabulary, text } from './search-helpers';

let vocabulary = testVocabulary();
let warn: ReturnType<typeof silenceWarnings>;

beforeAll(blockNetwork);
beforeEach(() => {
    bedrock.reset();
    forgetReformulations();
    vocabulary = testVocabulary();
    warn = silenceWarnings();
});
afterEach(() => warn.mockRestore());

const run = async (input: SearchProjectsInput, routes: Parameters<typeof routed>[0]) => {
    const { upstream, recorder } = routed(routes);
    const result = await runSearchProjects(input, { upstream, vocabulary: async () => vocabulary });
    expect(recorder.unmatched).toEqual([]);
    return { result, output: text(result), requests: recorder.requests };
};

const ids = (output: string): string[] => listed(output).map((line) => /\((P\d+)\)$/.exec(line)?.[1] ?? line);

describe('search_projects: the Q3 and Q4 query shapes', () => {
    it('"Which active agriculture projects in Bangladesh are approaching their closing dates? Who implements them?"', async () => {
        scriptHaiku({ variants: ['agriculture', '"agricultural development"'] });
        const { ctx, notify } = progressContext();
        const { upstream, recorder } = routed([
            [(p) => p.countryshortname_exact === 'Bangladesh', 'projects-bangladesh-agriculture-active'],
        ]);
        const result = await runSearchProjects(
            {
                query: 'agriculture',
                countries: ['Bangladesh'],
                status: 'active',
                sort: 'closing_soonest',
                closing_from: '2025-11-24',
            },
            { upstream, vocabulary: async () => vocabulary },
            ctx,
        );
        const output = text(result);
        for (const params of recorder.requests) {
            expect(params).toMatchObject({
                countryshortname_exact: 'Bangladesh',
                status_exact: 'Active',
                // The first page of MAX_CLOSING_SCAN; the recorded answer holds every match.
                rows: '100',
                os: '0',
            });
        }
        // Closing dates on or after 2025-11-24, soonest first; the same projects from both variants once.
        expect(ids(output)).toEqual(['P517487', 'P161534', 'P181563', 'P176374', 'P508058', 'P506770']);
        // Projects API v3 values (MCP-150: v2 showed P161534 closing 2026-06-30 with US$120 million).
        expect(output).toContain('Approved: 2021-03-09 · Closing: 2027-06-30');
        expect(output).toContain(
            'World Bank commitment: US$75.7 million (IDA) · total project cost US$155 million (a cost, not a commitment)',
        );
        expect(output).toContain('Implementing agency: Department of Agricultural Extension; Ministry of Agriculture');
        // P176374 (Q4-09): the IFAD grant is not part of the World Bank commitment.
        expect(output).toContain(
            'World Bank commitment: US$500 million (IDA) · co-financing and trust funds US$43.0 million (other financiers, not World Bank) · total project cost US$1.34 billion (a cost, not a commitment)',
        );
        expect(output).not.toContain('US$543');
        expect(output).toContain(
            'World Bank commitment: not given · co-financing and trust funds US$14.5 million (other financiers, not World Bank)',
        );
        expect(output).toContain('closing date 2025-11-24 to any (filtered by this server)');
        expect(output).toContain("'active' matched the status Active.");
        // The query as typed is also the first variant, so two searches run.
        expect(output).toContain(
            'Matching projects, per keyword search before the closing-date filter (separate searches that overlap, so their totals can\'t be added): 6 for agriculture (the query as typed); 6 for "agricultural development".\nMerged: the first 300 of each search, newest approval first; 12 fetched, 6 after removing duplicates. In the closing-date window: 6.\nShowing 1–6, soonest closing date first (projects without one last).',
        );
        expect(output).toContain('never add them up or call one the other');
        expect(output).toContain('call get_project with its project ID');
        expect(notify).toHaveBeenCalledTimes(1);
    });

    it('"Find active rural water projects in South Asia": region and status filters, variants merged', async () => {
        scriptHaiku({ variants: ['"rural water"', '"rural water supply" sanitation'] });
        const { output, requests } = await run({ query: 'rural water', region: 'south asia', status: 'Active' }, [
            [(p) => p.regionname_exact === 'South Asia', 'projects-south-asia-rural-water'],
        ]);
        expect(requests.map((p) => p.qterm)).toEqual([
            'rural water',
            '"rural water"',
            '"rural water supply" sanitation',
        ]);
        for (const params of requests) {
            expect(params).toMatchObject({
                regionname_exact: 'South Asia',
                status_exact: 'Active',
                rows: '10',
                os: '0',
            });
            expect(params.srt).toBeUndefined();
        }
        expect(ids(output)).toEqual(['P501274', 'P179184', 'P179039', 'P176589', 'P169342']);
        expect(output).toContain('Showing 1–5, relevance (not date order).');
        expect(output).toContain('Country: India · Region: South Asia · Status: Active');
        // P169342 (Q4-02): v3's closing date; v2 had 2025-10-31.
        expect(output).toContain('Approved: 2020-09-25 · Closing: 2026-12-31');
        expect(output).toContain(
            'Record: https://projects.worldbank.org/en/projects-operations/project-detail/P179039',
        );
    });

    it('"Find comparable rural roads projects in the Andean countries": any of several countries', async () => {
        scriptHaiku({});
        const { output, requests } = await run(
            { query: '"rural roads"', countries: ['Peru', 'Bolivia', 'Ecuador', 'Colombia'] },
            [[(p) => p.qterm === '"rural roads"', 'projects-andean-rural-roads']],
        );
        expect(requests).toHaveLength(1);
        expect(requests[0].countryshortname_exact).toBe('Peru^Bolivia^Ecuador^Colombia');
        expect(output).toContain('Filters: country: Peru or Bolivia or Ecuador or Colombia');
        expect(ids(output)).toHaveLength(10);
        expect(output).toContain('Matching projects: 17.');
        expect(output).toContain(
            'For the next 10 projects, call again with the same inputs, keyword_variants as listed above, and offset 10.',
        );
        // P504400 (Q3-04): v2 showed US$0.3 million.
        expect(output).toContain(
            '1. Ecuador Guayas: Resilient Rural Roads (P504400)\n   Country: Ecuador · Region: Latin America and Caribbean · Status: Active\n   Approved: 2024-09-13 · Closing: 2029-12-31\n   World Bank commitment: US$100 million (IBRD)\n',
        );
        expect(output).toContain('World Bank commitment: US$118 million (IBRD and IDA)');
    });

    it('"Across recently closed urban transport projects in Latin America": closing-date window, latest first', async () => {
        scriptHaiku({});
        const { output } = await run(
            {
                query: '"urban transport"',
                region: 'Latin America and Caribbean',
                status: 'closed',
                closing_from: '2020',
                sort: 'closing_latest',
            },
            [[(p) => p.regionname_exact === 'Latin America and Caribbean', 'projects-latam-urban-transport-closed']],
        );
        // P165300, Bogotá Metro (Q4-10): Closed in v3, Active in v2.
        expect(ids(output)).toEqual([
            'P181306',
            'P165300',
            'P181080',
            'P178067',
            'P180496',
            'P179182',
            'P178729',
            'P132505',
            'P147280',
            'P170595',
        ]);
        expect(output).toContain('Matching projects: 30 before the closing-date filter.');
        expect(output).not.toContain('over the first');
    });

    it('sorts by approval date through the API, within an approval window', async () => {
        const { output, requests } = await run(
            { countries: ['Kenya'], approval_from: '2018', approval_to: '2023-06', sort: 'approval_oldest', limit: 2 },
            [[() => true, 'projects-south-asia-rural-water']],
        );
        expect(requests[0]).toMatchObject({
            countryshortname_exact: 'Kenya',
            strdate: '2018-01-01',
            enddate: '2023-06-30',
            srt: 'boardapprovaldate',
            order: 'asc',
            rows: '2',
        });
        expect(output).toContain('approval date 2018-01-01 to 2023-06-30');
        expect(output).toContain('oldest approval first');
    });

    it('defaults to newest approval without keywords', async () => {
        const { requests, output } = await run({ status: 'Pipeline' }, [
            [() => true, 'projects-south-asia-rural-water'],
        ]);
        expect(requests[0]).toMatchObject({ srt: 'boardapprovaldate', order: 'desc' });
        expect(output).toContain('newest approval first');
    });

    it('merges variants by approval date when sorting by it', async () => {
        scriptHaiku({ variants: ['"rural water"', 'sanitation'] });
        const { output } = await run({ query: 'rural water', sort: 'approval_newest' }, [
            [(p) => p.qterm === 'rural water', () => json({ total: 0, projects: {} })],
            [(p) => p.qterm === '"rural water"', 'projects-south-asia-rural-water'],
            [(p) => p.qterm === 'sanitation', 'projects-andean-rural-roads'],
        ]);
        const approvals = [...output.matchAll(/Approved: (\S+)/g)].map((m) => m[1]);
        expect(approvals.slice(0, 3)).toEqual(['2024-09-13', '2024-05-28', '2023-06-26']);
    });
});

const projectsReply = (total: number, list: { id: string; closing?: string; approved?: string }[]) => () =>
    json({
        total,
        projects: Object.fromEntries(
            list.map(({ id, closing, approved }) => [
                id,
                { id, project_name: `Project ${id}`, closingdate: closing, boardapprovaldate: approved },
            ]),
        ),
    });

describe('search_projects: search and term handling (MCP-161)', () => {
    it('Q3-04: the query as typed runs even when Haiku adds words that match nothing', async () => {
        scriptHaiku({ variants: ['"rural roads" World Bank project', '"rural roads" evaluation'] });
        const { output, requests } = await run(
            { query: 'rural roads', countries: ['Peru', 'Bolivia', 'Ecuador', 'Colombia'] },
            [
                [(p) => p.qterm === 'rural roads', 'projects-andean-rural-roads'],
                [() => true, projectsReply(0, [])],
            ],
        );
        expect(requests.map((p) => p.qterm)).toEqual([
            'rural roads',
            '"rural roads" World Bank project',
            '"rural roads" evaluation',
            // Each quoted variant that matched nothing, without quotes.
            'rural roads World Bank project',
            'rural roads evaluation',
        ]);
        expect(ids(output)[0]).toBe('P504400');
        expect(output).toContain('17 for rural roads (the query as typed)');
    });

    it('Q3-06: closing-date searches give each total, what was scanned and what is in the window', async () => {
        scriptHaiku({ variants: ['"electricity access" off-grid'] });
        const { output } = await run(
            { query: 'electrification', status: 'Closed', closing_from: '2019', sort: 'closing_latest' },
            [
                [
                    (p) => p.qterm === 'electrification',
                    projectsReply(5000, [
                        { id: 'P1', closing: '2024-06-30' },
                        { id: 'P2', closing: '2018-12-31' },
                        { id: 'P3', closing: '2021-03-31' },
                    ]),
                ],
                [
                    (p) => p.qterm === '"electricity access" off-grid',
                    projectsReply(2, [
                        { id: 'P4', closing: '2025-12-31' },
                        { id: 'P1', closing: '2024-06-30' },
                    ]),
                ],
            ],
        );
        // A search that reached the scan limit doesn't crowd out the other's records: P4 closes latest.
        expect(ids(output)).toEqual(['P4', 'P1', 'P3']);
        expect(output).toContain(
            'Matching projects, per keyword search before the closing-date filter (separate searches that overlap, so their totals can\'t be added): 5,000 for electrification (the query as typed); 2 for "electricity access" off-grid.\nMerged: the first 300 of each search, newest approval first; 5 fetched, 4 after removing duplicates. In the closing-date window: 3.\nShowing 1–3, latest closing date first (projects without one last).',
        );
        expect(output).toContain(`over the first ${MAX_CLOSING_SCAN} matches of each search only`);
    });

    it('Q4-11: broadens a quoted search that matched nothing in a closing-date search too', async () => {
        scriptHaiku({});
        const { output, requests } = await run({ query: '"solar mini-grid"', closing_to: '2030' }, [
            [(p) => p.qterm === '"solar mini-grid"', projectsReply(0, [])],
            [(p) => p.qterm === 'solar mini-grid', projectsReply(1, [{ id: 'P149239', closing: '2026-12-31' }])],
        ]);
        // The first page of the closing-date scan; each answer holds every match.
        expect(requests.map((p) => [p.qterm, p.os])).toEqual([
            ['"solar mini-grid"', '0'],
            ['solar mini-grid', '0'],
        ]);
        expect(ids(output)).toEqual(['P149239']);
        expect(output).toContain(
            '0 for "solar mini-grid" (the query as typed); 1 for solar mini-grid ("solar mini-grid" without quotes, because it matched nothing).\nMerged: the first 300 of each search, by relevance; 1 fetched, 1 after removing duplicates. In the closing-date window: 1.',
        );
    });

    it('Q1-09: repeats the keyword_variants given instead of making new ones', async () => {
        scriptHaiku({ variants: ['other', 'words'] });
        const { output, requests } = await run(
            { query: 'rural water', keyword_variants: ['rural water', '"rural water"'], offset: 10 },
            [[() => true, 'projects-south-asia-rural-water']],
        );
        expect(requests.map((p) => [p.qterm, p.rows, p.os])).toEqual([
            ['rural water', '20', '0'],
            ['"rural water"', '20', '0'],
        ]);
        expect(output).toContain('pass keyword_variants: ["rural water","\\"rural water\\""]');
        expect(output).toContain(
            'Ran the keyword_variants given, with the query as typed first; no new variants were made.',
        );
    });
});

// Energy sectors as the Projects API v3 facet names them (2026-11-30).
const ENERGY = [
    'FY17 - Other Energy and Extractives',
    'FY17 - Energy Transmission and Distribution',
    'Power',
    'FY17 - Public Administration - Energy and Extractives',
    'FY17 - Renewable Energy Solar',
    'FY17 - Oil and Gas',
    'FY17 - Renewable Energy Biomass',
    'FY17 - Renewable Energy Wind',
    'FY17 - Renewable Energy Geothermal',
    'FY17 - Mining',
    'Energy Networks and Storage',
    '(Historic)Hydro',
    'Renewable energy',
    'FY17 - Renewable Energy Hydro',
    'Public Administration - Energy',
    '(Historic)Distribution and transmission',
    '(Historic)Thermal',
    'FY17 - Non-Renewable Energy Generation',
    'Non-Renewable Energy Generation',
    'Oil and gas',
    'Mining',
    'Other Energy and Extractives',
    '(Historic)Oil and gas',
    '(Historic)Coal',
    '(Historic)Power',
];

describe('search_projects: broad sectors (MCP-161, check 5)', () => {
    const addSectors = (values: string[]) =>
        vocabulary.lists.projects.sectors.values.push(...values.map((value) => ({ value, count: 10 })));

    it('Q3-06, Q4-09: "Energy" is searched as every energy sector, longer than 500 characters, not refused', async () => {
        addSectors([...ENERGY, 'FY17 - Energy Networks and Storage']);
        scriptHaiku({ choose: { Energy: ENERGY } });
        const { result, output, requests } = await run({ sector: 'Energy', status: 'Closed' }, [
            [() => true, 'projects-south-asia-rural-water'],
        ]);
        expect(result.isError).toBeUndefined();
        const sent = requests[0].sector_exact.split('^');
        // Each listed twin right after its own name.
        expect(sent.indexOf('FY17 - Energy Networks and Storage')).toBe(
            sent.indexOf('Energy Networks and Storage') + 1,
        );
        expect(new Set(sent)).toEqual(new Set([...ENERGY, 'FY17 - Energy Networks and Storage']));
        expect(requests[0].sector_exact.length).toBeGreaterThan(500);
        expect(output).toContain(
            "'Energy' is not a World Bank sector; searched the sectors FY17 - Other Energy and Extractives, FY17 - Energy Transmission and Distribution, Power,",
        );
        expect(output).toContain('and 15 more.');
        expect(output).not.toContain('did not fit');
    });

    it('keeps the values that fit in one request and says which were left out', async () => {
        const many = Array.from(
            { length: 60 },
            (_, i) => `Energy sector number ${String(i).padStart(2, '0')} with a long name`,
        );
        addSectors(many);
        scriptHaiku({ choose: { Energy: many } });
        const { result, output, requests } = await run({ sector: 'Energy' }, [
            [() => true, 'projects-south-asia-rural-water'],
        ]);
        expect(result.isError).toBeUndefined();
        const sent = requests[0].sector_exact;
        expect(sent.length).toBeLessThanOrEqual(2000);
        const kept = sent.split('^');
        expect(kept).toEqual(many.slice(0, kept.length));
        expect(output).toContain(
            `${60 - kept.length} of the 60 sectors did not fit in one request (the API takes about 2,000 characters) and were left out: ${many.slice(kept.length).join('; ')}. To include them, call again with a narrower term or name them.`,
        );
    });

    it('summarises many other-taxonomy names in one note', async () => {
        const current = ['Power', 'Mining', 'Oil and gas', 'Renewable energy'];
        addSectors([...current, ...current.map((v) => `FY17 - ${v}`)]);
        scriptHaiku({ choose: { Energy: current } });
        const { output, requests } = await run({ sector: 'Energy' }, [[() => true, 'projects-south-asia-rural-water']]);
        expect(requests[0].sector_exact).toBe(
            'Power^FY17 - Power^Mining^FY17 - Mining^Oil and gas^FY17 - Oil and gas^Renewable energy^FY17 - Renewable energy',
        );
        expect(output).toContain(
            '4 sectors also match their name in the other taxonomy: the Projects API names sectors in two taxonomies (the older one starts "FY17 - "), so both are searched.',
        );
    });
});

describe('search_projects: sector and theme taxonomies (MCP-160)', () => {
    const withBoth = () => {
        vocabulary.lists.projects.sectors.values.push({ value: 'FY17 - Health', count: 2168 });
        vocabulary.lists.projects.themes.values.push(
            { value: 'FY17 - Rural services and infrastructure', count: 10 },
            { value: 'FY17 - Climate change', count: 10 },
        );
    };

    it('searches a sector and a theme under both their names', async () => {
        withBoth();
        const { output, requests } = await run({ sector: 'Health', theme: 'Rural services and infrastructure' }, [
            [() => true, 'projects-south-asia-rural-water'],
        ]);
        expect(requests[0]).toMatchObject({
            sector_exact: 'Health^FY17 - Health',
            theme_exact: 'Rural services and infrastructure^FY17 - Rural services and infrastructure',
        });
        expect(output).toContain('sector: Health or FY17 - Health');
        expect(output).toContain(
            '\'Health\' also matches FY17 - Health: the Projects API names sectors in two taxonomies (the older one starts "FY17 - "), so both are searched.',
        );
    });

    it('adds the current name to an older one, and nothing the vocabulary does not list', async () => {
        withBoth();
        const { requests } = await run({ sector: 'FY17 - Health', theme: 'FY17 - Climate change' }, [
            [() => true, 'projects-south-asia-rural-water'],
        ]);
        expect(requests[0].sector_exact).toBe('FY17 - Health^Health');
        expect(requests[0].theme_exact).toBe('FY17 - Climate change');
        const plain = await run({ sector: 'Roads and highways' }, [[() => true, 'projects-south-asia-rural-water']]);
        expect(plain.requests[0].sector_exact).toBe('Roads and highways');
    });

    it('sends the value as given when the vocabulary cannot be loaded', async () => {
        const { upstream, recorder } = routed([[() => true, 'projects-south-asia-rural-water']]);
        await runSearchProjects(
            { sector: 'Health' },
            {
                upstream,
                vocabulary: () => Promise.reject(new Error('no snapshot')),
            },
        );
        expect(recorder.requests[0].sector_exact).toBe('Health');
    });
});

describe('search_projects: limits and errors', () => {
    it('says when closing dates were checked over the first matches only', async () => {
        const projects = Object.fromEntries(
            ['P1', 'P2'].map((id, i) => [id, { id, project_name: `Project ${id}`, closingdate: `6/30/202${i + 5}` }]),
        );
        const { output } = await run({ sort: 'closing_soonest' }, [
            [() => true, () => json({ total: 5000, projects })],
        ]);
        expect(output).toContain(`over the first ${MAX_CLOSING_SCAN} matches of each search only`);
        expect(ids(output)).toEqual(['P1', 'P2']);
    });

    it('lists projects without a closing date last, and leaves them out of a closing window', async () => {
        const projects = {
            P3: { id: 'P3', project_name: 'No closing date' },
            P4: { id: 'P4', project_name: 'Closing', closingdate: '2027-01-31T00:00:00Z' },
        };
        const sorted = await run({ sort: 'closing_latest' }, [[() => true, () => json({ total: 2, projects })]]);
        expect(ids(sorted.output)).toEqual(['P4', 'P3']);
        expect(sorted.output).toContain('Approved: not given · Closing: not given');
        expect(sorted.output).toContain('World Bank commitment: not given');
        const window = await run({ closing_to: '2030' }, [[() => true, () => json({ total: 2, projects })]]);
        expect(ids(window.output)).toEqual(['P4']);
        const none = await run({ closing_to: '2020' }, [[() => true, () => json({ total: 2, projects })]]);
        expect(none.output).toContain('No projects matched.');
    });

    it('labels pipeline amounts as proposed and never shows grantamt or curr_total_commitment', async () => {
        const projects = {
            P508686: {
                id: 'P508686',
                project_name: 'Pipeline',
                status: 'Pipeline',
                totalamt: '322000000',
                curr_ibrd_commitment: '322000000',
                curr_ida_commitment: '0',
                grantamt: '677000000',
                curr_total_commitment: '999000000',
                curr_project_cost: '0',
                impagency: 'Agency A,Agency B, with a comma,Agency C,Agency D',
            },
        };
        const { output } = await run({ status: 'Pipeline' }, [[() => true, () => json({ total: 1, projects })]]);
        expect(output).toContain('Proposed World Bank financing (not yet approved): US$322 million (IBRD)\n');
        expect(output).not.toMatch(/677|999/);
        expect(output).toContain('Implementing agency: Agency A; Agency B, with a comma; Agency C and 1 more');
    });

    it('refuses an approval window that ends before it starts', async () => {
        const { result, requests } = await run({ approval_from: '2024', approval_to: '2023' }, []);
        expect(result.isError).toBe(true);
        expect(text(result)).toBe('search_projects: approval_from (2024-01-01) is after approval_to (2023-12-31).');
        expect(requests).toHaveLength(0);
    });

    it('turns an upstream failure into a plain error', async () => {
        const { result, requests } = await run({ status: 'Active' }, [[() => true, () => ({ status: 503 })]]);
        expect(requests).toHaveLength(2);
        expect(text(result)).toContain(
            'search_projects could not finish: The World Bank search API (search.worldbank.org) is busy (HTTP 503)',
        );
    });

    it('stays within the budget for long results', async () => {
        const projects = Object.fromEntries(
            Array.from({ length: 50 }, (_, i) => [
                `P${i}`,
                { id: `P${i}`, project_name: 'n'.repeat(2000), impagency: 'a'.repeat(2000) },
            ]),
        );
        const { output } = await run({ limit: 50 }, [[() => true, () => json({ total: 50, projects })]]);
        expect(output.length).toBeLessThanOrEqual(60_000);
        expect(output).toMatch(/Output truncated after \d+ of 50 projects/);
    });
});

describe('search_projects tool', () => {
    it('is read-only and has a short description', () => {
        expect(searchProjects.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
        expect(searchProjects.description.length).toBeLessThanOrEqual(1024);
        expect(searchProjects.description).toContain('commitment (kept separate from total project cost)');
    });

    it('checks inputs with its schema', () => {
        const schema = searchProjects.inputSchema;
        expect(schema.safeParse({ sort: 'newest' }).success).toBe(false);
        expect(schema.safeParse({ closing_from: '30/06/2025' }).success).toBe(false);
        expect(schema.safeParse({ offset: -1 }).success).toBe(false);
    });

    it('runs through its handler with the default transport', async () => {
        sharedCache.clear();
        const fetch = fakeFetch(() => ({
            body: recorded('projects-south-asia-rural-water'),
            headers: { 'content-type': 'application/json' },
        }));
        globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
        try {
            const result = await searchProjects.handler({}, {} as never);
            expect(text(result)).toContain('(P179039)');
            const sent = new URL(String(fetch.mock.calls[0][0]));
            expect(`${sent.hostname}${sent.pathname}`).toBe('search.worldbank.org/api/v3/projects');
        } finally {
            blockNetwork();
            sharedCache.clear();
        }
    });

    it('reports an unexpected error without its details', async () => {
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const result = await runSearchProjects(
            {},
            { upstream: { search: { getJson: () => Promise.reject(new RangeError('x')) } } as never },
        );
        expect(text(result)).toBe(
            'search_projects failed unexpectedly. Try again; if it fails again, simplify the request.',
        );
        error.mockRestore();
    });
});
