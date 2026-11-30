import type { CallToolResult } from '@modelcontextprotocol/server';
import * as z from 'zod';
import {
    isUpstreamError,
    normaliseDate,
    openUpstream,
    projectFinancing,
    searchProjects,
    searchWds,
    type DocumentRecord,
    type FacetValue,
    type Financier,
    type ProjectRecord,
    type Upstream,
} from '../upstream';
import { READ_ONLY_ANNOTATIONS, defineTool } from './types';

// Design §5.3: a profile from the full Projects API v3 record. World Bank commitments stay separate from
// co-financing and from project cost, and implementation status is always labelled as coming from the latest ISR
// the record holds, with its date.

export const ISR_TYPE = 'Implementation Status and Results Report';
export const MAX_INDICATORS = 30;
const ISR_FIELDS = 'id,docdt,disclosure_date,docty,repnb,display_title,url,pdfurl,projectid';

type Raw = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);

// Text of a field: strings, numbers, {"cdata!": "..."} and the first item of a list.
const textOf = (value: unknown): string | null => {
    if (Array.isArray(value)) return textOf(value[0]);
    if (isObject(value)) return textOf(value['cdata!']);
    if (typeof value === 'number') return String(value);
    if (typeof value !== 'string') return null;
    const trimmed = value.replace(/\s+/g, ' ').trim();
    return trimmed && trimmed.toUpperCase() !== 'NIL' ? trimmed : null;
};

const listOf = (value: unknown): string[] => {
    const items = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
    return [...new Set(items.map(textOf).filter((item): item is string => item !== null))];
};

// v3 joins several names with a bare comma ("A,B"); a comma inside a name is followed by a space.
const namesOf = (value: unknown): string | null =>
    textOf(value)
        ?.split(/,(?=\S)/)
        .join('; ') ?? null;

const numberOf = (value: unknown): number | null => {
    const raw = textOf(value);
    if (raw === null) return null;
    const n = Number(raw.replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
};

const objects = (value: unknown): Raw[] => (Array.isArray(value) ? value.filter(isObject) : []);

const usd = (dollars: number): string =>
    `US$${(dollars / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} million`;

// "MODERATELY UNSATISFACTORY" → "Moderately Unsatisfactory"
const rating = (value: string): string =>
    value === value.toUpperCase() ? value.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : value;

// ---------- Results indicators ----------

export interface IndicatorValue {
    value: string;
    date: string | null;
}

export interface Indicator {
    name: string;
    type: string;
    // "Breakdown" or "Supplemental": a part of another indicator.
    subtype: string | null;
    baseline?: IndicatorValue;
    latest?: IndicatorValue;
    target?: IndicatorValue;
}

const valueOf = (value: unknown): IndicatorValue | undefined => {
    if (!isObject(value)) return undefined;
    const shown = textOf(value.Value);
    return shown ? { value: shown, date: normaliseDate(value.Date) } : undefined;
};

// v3 carries the results framework as `indicators`: each with its baseline, current and target value and dates.
export const parseIndicators = (value: unknown): Indicator[] =>
    objects(value).flatMap((item) => {
        const name = textOf(item.Name);
        if (!name) return [];
        return [
            {
                name,
                type: textOf(item.Type) ?? '',
                subtype: textOf(item.Subtype),
                baseline: valueOf(item.Baseline),
                latest: valueOf(item.Current),
                target: valueOf(item.Target),
            },
        ];
    });

const formatValue = ({ value, date }: IndicatorValue): string => {
    const shown = /^-?\d+(?:\.\d+)?$/.test(value)
        ? Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 })
        : value;
    return date ? `${shown} (${date})` : shown;
};

// PDO (and GEO) indicators first.
const isPdo = (indicator: Indicator) => /\b(PDO|GEO)\b/i.test(indicator.type);

