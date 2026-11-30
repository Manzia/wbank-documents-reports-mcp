import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import type { ServerContext } from '@modelcontextprotocol/server';
import { getProject, getProjectWith, parseIndicators, MAX_INDICATORS } from '../../../src/tools/get-project';
import { blockNetwork, fixture, json, testUpstream, type Reply, type Route } from '../upstream/fake-fetch';

const ctx = {} as ServerContext;
const text = (reply: { content: unknown[] }): string => (reply.content[0] as { text: string }).text;
const EMPTY_WDS = { total: 0, documents: { facets: {} } };
// Full Projects API v3 records, recorded 2026-11-30 (geo_locations, loan_transactions, milestones and staff fields
// left out).
const RECORDED = ['P117635', 'P125740', 'P176619', 'P176374', 'P508686'];

// Projects: the recorded full records; WDS: the recorded document counts and latest ISR of P117635.
const route =
    (overrides: { projects?: Reply; facets?: Reply; isr?: Reply } = {}): Route =>
    (url) => {
        const p = url.searchParams;
        if (url.pathname.endsWith('/projects')) {
            if (overrides.projects) return overrides.projects;
            const id = p.get('id') ?? '';
            return RECORDED.includes(id)
                ? json(fixture(`projects-full-${id}.json`))
                : json({ total: '0', projects: {}, facets: {} });
        }
        const project = p.get('proid');
        if (p.get('fct')) {
            return (
                overrides.facets ?? json(project === 'P117635' ? fixture('wds-facet-docty-P117635.json') : EMPTY_WDS)
            );
        }
        return overrides.isr ?? json(project === 'P117635' ? fixture('wds-isr-latest-P117635.json') : EMPTY_WDS);
    };

const run = async (projectId: string, overrides: Parameters<typeof route>[0] = {}) => {
    const { upstream, fetch } = testUpstream(route(overrides));
    const result = await getProjectWith({ upstream: () => upstream }).handler({ project_id: projectId }, ctx);
    return { result, out: text(result), urls: fetch.mock.calls.map(([url]) => new URL(String(url))) };
};

const financingOf = (out: string): string[] =>
    out
        .split('## Financing (World Bank commitments are kept separate from co-financing and project cost)\n')[1]
        .split('\n\n')[0]
        .split('\n');

beforeAll(blockNetwork);

