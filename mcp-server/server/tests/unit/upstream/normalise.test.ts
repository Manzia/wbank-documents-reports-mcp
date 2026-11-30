import { describe, expect, it } from '@jest/globals';
import { UpstreamError } from '../../../src/upstream/errors';
import {
    amount,
    normaliseDate,
    normaliseDocument,
    normaliseFacets,
    normaliseProject,
    parseProjectsResponse,
    parseWdsResponse,
    projectFinancing,
    projectPage,
} from '../../../src/upstream/normalise';
import { fixture } from './fake-fetch';

const load = (name: string): unknown => JSON.parse(fixture(name));

describe('WDS records', () => {
    it('become the provenance shape and keep every returned field', () => {
        const parsed = parseWdsResponse(load('wds-proid-P117635.json'));
        expect(parsed.total).toBe(129);
        expect(parsed.records).toHaveLength(2);
        const [first, second] = parsed.records;
        expect(first).toEqual({
            source: 'wds',
            documentId: '40103324',
            projectId: 'P117635',
            reportNumber: 'ICRR0024889',
            title: 'Kenya - KE Enhancing Wat Security   Climate Res',
            documentDate: '2026-05-15',
            disclosureDate: '2026-05-15',
            documentType: 'Implementation Completion Report Review',
            recordUrl: 'https://documents.worldbank.org/curated/en/099051526122584470',
            fileUrl:
                'https://documents.worldbank.org/curated/en/099051526122584470/pdf/P117635-9bf7728d-7c1c-44c3-ba0a-c460082a1291.pdf',
            fields: expect.objectContaining({
                count: 'Kenya',
                majdocty: 'Project Documents',
                EnvironmentalCategory: 'A',
            }),
        });
        expect(Object.keys(first.fields)).toHaveLength(35);
        expect(second.documentType).toBe('Auditing Document');
        expect(parsed.facets).toEqual({});
    });

    it('keep the API order of records', () => {
        const ids = parseWdsResponse(load('wds-proid-P117635.json')).records.map((r) => r.documentId);
        expect(ids).toEqual(['40103324', '40084009']);
    });

    it('fall back for a missing title and leave out unusable links', () => {
        expect(normaliseDocument({ id: 7, docna: { 0: { docna: 'From docna' } }, url: 'ftp://x' })).toMatchObject({
            documentId: '7',
            title: 'From docna',
            recordUrl: null,
            fileUrl: null,
            documentType: null,
        });
        expect(normaliseDocument({ id: '8', repnb: 'ICR123', url: 'not a url' }).title).toBe('ICR123');
        expect(normaliseDocument({ id: '9', display_title: '  ' }).title).toBe('Document 9');
    });
});

describe('Projects records', () => {
    it('become the same provenance shape, with approval and closing dates', () => {
        const parsed = parseProjectsResponse(load('projects-id-P117635.json'));
        expect(parsed.total).toBe(1);
        expect(parsed.records[0]).toEqual({
            source: 'projects',
            documentId: null,
            projectId: 'P117635',
            reportNumber: null,
            title: 'Kenya Water Security and Climate Resilience Project',
            documentDate: null,
            disclosureDate: null,
            documentType: null,
            recordUrl: 'https://projects.worldbank.org/en/projects-operations/project-detail/P117635',
            fileUrl: null,
            approvalDate: '2013-06-18',
            closingDate: '2025-05-31',
            fields: expect.objectContaining({ totalamt: '111320000', curr_ida_commitment: '111320000' }),
        });
        expect(normaliseProject({ proj_id: 'P1' }).title).toBe('Project P1');
    });

    it('get a project page built only from a valid project ID', () => {
        expect(projectPage('P504400')).toBe(
            'https://projects.worldbank.org/en/projects-operations/project-detail/P504400',
        );
        for (const id of [null, 'P1', 'P504400/../x', 'https://example.com']) expect(projectPage(id)).toBeNull();
        expect(normaliseProject({ id: 'X1', url: 'https://example.com' }).recordUrl).toBeNull();
    });
});