const indicatorLines = (indicators: Indicator[]): string[] => {
    const ordered = [...indicators.filter(isPdo), ...indicators.filter((indicator) => !isPdo(indicator))];
    const lines = ordered.slice(0, MAX_INDICATORS).map((indicator) => {
        const parts = [
            indicator.baseline && `baseline ${formatValue(indicator.baseline)}`,
            indicator.latest && `latest ${formatValue(indicator.latest)}`,
            indicator.target && `target ${formatValue(indicator.target)}`,
        ].filter(Boolean);
        const kind = /\bGEO\b/i.test(indicator.type)
            ? 'GEO indicator'
            : isPdo(indicator)
              ? 'PDO indicator'
              : 'Intermediate';
        const part = indicator.subtype ? ` (${indicator.subtype.toLowerCase()})` : '';
        return `- ${kind}${part}: ${indicator.name}: ${parts.join('; ') || 'no values'}`;
    });
    if (ordered.length > MAX_INDICATORS) lines.push(`- (${ordered.length - MAX_INDICATORS} more indicators left out)`);
    return lines;
};

// ---------- Profile ----------

export interface ProjectExtras {
    // Counts of matching document records by type, with the total; null when the search failed.
    documents: { total: number; byType: FacetValue[] } | null;
    latestIsr: DocumentRecord | null;
    notes: string[];
}

const line = (label: string, value: string | null | undefined): string | null =>
    value ? `- ${label}: ${value}` : null;

const section = (title: string, lines: (string | null | undefined)[]): string => {
    const shown = lines.filter((item): item is string => Boolean(item));
    return `## ${title}\n${shown.length ? shown.join('\n') : '- Not in the Projects API record.'}`;
};

const sectorsOf = (fields: Raw): string[] => {
    const sectors = objects(fields.major_sectors).flatMap((item) =>
        objects(isObject(item.major_sector) ? item.major_sector.sectors : undefined),
    );
    const named = sectors
        .map((sector) => ({ name: textOf(sector.sector_name), percent: numberOf(sector.sector_percent) ?? 0 }))
        .filter((sector): sector is { name: string; percent: number } => sector.name !== null)
        .sort((a, b) => b.percent - a.percent);
    if (!named.length) return listOf(fields.mjsector_exact);
    return named.map(({ name, percent }) => `${name}${percent ? ` (${percent}%)` : ''}`);
};

const themesOf = (fields: Raw): string[] => {
    const themes = objects(fields.theme_list);
    if (!themes.length) return listOf(fields.themev2_level1_exact);
    return themes.map((theme) => {
        const below = objects(theme.theme2).map((t) => textOf(t.name));
        const names = below.filter(Boolean).join('; ');
        return `${textOf(theme.name)}${names ? ` (${names})` : ''}`;
    });
};

const sources = (financiers: Financier[]): string =>
    financiers
        .map(
            (f) =>
                `${f.name}${f.type && (f.kind === 'cofinancing' || f.kind === 'group') ? ` (${f.type.toLowerCase()})` : ''} ${f.amount === null ? 'amount not given' : usd(f.amount)}`,
        )
        .join('; ');

const financing = (fields: Raw): string[] => {
    const plan = projectFinancing(fields);
    const lines: (string | null)[] = [];
    const of = (kind: Financier['kind']) => plan.financiers.filter((f) => f.kind === kind);
    if (plan.bank !== null) {
        const split = [plan.ibrd && `IBRD ${usd(plan.ibrd)}`, plan.ida && `IDA ${usd(plan.ida)}`].filter(Boolean);
        const label = plan.proposed
            ? 'Proposed World Bank financing (IBRD/IDA; the project is in the pipeline, not yet approved)'
            : 'World Bank commitment (IBRD/IDA, current)';
        lines.push(line(label, `${usd(plan.bank)}${split.length ? ` (${split.join(', ')})` : ''}`));
    }
    if (of('bank').length) lines.push(line('World Bank financing by source', sources(of('bank'))));
    if (of('cofinancing').length) {
        lines.push(
            line(
                "Co-financing and trust funds (other financiers' money, not World Bank commitments)",
                `${sources(of('cofinancing'))}${of('cofinancing').length > 1 && plan.cofinancing !== null ? `; together ${usd(plan.cofinancing)}` : ''}`,
            ),
        );
    }
    if (of('group').length) {
        lines.push(line('Other World Bank Group financing (not IBRD/IDA)', sources(of('group'))));
    }
    if (of('borrower').length) lines.push(line('Borrower and local contributions', sources(of('borrower'))));
    if (plan.cost !== null) {
        lines.push(line('Total project cost (all sources; not a World Bank commitment)', usd(plan.cost)));
    }
    return lines.filter((item): item is string => item !== null);
};

