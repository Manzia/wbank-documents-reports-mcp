import type { CallToolResult, ServerContext } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { projectFinancing, type ProjectRecord } from '../upstream/normalise';
import { MAX_OFFSET, type ParamValue, type QueryParams } from '../upstream/params';
import { searchProjects as searchProjectsApi, type SearchResult } from '../upstream/search';
import { openUpstream } from '../upstream/transport';
import type { Vocabulary } from '../vocabulary/format';
import { loadVocabulary } from '../vocabulary/load';
import {
    DATE_INPUT,
    DEFAULT_LIMIT,
    KEYWORD_VARIANTS_INPUT,
    MAX_LIMIT,
    MAX_TERMS,
    addWithinBudget,
    countLine,
    dateWindow,
    echoLine,
    failure,
    fitFilters,
    field,
    joinParts,
    keywordSearches,
    nextPageLine,
    notifyProgress,
    number,
    recordKey,
    repeatLine,
    resolveInputs,
    runVariants,
    searchMerged,
    type Merged,
    type Run,
    type SearchDeps,
} from './search-documents';
import { READ_ONLY_ANNOTATIONS, defineTool } from './types';

// The Projects API doesn't filter or sort by closing date correctly (MCP-102 F5), so the tool does both over
// the first matches, up to this many.
export const MAX_CLOSING_SCAN = 300;

// Projects API v3 fields. v3 always adds proj_id and project_abstract; it has no lending instrument or link.
const FIELDS = [
    'id',
    'project_name',
    'countryshortname',
    'regionname',
    'status',
    'boardapprovaldate',
    'closingdate',
    'totalamt',
    'curr_ibrd_commitment',
    'curr_ida_commitment',
    'financers',
    'curr_project_cost',
    'impagency',
].join(',');

// The Projects API names sectors and themes in two taxonomies: projects classified under the older one carry
// "FY17 - " names (sector_exact "FY17 - Health": 2,168 projects; "Health": 195; MCP-160). A sector or theme
// filter also matches its name in the other taxonomy when the vocabulary lists it.
export const OLDER_TAXONOMY = 'FY17 - ';
const TAXONOMY_LISTS = { sector_exact: 'sectors', theme_exact: 'themes' } as const;

const SORTS = ['relevance', 'approval_newest', 'approval_oldest', 'closing_soonest', 'closing_latest'] as const;
type Sort = (typeof SORTS)[number];

const inputSchema = z.object({
    query: z
        .string()
        .max(500)
        .optional()
        .describe('Sector or topic keywords, e.g. "rural water supply"; quote exact phrases.'),
    countries: z
        .array(z.string().max(200))
        .max(MAX_TERMS)
        .optional()
        .describe('Plain country names, e.g. ["Peru", "Bolivia"] (any of them).'),
    region: z.string().max(200).optional().describe('e.g. "South Asia", "Latin America and Caribbean".'),
    status: z.string().max(50).optional().describe('Active, Closed, Pipeline or Dropped.'),
    sector: z.string().max(200).optional().describe('e.g. "Health", "Irrigation and Drainage".'),
    theme: z.string().max(200).optional().describe('e.g. "Climate change", "Urban and Rural Development".'),
    approval_from: DATE_INPUT.optional(),
    approval_to: DATE_INPUT.optional(),
    closing_from: DATE_INPUT.optional(),
    closing_to: DATE_INPUT.optional(),
    keyword_variants: KEYWORD_VARIANTS_INPUT,
    sort: z
        .enum(SORTS)
        .optional()
        .describe('Default: relevance with a query, else approval_newest. closing_soonest for "approaching closing".'),
    limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`Default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}.`),
    offset: z.number().int().min(0).max(MAX_OFFSET).optional().describe('Skip this many results, for the next page.'),
});

export type SearchProjectsInput = z.infer<typeof inputSchema>;

const byDate =
    (key: 'approvalDate' | 'closingDate', direction: 'asc' | 'desc') =>
    (a: ProjectRecord, b: ProjectRecord): number => {
        // Undated projects go last either way.
        const x = a[key] ?? (direction === 'asc' ? '9999' : '0000');
        const y = b[key] ?? (direction === 'asc' ? '9999' : '0000');
        return direction === 'asc' ? x.localeCompare(y) : y.localeCompare(x);
    };

// 174940000 → "US$174.9 million"; Projects API v3 amounts are in US$.
const usd = (value: number | null): string | undefined => {
    if (value === null) return undefined;
    if (value === 0) return 'US$0';
    if (value >= 1e9) return `US$${(value / 1e9).toFixed(2)} billion`;
    return `US$${(value / 1e6).toFixed(value >= 1e8 ? 0 : 1)} million`;
};