describe('project amounts (MCP-160)', () => {
    const full = (id: string) => (load(`projects-full-${id}.json`) as { projects: Record<string, never> }).projects[id];

    it('keep the World Bank commitment apart from co-financing, trust funds and cost (P176619, Q3-02)', () => {
        const plan = projectFinancing(full('P176619'));
        expect(plan).toMatchObject({ bank: 200e6, ibrd: 200e6, ida: 0, cofinancing: 100e6, cost: 300e6 });
        expect(plan.financiers).toEqual([
            { name: 'Concessional Financing Facility', type: 'Trust Funds', kind: 'cofinancing', amount: 50e6 },
            {
                name: 'FRANCE: French Agency for Development',
                type: 'Bilateral Agency',
                kind: 'cofinancing',
                amount: 50e6,
            },
            {
                name: 'International Bank for Reconstruction and Development',
                type: 'World Bank Group',
                kind: 'bank',
                amount: 200e6,
            },
        ]);
    });

    it('never count grantamt or curr_total_commitment as World Bank money (P176374, Q4-09)', () => {
        const record = full('P176374') as Record<string, string>;
        expect(record).toMatchObject({ grantamt: '43000000', curr_total_commitment: '543000000' });
        const plan = projectFinancing(record);
        expect(plan).toMatchObject({ bank: 500e6, ida: 500e6, cofinancing: 43e6, proposed: false });
        expect(plan.financiers.map((f) => [f.name, f.kind])).toEqual([
            ['Borrower/Recipient', 'borrower'],
            ['IDA Credit', 'bank'],
            ['International Fund for Agriculture Development', 'cofinancing'],
        ]);
    });

    it('mark a pipeline project as proposed, and fall back to totalamt', () => {
        expect(projectFinancing(full('P508686'))).toMatchObject({ bank: 322e6, proposed: true });
        expect(projectFinancing({ totalamt: '1,500,000', status: 'Active' })).toMatchObject({
            bank: 1.5e6,
            ibrd: null,
            cofinancing: null,
            cost: null,
        });
        const group = projectFinancing({
            financers: [
                { fincrname: 'International Finance Corporation (IFC)', projectfinancialtype: 'World Bank Group' },
                { fincrname: 'IDA Grant', projectfinancialtype: 'World Bank Group', fincr_usd_amt: '5' },
                { fincrname: '', projectfinancialtype: 'Trust Funds' },
                'junk',
            ],
        });
        expect(group.financiers).toEqual([
            { name: 'International Finance Corporation (IFC)', type: 'World Bank Group', kind: 'group', amount: null },
            { name: 'IDA Grant', type: 'World Bank Group', kind: 'bank', amount: 5 },
        ]);
        expect(group).toMatchObject({ bank: null, cofinancing: null });
        expect(amount('-3')).toBeNull();
        expect(amount(['7'])).toBe(7);
    });
});

describe('facets', () => {
    it('are read from both APIs, with string counts as numbers', () => {
        const wds = parseWdsResponse(load('wds-facet-admreg.json'));
        expect(wds.total).toBe(623825);
        expect(wds.records).toHaveLength(1);
        expect(wds.facets.admreg_exact).toHaveLength(10);
        expect(wds.facets.admreg_exact[0]).toEqual({ name: 'Eastern and Southern Africa', count: 92842 });
        const projects = parseProjectsResponse(load('projects-facet-status.json'));
        expect(projects.records).toEqual([]);
        expect(projects.facets.status_exact).toEqual([
            { name: 'Closed', count: 18333 },
            { name: 'Dropped', count: 6911 },
            { name: 'Active', count: 2658 },
            { name: 'Pipeline', count: 373 },
        ]);
        expect(parseProjectsResponse(load('projects-facet-regionname.json')).facets.regionname_exact).toHaveLength(9);
    });

    it('skip unnamed values and malformed entries', () => {
        expect(
            normaliseFacets({ a: { 0: { name: '', count: 3 }, 1: { name: 'x', count: 'n/a' }, 2: 'junk' }, b: 5 }),
        ).toEqual({
            a: [{ name: 'x', count: 0 }],
        });
        expect(normaliseFacets(null)).toEqual({});
    });
});

describe('dates', () => {
    it.each([
        ['2026-05-15T04:00:00Z', '2026-05-15'],
        ['5/31/2025 12:00:00 AM', '2025-05-31'],
        ['12/1/2030', '2030-12-01'],
        [['2013-06-18T00:00:00Z'], '2013-06-18'],
        ['0001-01-01T00:00:00Z', null],
        ['1900-01-01T05:00:00Z', null],
        ['', null],
        [undefined, null],
        ['soon', null],
    ])('%p → %p', (input, output) => {
        expect(normaliseDate(input)).toBe(output);
    });
});

describe('unreadable responses', () => {
    it.each([null, [], { total: 1 }, { documents: 'x' }])('are refused: %p', (body) => {
        expect(() => parseWdsResponse(body)).toThrow(UpstreamError);
        expect(() => parseProjectsResponse(body)).toThrow(UpstreamError);
    });
});