interface IsrRatings {
    date: string | null;
    ratings: [string, string[]][];
}

// The ratings of the latest ISR in `isr_ratings`. The record may repeat a rating; differing values are all shown.
const isrRatingsOf = (fields: Raw): IsrRatings | null => {
    const items = objects(fields.isr_ratings).map((item) => ({
        name: textOf(item.name),
        date: normaliseDate(item.isr_date),
        value: textOf(item.value),
    }));
    const dates = items.map((item) => item.date ?? '').sort();
    const latest = dates[dates.length - 1];
    const ratings = new Map<string, string[]>();
    for (const { name, date, value } of items) {
        if (!name || !value || (date ?? '') !== latest) continue;
        const values = ratings.get(name) ?? [];
        if (!values.includes(value)) values.push(value);
        ratings.set(name, values);
    }
    return ratings.size ? { date: latest || null, ratings: [...ratings] } : null;
};

const ratingsLines = (isr: IsrRatings | null): string[] => {
    if (!isr) return ['- No ISR ratings in the Projects API record.'];
    return [
        `ISR ratings as recorded in the Projects API, from the ISR dated ${isr.date ?? 'not given'} (the latest ISR ratings the Projects API holds):`,
        ...isr.ratings.map(
            ([name, values]) =>
                `- ${name}: ${values.join(' / ')}${values.length > 1 ? ' (the record gives both values for this ISR)' : ''}`,
        ),
    ];
};

const isrLines = (ratingsDate: string | null, isr: DocumentRecord | null, notes: string[]): string[] => {
    if (!isr) {
        return notes.some((note) => note.includes('ISR'))
            ? []
            : ['- No disclosed ISR for this project in Documents & Reports.'];
    }
    const ids = [isr.documentId && `document ID ${isr.documentId}`, isr.reportNumber && `report ${isr.reportNumber}`];
    const lines = [
        `- Latest disclosed ISR in Documents & Reports: "${isr.title}", dated ${isr.documentDate ?? 'not given'} (${ids.filter(Boolean).join(', ')})${isr.recordUrl ? `, ${isr.recordUrl}` : ''}`,
    ];
    if (isr.documentDate && (!ratingsDate || isr.documentDate > ratingsDate)) {
        lines.push(
            `- That ISR is newer than the ratings above: read it with read_document (document_id ${isr.documentId}) for its ratings.`,
        );
    }
    return lines;
};

const IEG_RATINGS: [string, string][] = [
    ['Bank performance', 'overallbankperf'],
    ['quality of supervision', 'bankqualityofsupervision'],
    ['Borrower performance', 'overallborrowperf'],
    ['government performance', 'borrowcompliance'],
    ['implementing agency performance', 'borrowimplementation'],
    ['ICR quality', 'icrquality'],
    ['M&E quality', 'mequality'],
    ['risk to development outcome', 'evaluation_riskdo'],
];