const financing = (f: Readonly<Record<string, unknown>>): string => {
    const plan = projectFinancing(f);
    const sources = [plan.ibrd && 'IBRD', plan.ida && 'IDA'].filter(Boolean).join(' and ');
    const bank = usd(plan.bank);
    const label = plan.proposed ? 'Proposed World Bank financing (not yet approved)' : 'World Bank commitment';
    const cost = usd(plan.cost);
    return joinParts([
        bank ? `${label}: ${bank}${sources ? ` (${sources})` : ''}` : `${label}: not given`,
        plan.cofinancing !== null &&
            plan.cofinancing > 0 &&
            `co-financing and trust funds ${usd(plan.cofinancing)} (other financiers, not World Bank)`,
        cost && cost !== 'US$0' && `total project cost ${cost} (a cost, not a commitment)`,
    ]);
};

// Adds the other taxonomy's name of each sector and theme filter value, where the vocabulary lists it.
const withOtherTaxonomy = async (
    filters: Record<string, string[]>,
    deps: SearchDeps,
): Promise<{ filters: Record<string, string[]>; notes: string[] }> => {
    const wanted = Object.keys(TAXONOMY_LISTS).filter((parameter) => filters[parameter]?.length);
    if (!wanted.length) return { filters, notes: [] };
    let vocabulary: Vocabulary;
    try {
        vocabulary = await (deps.vocabulary ?? loadVocabulary)();
    } catch {
        return { filters, notes: [] };
    }
    const out = { ...filters };
    const notes: string[] = [];
    for (const parameter of wanted as (keyof typeof TAXONOMY_LISTS)[]) {
        const list = TAXONOMY_LISTS[parameter];
        const listed = new Set(vocabulary.lists.projects[list].values.map((v) => v.value));
        const given = new Set(filters[parameter]);
        // Each other name right after its own, so a filter cut to fit (fitFilters) loses whole pairs.
        const values: string[] = [];
        const twins: [string, string][] = [];
        for (const value of filters[parameter]) {
            if (!values.includes(value)) values.push(value);
            const other = value.startsWith(OLDER_TAXONOMY)
                ? value.slice(OLDER_TAXONOMY.length)
                : `${OLDER_TAXONOMY}${value}`;
            if (!listed.has(other) || given.has(other) || values.includes(other)) continue;
            values.push(other);
            twins.push([value, other]);
        }
        const why = `the Projects API names ${list} in two taxonomies (the older one starts "${OLDER_TAXONOMY}"), so both are searched.`;
        if (twins.length > 3) {
            notes.push(`${twins.length} ${list} also match their name in the other taxonomy: ${why}`);
        } else {
            for (const [value, other] of twins) notes.push(`'${value}' also matches ${other}: ${why}`);
        }
        out[parameter] = values;
    }
    return { filters: out, notes };
};

// v3 joins several agencies with a bare comma ("A,B"); a comma inside a name is followed by a space.
const agenciesOf = (raw: unknown, max = 3): string | undefined => {
    const names = (field(raw) ?? '').split(/,(?=\S)/).filter(Boolean);
    if (!names.length) return undefined;
    return names.length > max ? `${names.slice(0, max).join('; ')} and ${names.length - max} more` : names.join('; ');
};

const renderProject = (record: ProjectRecord, index: number): string => {
    const f = record.fields;
    const agencies = agenciesOf(f.impagency);
    return [
        `${index}. ${record.title} (${record.projectId ?? 'no ID'})`,
        `   ${joinParts([
            field(f.countryshortname) && `Country: ${field(f.countryshortname)}`,
            field(f.regionname) && `Region: ${field(f.regionname)}`,
            field(f.status) && `Status: ${field(f.status)}`,
        ])}`,
        `   ${joinParts([`Approved: ${record.approvalDate ?? 'not given'}`, `Closing: ${record.closingDate ?? 'not given'}`])}`,
        `   ${financing(f)}`,
        agencies ? `   Implementing agency: ${agencies}` : '',
        `   Record: ${record.recordUrl ?? 'none listed'}`,
    ]
        .filter((line) => line.trim())
        .join('\n');
};