describe('get_project', () => {
    it('is read-only and takes only a project ID', () => {
        expect(getProject.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
        expect(getProject.description.length).toBeLessThanOrEqual(1024);
        const schema = getProject.inputSchema;
        expect(schema.safeParse({ project_id: 'P117635' }).success).toBe(true);
        expect(schema.safeParse({ project_id: ' p117635 ' }).success).toBe(true);
        for (const bad of ['117635', 'P1', 'P117635&fl=*', 'https://example.com']) {
            expect(schema.safeParse({ project_id: bad }).success).toBe(false);
        }
    });

    it('asks Projects API v3 for the full record, the document counts by type and the latest disclosed ISR', async () => {
        const { urls } = await run('p117635');
        const projects = urls.find((url) => url.pathname.endsWith('/projects'))!;
        expect(`${projects.hostname}${projects.pathname}`).toBe('search.worldbank.org/api/v3/projects');
        expect(projects.searchParams.get('id')).toBe('P117635');
        expect(projects.searchParams.get('fl')).toBe('*');
        const facets = urls.find((url) => url.searchParams.get('fct'))!.searchParams;
        expect(Object.fromEntries(facets)).toMatchObject({ proid: 'P117635', fct: 'docty_exact', rows: '0' });
        const isr = urls.find((url) => url.searchParams.get('docty_exact'))!.searchParams;
        expect(Object.fromEntries(isr)).toMatchObject({
            proid: 'P117635',
            docty_exact: 'Implementation Status and Results Report',
            srt: 'docdt',
            order: 'desc',
            rows: '1',
        });
    });

    it('returns the identity, key dates and classification of the project', async () => {
        const { result, out } = await run('P117635');
        expect(result.isError).toBeUndefined();
        expect(out).toMatch(/^# Kenya Water Security and Climate Resilience Project \(P117635\)\n/);
        expect(out).toContain(
            'Source: World Bank Projects API record (read live). Project page: https://projects.worldbank.org/en/projects-operations/project-detail/P117635',
        );
        expect(out).toContain('- Status: Closed');
        expect(out).toContain('- Country: Kenya\n- Region: Eastern and Southern Africa\n- Borrower: Republic of Kenya');
        expect(out).toContain(
            '- Implementing agency: Ministry of Water, Sanitation and Irrigation; The National Land Commission',
        );
        expect(out).toContain('- Project development objective (PDO): (a) increase access to irrigation water');
        expect(out).toContain('- Board approval: 2013-06-18 (FY2013)');
        expect(out).toContain('- Effectiveness: 2013-10-24');
        expect(out).toContain('- Closing (current): 2025-05-31');
        expect(out).toContain(
            '- Sectors: FY17 - Public Administration - Water, Sanitation and Waste Management (40%); FY17 - Other Water Supply, Sanitation and Waste Management (25%); FY17 - Irrigation and Drainage (20%); FY17 - Water Supply (10%); FY17 - Agricultural markets, commercialization and agri-business (5%)',
        );
        expect(out).toContain(
            '- Themes: FY17 - Environment and Natural Resource Management (FY17 - Climate change; FY17 - Water Resource Management)',
        );
        // Staff names and contacts in the record are not part of the profile.
        expect(out).not.toMatch(/@/);
    });

    it('shows v3 closing dates and commitments, not the old v2 copies (P170132-style record)', async () => {
        const record = {
            id: 'P170132',
            project_name: 'Rural Electrification Project',
            status: 'Active',
            closingdate: '2027-06-30',
            totalamt: '41700000',
            curr_ibrd_commitment: '0',
            curr_ida_commitment: '41700000',
            curr_total_commitment: '41700000',
            curr_project_cost: '31700000',
            financers: [
                {
                    fincrname: 'IDA Grant',
                    fincr_usd_amt: '41700000',
                    projectfinancialtype: 'World Bank Group',
                },
            ],
        };
        const { out } = await run('P170132', { projects: json({ total: '1', projects: { P170132: record } }) });
        expect(out).toContain('- Closing (current): 2027-06-30');
        expect(financingOf(out)).toEqual([
            '- World Bank commitment (IBRD/IDA, current): US$41.70 million (IDA US$41.70 million)',
            '- World Bank financing by source: IDA Grant US$41.70 million',
            '- Total project cost (all sources; not a World Bank commitment): US$31.70 million',
        ]);
    });

    it('keeps the World Bank commitment apart from co-financing and trust funds (P176619, Q3-02)', async () => {
        const { out } = await run('P176619');
        expect(financingOf(out)).toEqual([
            '- World Bank commitment (IBRD/IDA, current): US$200.00 million (IBRD US$200.00 million)',
            '- World Bank financing by source: International Bank for Reconstruction and Development US$200.00 million',
            "- Co-financing and trust funds (other financiers' money, not World Bank commitments): Concessional Financing Facility (trust funds) US$50.00 million; FRANCE: French Agency for Development (bilateral agency) US$50.00 million; together US$100.00 million",
            '- Total project cost (all sources; not a World Bank commitment): US$300.00 million',
        ]);
        expect(out).not.toMatch(/grant commitment/i);
        expect(out).toContain('- Environmental and social risk rating: Substantial');
    });

    it('never adds a co-financier to the World Bank commitment (P176374, Q4-09)', async () => {
        const { out } = await run('P176374');
        expect(financingOf(out)).toEqual([
            '- World Bank commitment (IBRD/IDA, current): US$500.00 million (IDA US$500.00 million)',
            '- World Bank financing by source: IDA Credit US$500.00 million',
            "- Co-financing and trust funds (other financiers' money, not World Bank commitments): International Fund for Agriculture Development (multilateral agency) US$43.00 million",
            '- Borrower and local contributions: Borrower/Recipient US$800.00 million',
            '- Total project cost (all sources; not a World Bank commitment): US$1,343.00 million',
        ]);
        expect(out).not.toContain('543');
    });

    it('labels a pipeline project’s amounts as proposed', async () => {
        const { out } = await run('P508686');
        expect(financingOf(out)[0]).toBe(
            '- Proposed World Bank financing (IBRD/IDA; the project is in the pipeline, not yet approved): US$322.00 million (IBRD US$322.00 million)',
        );
        expect(out).toContain('- Status: Pipeline');
    });

    it('labels implementation status as coming from the latest ISR, with its date', async () => {
        const { out } = await run('P117635');
        expect(out).toContain('## Performance (implementation status from the latest ISR)');
        expect(out).toContain(
            'ISR ratings as recorded in the Projects API, from the ISR dated 2025-05-30 (the latest ISR ratings the Projects API holds):',
        );
        expect(out).toContain('- Overall Implementation Progress (IP): Moderately Satisfactory');
        expect(out).toContain('- Counterpart Funding: Moderately Unsatisfactory');
        expect(out).toContain(
            '- Latest disclosed ISR in Documents & Reports: "Disclosable Version of the ISR - Kenya Water Security and Climate Resilience Project - P117635 - Sequence No : 26", dated 2025-05-30 (document ID 40017824, report ISR04454)',
        );
        // The ratings are from that same ISR.
        expect(out).not.toContain('That ISR is newer');
    });

    it('points to a disclosed ISR newer than the ratings, and shows each value of a repeated rating', async () => {
        const older = await run('P125740', { isr: json(fixture('wds-isr-latest-P117635.json')) });
        expect(older.out).toContain('from the ISR dated 2016-10-28');
        expect(older.out).toContain(
            '- That ISR is newer than the ratings above: read it with read_document (document_id 40017824) for its ratings.',
        );
        const repeated = await run('P176619');
        expect(repeated.out).toContain(
            '- Overall Implementation Progress (IP): Moderately Satisfactory / Moderately Unsatisfactory (the record gives both values for this ISR)',
        );
        expect(repeated.out).toContain('- Procurement: Moderately Satisfactory\n');
    });

    it('lists results indicators, PDO indicators first, with baseline, latest value and target', async () => {
        const { out } = await run('P117635');
        expect(out).toContain(
            'Results indicators as the Projects API holds them (latest values dated up to 2021-05-20):',
        );
        expect(out).toContain(
            '- PDO indicator: Direct project beneficiaries: baseline 0 (2013-10-01); latest 54,000 (2021-04-29); target 0',
        );
        expect(out).toContain(
            '- PDO indicator (breakdown): Mombasa water distribution: baseline 0 (2013-10-01); latest 22,200 (2021-04-29); target 0',
        );
        expect(out).toContain(
            '- Intermediate: Project M&E Established and Operational: baseline NA (2013-10-01); latest M&E System partially established (2021-04-29); target Not Established',
        );
        expect(out.indexOf('- PDO indicator')).toBeLessThan(out.indexOf('- Intermediate:'));
    });

    it('counts the public documents by type as matching document records', async () => {
        const { out } = await run('P117635');
        expect(out).toContain(
            '- 129 public document records in Documents & Reports for P117635. Matching document records by type: Procurement Plan 40; Implementation Status and Results Report 27; Auditing Document 14;',
        );
        expect(out).toMatch(/Next steps: search_documents with project_id P117635/);
    });

    it('shows the latest IEG ratings where they exist, and says when there is no disclosed ISR', async () => {
        const { out } = await run('P125740');
        expect(out).toContain(
            '- IEG evaluation (evaluation type ES, 2017-06-23): outcome Moderately Unsatisfactory; Bank performance Unsatisfactory; quality of supervision Unsatisfactory; Borrower performance Moderately Unsatisfactory; government performance Moderately Satisfactory; implementing agency performance Moderately Unsatisfactory; ICR quality Substantial; M&E quality Modest; risk to development outcome Modest',
        );
        expect(out).toContain('- No disclosed ISR for this project in Documents & Reports.');
        expect(out).toContain(
            '- 0 public document records in Documents & Reports for P125740. Matching document records by type: none.',
        );
        expect(out).toContain('- Total project cost (all sources; not a World Bank commitment): US$2,721.80 million');
        const kenya = await run('P117635');
        expect(kenya.out).toContain(
            '- IEG evaluation (evaluation type ES, 2026-05-15): outcome Moderately Satisfactory;',
        );
        const later = {
            id: 'P100003',
            project_name: 'Two evaluations',
            ieg_ratings: [
                { evaldate: '2019-01-01', outcome: 'Satisfactory' },
                { evaldate: '2021-01-01', outcome: 'MODERATELY UNSATISFACTORY' },
                { evaldate: '2022-01-01', outcome: null },
            ],
        };
        const both = await run('P100003', { projects: json({ total: '1', projects: { P100003: later } }) });
        expect(both.out).toContain('- IEG evaluation (2021-01-01): outcome Moderately Unsatisfactory');
    });

    it('still returns the profile when the document searches fail, and says what is missing', async () => {
        const busy: Reply = { status: 503 };
        const { result, out } = await run('P117635', { facets: busy, isr: busy });
        expect(result.isError).toBeUndefined();
        expect(out).toContain('## Identity');
        expect(out).not.toContain('## Documents');
        expect(out).toContain(
            'Note: Document counts are unavailable: The World Bank search API (search.worldbank.org) is busy (HTTP 503)',
        );
        expect(out).toContain('Note: The latest disclosed ISR could not be looked up:');
        expect(out).not.toContain('No disclosed ISR for this project');
    });

    it('says plainly when there is no such project', async () => {
        const { result, out } = await run('P000001');
        expect(result.isError).toBe(true);
        expect(out).toBe(
            'No World Bank project with ID P000001 was found in the Projects API. Check the ID, or find the project with search_projects.',
        );
    });

    it('turns a Projects API failure into a plain message', async () => {
        const { result, out } = await run('P117635', { projects: { status: 403 } });
        expect(result.isError).toBe(true);
        expect(out).toBe(
            'The World Bank search API (search.worldbank.org) refused the request (HTTP 403). Its access rules may have changed.',
        );
    });

    it('logs an unexpected failure and returns a generic message', async () => {
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const tool = getProjectWith({
            upstream: () => {
                throw new Error('boom');
            },
        });
        const result = await tool.handler({ project_id: 'P117635' }, ctx);
        expect(text(result)).toBe('get_project failed unexpectedly. Try again shortly.');
        expect(JSON.parse(String(error.mock.calls[0][0]))).toEqual({ message: 'get_project failed', error: 'boom' });
        error.mockRestore();
    });

    it('reports a record with few fields without inventing any', async () => {
        const sparse = { total: '1', projects: { P100001: { id: 'P100001', project_name: 'Sparse Project' } } };
        const { out } = await run('P100001', { projects: json(sparse) });
        expect(out).toContain('# Sparse Project (P100001)');
        expect(out).toContain('## Identity\n- Not in the Projects API record.');
        expect(out).toContain('- Effectiveness: not in the Projects API record');
        expect(out).toContain(
            '## Financing (World Bank commitments are kept separate from co-financing and project cost)\n- Not in the Projects API record.',
        );
        expect(out).toContain('- No ISR ratings in the Projects API record.');
        expect(out).toContain('- No IEG ratings in the record');
        expect(out).toContain('- No results indicators in the Projects API record.');
    });

    it('falls back to the plain sector and theme lists, and names other World Bank Group financing', async () => {
        const record = {
            id: 'P100004',
            project_name: 'Fallbacks',
            mjsector_exact: ['Health', 'Health', 'Social Protection'],
            themev2_level1_exact: ['Human Development', 'Human Development'],
            esrc_ovrl_risk_rate: 'X',
            financers: [
                { fincrname: 'International Finance Corporation (IFC)', projectfinancialtype: 'World Bank Group' },
            ],
        };
        const { out } = await run('P100004', { projects: json({ total: '1', projects: { P100004: record } }) });
        expect(out).toContain('- Sectors: Health; Social Protection');
        expect(out).toContain('- Themes: Human Development');
        expect(out).toContain('- Environmental and social risk rating: X');
        expect(out).toContain(
            '- Other World Bank Group financing (not IBRD/IDA): International Finance Corporation (IFC) (world bank group) amount not given',
        );
    });
});

describe('parseIndicators', () => {
    it('reads names, types and values, and skips unnamed or empty entries', () => {
        expect(parseIndicators(undefined)).toEqual([]);
        expect(
            parseIndicators([
                {
                    Name: 'Roads rehabilitated',
                    Type: 'PDO Indicator',
                    Subtype: null,
                    Baseline: { Value: '0.00', Date: '2020-01-01T00:00:00Z' },
                    Current: { Value: '12.50', Date: '2024-06-30T00:00:00Z' },
                    Target: { Value: null, Date: null },
                },
                { Name: '', Type: 'PDO Indicator' },
                'junk',
            ]),
        ).toEqual([
            {
                name: 'Roads rehabilitated',
                type: 'PDO Indicator',
                subtype: null,
                baseline: { value: '0.00', date: '2020-01-01' },
                latest: { value: '12.50', date: '2024-06-30' },
                target: undefined,
            },
        ]);
    });

    it('puts PDO and GEO indicators first and caps the list', async () => {
        const indicators = [
            ...Array.from({ length: MAX_INDICATORS + 2 }, (_, i) => ({
                Name: `Indicator ${i}`,
                Type: 'Intermediate Results Indicator',
                Target: { Value: String(i) },
            })),
            { Name: 'Global benefit', Type: 'GEO Indicator', Subtype: 'Supplemental', Current: { Value: 'Yes' } },
            { Name: 'No values', Type: 'PDO Indicator' },
        ];
        const many = { id: 'P100002', project_name: 'Many', indicators };
        const { out } = await run('P100002', { projects: json({ total: '1', projects: { P100002: many } }) });
        expect(out).toContain(
            'Results indicators as the Projects API holds them:\n- GEO indicator (supplemental): Global benefit: latest Yes\n- PDO indicator: No values: no values\n- Intermediate: Indicator 0: target 0',
        );
        expect(out).toContain(`- (${MAX_INDICATORS + 4 - MAX_INDICATORS} more indicators left out)`);
    });
});