const iegLines = (fields: Raw): string[] => {
    const evaluations = objects(fields.ieg_ratings)
        .filter((item) => textOf(item.outcome))
        .sort((a, b) => (normaliseDate(b.evaldate) ?? '').localeCompare(normaliseDate(a.evaldate) ?? ''));
    const latest = evaluations[0];
    if (!latest) return ['- No IEG ratings in the record (IEG rates a project after its completion report).'];
    const date = normaliseDate(latest.evaldate);
    const type = textOf(latest.evaltype);
    const parts = [
        `outcome ${rating(textOf(latest.outcome) as string)}`,
        ...IEG_RATINGS.map(([label, key]) => {
            const value = textOf(latest[key]);
            return value ? `${label} ${rating(value)}` : null;
        }),
    ];
    const about = [type && `evaluation type ${type}`, date].filter(Boolean).join(', ');
    return [`- IEG evaluation${about ? ` (${about})` : ''}: ${parts.filter(Boolean).join('; ')}`];
};

const RISK_RATINGS: Record<string, string> = { H: 'High', S: 'Substantial', M: 'Moderate', L: 'Low' };

export const renderProfile = (project: ProjectRecord, extras: ProjectExtras): string => {
    const f = project.fields;
    const id = project.projectId ?? '';
    const country = textOf(f.countryshortname) ?? textOf(f.countryname);
    const head = [
        `# ${project.title} (${id})`,
        `Source: World Bank Projects API record (read live).${project.recordUrl ? ` Project page: ${project.recordUrl}` : ''}`,
    ].join('\n');
    const risk = textOf(f.esrc_ovrl_risk_rate);
    const identity = section('Identity', [
        line('Status', textOf(f.status)),
        line('Country', country),
        line('Region', textOf(f.regionname)),
        line('Borrower', namesOf(f.borrower)),
        line('Implementing agency', namesOf(f.impagency)),
        line('Environmental assessment category', textOf(f.envassesmentcategorycode)),
        line('Environmental and social risk rating', risk && (RISK_RATINGS[risk] ?? risk)),
        line('Project development objective (PDO)', textOf(f.pdo)),
    ]);
    const fiscalYear = textOf(f.fiscalyear);
    const effective = normaliseDate(f.loan_effective_date);
    const dates = section('Key dates', [
        line(
            'Board approval',
            project.approvalDate && `${project.approvalDate}${fiscalYear ? ` (FY${fiscalYear})` : ''}`,
        ),
        effective
            ? line('Effectiveness', effective)
            : '- Effectiveness: not in the Projects API record; the ICR data sheet or the legal agreement gives it.',
        line('Closing (current)', project.closingDate),
    ]);
    const money = section(
        'Financing (World Bank commitments are kept separate from co-financing and project cost)',
        financing(f),
    );
    const classification = section('Classification', [
        line('Sectors', sectorsOf(f).join('; ')),
        line('Themes', themesOf(f).join('; ')),
    ]);
    const indicators = parseIndicators(f.indicators);
    const lastValue = indicators
        .map((indicator) => indicator.latest?.date ?? '')
        .sort()
        .pop();
    const results = indicators.length
        ? [
              `Results indicators as the Projects API holds them${lastValue ? ` (latest values dated up to ${lastValue})` : ''}:`,
              ...indicatorLines(indicators),
          ]
        : ['- No results indicators in the Projects API record.'];
    const isr = isrRatingsOf(f);
    const performance = section('Performance (implementation status from the latest ISR)', [
        ...ratingsLines(isr),
        ...isrLines(isr?.date ?? null, extras.latestIsr, extras.notes),
        ...iegLines(f),
        ...results,
    ]);
    const documents = extras.documents
        ? section('Documents', [
              `- ${extras.documents.total} public document records in Documents & Reports for ${id}. Matching document records by type: ${
                  extras.documents.byType.map((value) => `${value.name} ${value.count}`).join('; ') || 'none'
              }.`,
          ])
        : null;
    const notes = extras.notes.length ? extras.notes.map((note) => `Note: ${note}`).join('\n') : null;
    const next =
        `Next steps: search_documents with project_id ${id} (and document_types, sort newest) lists the documents; ` +
        'read_document reads one (outline, then pages), e.g. the latest ISR, the PAD or the ICR. ' +
        'For a full briefing, call retrieve_skill with task project-briefing.';
    return [head, identity, dates, money, classification, performance, documents, notes, next]
        .filter(Boolean)
        .join('\n\n');
};