// Closing-date filter and sort, in code over the first MAX_CLOSING_SCAN matches of each keyword variant.
const closingSearch = async (
    search: (params: QueryParams) => Promise<SearchResult<ProjectRecord>>,
    base: Record<string, ParamValue>,
    qterms: (string | undefined)[],
    window: { from?: string; to?: string },
    sort: Sort,
    page: { offset: number; limit: number },
): Promise<Merged<ProjectRecord> & { scanned: boolean; inWindow?: number }> => {
    const runs: Run<ProjectRecord>[] = await runVariants(qterms, (qterm) =>
        search({ ...base, qterm, rows: MAX_CLOSING_SCAN, os: 0 }),
    );
    const seen = new Set<string>();
    const unique = runs
        .flatMap((run) => run.result.records)
        .filter((record) => {
            const key = recordKey(record);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    const matching = unique.filter((record) => {
        const closing = record.closingDate;
        if (window.from && (!closing || closing < window.from)) return false;
        if (window.to && (!closing || closing > window.to)) return false;
        return true;
    });
    if (sort === 'closing_soonest' || sort === 'closing_latest') {
        matching.sort(byDate('closingDate', sort === 'closing_soonest' ? 'asc' : 'desc'));
    }
    return {
        runs,
        records: matching.slice(page.offset, page.offset + page.limit),
        more: matching.length > page.offset + page.limit,
        scanned: runs.some((run) => run.result.total > run.result.records.length),
        ...(runs.length > 1
            ? {
                  depth: MAX_CLOSING_SCAN,
                  fetched: runs.reduce((n, run) => n + run.result.records.length, 0),
                  unique: unique.length,
              }
            : {}),
        inWindow: matching.length,
    };
};

const NEXT_STEPS = [
    'Next steps:',
    '- For a project profile (objective, financing, ISR and IEG ratings), call get_project with its project ID.',
    "- For a project's documents (PAD, ISRs, ICR), call search_documents with its project_id (group_by_stage for an overview).",
    '- To change "those results", call again with the same inputs and change one (a filter, sort or offset).',
    '- For multi-step research such as comparable operations, call retrieve_skill first.',
];

const SORT_LABELS: Record<Sort, string> = {
    relevance: 'relevance (not date order)',
    approval_newest: 'newest approval first',
    approval_oldest: 'oldest approval first',
    closing_soonest: 'soonest closing date first (projects without one last)',
    closing_latest: 'latest closing date first (projects without one last)',
};

export const runSearchProjects = async (
    input: SearchProjectsInput,
    deps: SearchDeps = {},
    ctx?: ServerContext,
): Promise<CallToolResult> => {
    try {
        const approval = dateWindow(input.approval_from, input.approval_to, ['approval_from', 'approval_to']);
        const closing = dateWindow(input.closing_from, input.closing_to, ['closing_from', 'closing_to']);
        const resolved = await resolveInputs(
            [
                {
                    input: 'countries',
                    terms: input.countries ?? [],
                    target: { api: 'projects', lists: ['countries', 'regions'] },
                },
                {
                    input: 'region',
                    terms: input.region ? [input.region] : [],
                    target: { api: 'projects', lists: ['regions', 'countries'] },
                },
                {
                    input: 'status',
                    terms: input.status ? [input.status] : [],
                    target: { api: 'projects', lists: ['statuses'] },
                },
                {
                    input: 'sector',
                    terms: input.sector ? [input.sector] : [],
                    target: { api: 'projects', lists: ['sectors'] },
                },
                {
                    input: 'theme',
                    terms: input.theme ? [input.theme] : [],
                    target: { api: 'projects', lists: ['themes'] },
                },
            ],
            deps,
        );
        const taxonomy = await withOtherTaxonomy(resolved.filters, deps);
        resolved.filters = taxonomy.filters;
        resolved.interpretedAs.push(...taxonomy.notes);
        resolved.filters = fitFilters(resolved.filters, resolved.interpretedAs);
        const keywords = await keywordSearches(input.query, resolved.freeText, deps, {
            given: input.keyword_variants,
        });
        const hasKeywords = keywords.qterms.some(Boolean);
        const sort: Sort = input.sort ?? (hasKeywords ? 'relevance' : 'approval_newest');
        const offset = input.offset ?? 0;
        const limit = input.limit ?? DEFAULT_LIMIT;
        const upstream = deps.upstream ?? openUpstream();
        const inCode = Boolean(closing.from || closing.to || sort.startsWith('closing'));
        const approvalSort = sort.startsWith('approval') || (inCode && sort !== 'relevance');
        const base: Record<string, ParamValue> = {
            fl: FIELDS,
            ...resolved.filters,
            strdate: approval.from,
            enddate: approval.to,
            ...(approvalSort ? { srt: 'boardapprovaldate', order: sort === 'approval_oldest' ? 'asc' : 'desc' } : {}),
        };
        if (keywords.qterms.length > 1) {
            await notifyProgress(ctx, 0, `searching ${keywords.qterms.length} keyword variants`);
        }
        const search = (params: QueryParams) => searchProjectsApi(upstream, params);
        const merged = inCode
            ? await closingSearch(search, base, keywords.qterms, closing, sort, { offset, limit })
            : {
                  ...(await searchMerged(search, base, keywords.qterms, {
                      offset,
                      limit,
                      order:
                          sort === 'relevance'
                              ? 'rank'
                              : byDate('approvalDate', sort === 'approval_oldest' ? 'asc' : 'desc'),
                  })),
                  scanned: false,
              };

        const filters = [
            resolved.filters.countryshortname_exact &&
                `country: ${resolved.filters.countryshortname_exact.join(' or ')}`,
            resolved.filters.regionname_exact && `region: ${resolved.filters.regionname_exact.join(' or ')}`,
            resolved.filters.status_exact && `status: ${resolved.filters.status_exact.join(' or ')}`,
            resolved.filters.sector_exact && `sector: ${resolved.filters.sector_exact.join(' or ')}`,
            resolved.filters.theme_exact && `theme: ${resolved.filters.theme_exact.join(' or ')}`,
            (approval.from || approval.to) && `approval date ${approval.from ?? 'any'} to ${approval.to ?? 'any'}`,
            (closing.from || closing.to) &&
                `closing date ${closing.from ?? 'any'} to ${closing.to ?? 'any'} (filtered by this server)`,
        ].filter((line): line is string => Boolean(line));
        const window = Boolean(closing.from || closing.to);
        const scanOrder =
            sort === 'relevance'
                ? 'by relevance'
                : SORT_LABELS[sort === 'approval_oldest' ? 'approval_oldest' : 'approval_newest'];
        const mergeOrder = sort === 'relevance' ? 'taken in turn by each search’s relevance rank' : SORT_LABELS[sort];
        const count = countLine(merged as Merged<unknown>, keywords, 'projects', {
            order: inCode ? scanOrder : mergeOrder,
            suffix: inCode && window ? ' before the closing-date filter' : '',
        });
        const several = merged.depth !== undefined;
        const inWindow =
            several && inCode && window ? ` In the closing-date window: ${number(merged.inWindow ?? 0)}.` : '';
        const sections = [
            'World Bank Projects & Operations search: matching projects.',
            [
                count + inWindow,
                merged.records.length
                    ? `Showing ${offset + 1}–${offset + merged.records.length}, ${SORT_LABELS[sort]}.`
                    : `No projects at offset ${offset}.`,
            ].join(several ? '\n' : ' '),
        ];
        const echo = ['Query as executed:'];
        for (const run of merged.runs) echo.push(`- ${echoLine(run as Run<unknown>, 'matching projects')}`);
        if (keywords.note) echo.push(`- ${keywords.note}`);
        const repeat = repeatLine(keywords);
        if (repeat) echo.push(`- ${repeat}`);
        echo.push(`- Filters: ${filters.length ? filters.join('; ') : 'none'}`);
        echo.push(`- Sort: ${SORT_LABELS[sort]} · limit ${limit} · offset ${offset}`);
        if (merged.scanned) {
            echo.push(
                `- Closing dates are filtered and sorted by this server over the first ${MAX_CLOSING_SCAN} matches of each search only; narrow the search (country, status, approval dates) for a complete list.`,
            );
        }
        sections.push(echo.join('\n'));
        if (resolved.interpretedAs.length) {
            sections.push(['Interpreted as:', ...resolved.interpretedAs.map((s) => `- ${s}`)].join('\n'));
        }
        sections.push(
            'Amounts (US$, from the Projects API): "World Bank commitment" is IBRD and IDA financing (loans, credits and IDA grants); co-financing and trust funds are other financiers\' money; total project cost covers all sources. They are separate figures: never add them up or call one the other.',
        );
        const steps = [...NEXT_STEPS];
        if (merged.more) {
            steps.splice(1, 0, nextPageLine(limit, offset + merged.records.length, keywords, 'projects'));
        }
        const footer = steps.join('\n');
        const items = merged.records.map((record, i) => renderProject(record, offset + i + 1));
        if (!items.length) items.push('No projects matched. Try fewer filters, other keywords, or wider dates.');
        const added = addWithinBudget(sections, items, footer.length + 400);
        if (added < merged.records.length) {
            sections.push(
                `Output truncated after ${added} of ${merged.records.length} projects to stay within the size limit. For the rest, call again with offset ${offset + added}.`,
            );
        }
        sections.push(footer);
        return { content: [{ type: 'text', text: sections.join('\n\n') }] };
    } catch (error) {
        return failure('search_projects', error);
    }
};

export const searchProjects = defineTool({
    name: 'search_projects',
    title: 'Search World Bank projects',
    description:
        'Finds World Bank projects (Projects & Operations) by keywords, country, region, status, sector, theme, approval dates and closing dates. Each project shows its ID, name, country, region, status, approval and closing dates, commitment (kept separate from total project cost), lending instrument, implementing agency and record link. Use it to build a set of comparable operations, or a portfolio scan (e.g. status Active, sort closing_soonest). Every result echoes the query it ran (with its keyword_variants) and how each term was interpreted: to refine or page, call again changing one input and passing the same keyword_variants. For multi-step research, call retrieve_skill first.',
    inputSchema,
    annotations: READ_ONLY_ANNOTATIONS,
    handler: (args, ctx) => runSearchProjects(args, {}, ctx),
});