// ---------- Tool ----------

export interface GetProjectDeps {
    upstream?: () => Upstream;
}

const failure = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

export const loadProject = async (
    upstream: Upstream,
    projectId: string,
): Promise<{ project: ProjectRecord | null; extras: ProjectExtras }> => {
    const [projects, documents, isrs] = await Promise.allSettled([
        searchProjects(upstream, { id: projectId, fl: '*', rows: 1 }),
        searchWds(upstream, { proid: projectId, rows: 0, fct: 'docty_exact' }),
        searchWds(upstream, {
            proid: projectId,
            docty_exact: ISR_TYPE,
            fl: ISR_FIELDS,
            srt: 'docdt',
            order: 'desc',
            rows: 1,
        }),
    ]);
    if (projects.status === 'rejected') throw projects.reason;
    const project = projects.value.records.find((record) => record.projectId === projectId) ?? null;
    const notes: string[] = [];
    const reason = (result: PromiseRejectedResult) =>
        isUpstreamError(result.reason) ? result.reason.message : 'the search failed';
    if (documents.status === 'rejected') notes.push(`Document counts are unavailable: ${reason(documents)}`);
    if (isrs.status === 'rejected') notes.push(`The latest disclosed ISR could not be looked up: ${reason(isrs)}`);
    return {
        project,
        extras: {
            documents:
                documents.status === 'fulfilled'
                    ? { total: documents.value.total, byType: documents.value.facets.docty_exact ?? [] }
                    : null,
            latestIsr: isrs.status === 'fulfilled' ? (isrs.value.records[0] ?? null) : null,
            notes,
        },
    };
};

export const getProjectWith = (deps: GetProjectDeps = {}) =>
    defineTool({
        name: 'get_project',
        title: 'Get a World Bank project profile',
        description:
            'Returns the profile of one World Bank project from its Projects API record, given its project ID (e.g. P117635): ' +
            'objective (PDO), borrower, implementing agency, country, region, status; approval, effectiveness and closing dates; financing, with the World Bank commitment (IBRD/IDA) kept separate from co-financing and from total project cost; ' +
            'sectors and themes; ISR ratings with their date and the latest disclosed ISR, IEG ratings where they exist, results indicators; and counts of public documents by type. ' +
            'Implementation status comes from the latest ISR, not live data: say so, with its date. Use search_documents and read_document for the documents themselves. ' +
            'For a project briefing or other multi-step research, call retrieve_skill first.',
        inputSchema: z.object({
            project_id: z
                .string()
                .trim()
                .regex(/^[Pp]\d{5,7}$/, 'A project ID looks like P117635.')
                .describe('World Bank project ID, e.g. P117635'),
        }),
        annotations: READ_ONLY_ANNOTATIONS,
        handler: async ({ project_id }) => {
            const projectId = project_id.toUpperCase();
            try {
                const { project, extras } = await loadProject((deps.upstream ?? openUpstream)(), projectId);
                if (!project) {
                    return failure(
                        `No World Bank project with ID ${projectId} was found in the Projects API. Check the ID, or find the project with search_projects.`,
                    );
                }
                return { content: [{ type: 'text', text: renderProfile(project, extras) }] };
            } catch (error) {
                if (isUpstreamError(error)) return failure(error.message);
                console.error(
                    JSON.stringify({
                        message: 'get_project failed',
                        error: error instanceof Error ? error.message : String(error),
                    }),
                );
                return failure('get_project failed unexpectedly. Try again shortly.');
            }
        },
    });

export const getProject = getProjectWith();
