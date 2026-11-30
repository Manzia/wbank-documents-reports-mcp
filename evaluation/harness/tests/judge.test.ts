import { describe, expect, it } from '@jest/globals';
import { JUDGE_MODEL_ID, JUDGE_TOOL_OUTPUT_BUDGET } from '../src/config.ts';
import {
    buildJudgePrompt,
    JUDGE_SYSTEM,
    judgeRequest,
    judgeRun,
    outputCap,
    parseVerdict,
    VERDICT_SCHEMA,
} from '../src/judge.ts';
import {
    claudeRefusal,
    claudeReply,
    direct,
    fakeClaude,
    makeCase,
    passingVerdict,
    turnRecord,
    verdictReply,
} from './helpers.ts';

describe('outputCap', () => {
    it('leaves outputs whole within the budget', () => {
        expect(outputCap([10, 20], 100)).toBe(Infinity);
        expect(outputCap([], 100)).toBe(Infinity);
    });

    it('cuts only the longest outputs, to a common length', () => {
        // 10 and 100 stay whole; the third gets what is left.
        expect(outputCap([1000, 10, 100], 300)).toBe(190);
        expect(outputCap([500, 500], 300)).toBe(150);
    });
});

describe('buildJudgePrompt', () => {
    it('holds the case data and the whole transcript', () => {
        const c = makeCase({ notes: 'Check the dates.' });
        const prompt = buildJudgePrompt(c, [
            turnRecord(),
            turnRecord({
                turn: 2,
                user: 'refine',
                toolCalls: [{ ...turnRecord().toolCalls[0], turn: 2, isError: true, output: 'boom' }],
            }),
        ]);
        const caseJson = JSON.parse(prompt.slice(prompt.indexOf('{'), prompt.indexOf('</case>')));
        expect(caseJson).toMatchObject({
            id: 'Q1-01',
            stability: 'may_change',
            rubric: c.rubric,
            reference_answer: c.reference_answer,
            expected_sources: c.expected_sources,
            notes: 'Check the dates.',
        });
        expect(caseJson.query_wording).toBeUndefined();
        expect(prompt).toContain('<tool_call n="1" name="wb___search_documents">');
        expect(prompt).toContain('<input>{"query":"digital learning"}</input>');
        expect(prompt).toContain('result text');
        expect(prompt).toContain('<turn n="2">\n<user>refine</user>');
        expect(prompt).toContain('error="true"');
        // The agent's answers are never shown to the judge (OPS-006).
        expect(prompt).not.toContain('<answer>');
        expect(prompt).not.toContain('Three documents.');
        expect(prompt).not.toContain('omitted by the harness');
        expect(JSON.parse(buildJudgePrompt(makeCase(), []).match(/<case>\n([\s\S]*)\n<\/case>/)?.[1] ?? '').notes).toBe(
            undefined,
        );
    });

    it('cuts tool output over the budget and says so', () => {
        const big = 'x'.repeat(JUDGE_TOOL_OUTPUT_BUDGET);
        const call = turnRecord().toolCalls[0];
        const prompt = buildJudgePrompt(makeCase(), [
            turnRecord({
                toolCalls: [
                    { ...call, output: big },
                    { ...call, output: big },
                ],
            }),
        ]);
        expect(prompt).toContain(`[… ${JUDGE_TOOL_OUTPUT_BUDGET / 2} characters omitted by the harness]`);
        expect(prompt.length).toBeLessThan(JUDGE_TOOL_OUTPUT_BUDGET + 10_000);
    });
});

describe('parseVerdict', () => {
    it('derives the overall result from the four parts and their causes', () => {
        expect(parseVerdict(passingVerdict)).toEqual({
            parts: {
                right_sources: { pass: true, reason: passingVerdict.right_sources.reason },
                grounded: { pass: true, reason: passingVerdict.grounded.reason },
                complete: { pass: true, reason: passingVerdict.complete.reason },
                scoped: { pass: true, reason: passingVerdict.scoped.reason },
            },
            summary: 'Good outputs.',
            pass: true,
            allPartsPass: true,
        });
        const server = parseVerdict({
            ...passingVerdict,
            scoped: { pass: false, cause: 'server', reason: 'No count.' },
        });
        expect(server).toMatchObject({
            pass: false,
            allPartsPass: false,
            parts: { scoped: { pass: false, cause: 'server', reason: 'No count.' } },
        });
        // A call gap is reported but does not fail the run.
        const gap = parseVerdict({
            ...passingVerdict,
            complete: { pass: false, cause: 'calls', reason: 'Never read.' },
        });
        expect(gap).toMatchObject({ pass: true, allPartsPass: false, parts: { complete: { cause: 'calls' } } });
        // A failed part with no usable cause counts as a server failure.
        for (const cause of ['none', undefined, 'other']) {
            const v = parseVerdict({ ...passingVerdict, grounded: { pass: false, cause, reason: 'x' } });
            expect(v).toMatchObject({ pass: false, parts: { grounded: { cause: 'server' } } });
        }
        // A `pass` field from the judge is ignored.
        const claimed = parseVerdict({ ...passingVerdict, grounded: { pass: false, reason: 'x' }, pass: true });
        expect(typeof claimed !== 'string' && claimed.pass).toBe(false);
    });

    it('names what is wrong with a malformed verdict', () => {
        expect(parseVerdict('pass')).toBe('the verdict is not an object');
        expect(parseVerdict(null)).toBe('the verdict is not an object');
        expect(parseVerdict({ ...passingVerdict, grounded: { pass: 'yes', reason: 'x' }, complete: undefined })).toBe(
            'no pass/reason for grounded, complete',
        );
        expect(parseVerdict({ ...passingVerdict, scoped: { pass: true, reason: ' ' } })).toBe(
            'no pass/reason for scoped',
        );
        expect(parseVerdict({ ...passingVerdict, summary: 3 })).toBe('no summary');
    });
});

describe('judgeRun', () => {
    it('asks Haiku 5.5 at high effort for a verdict in the record_verdict structure, with no sampling settings', async () => {
        const claude = fakeClaude(() => verdictReply(passingVerdict));
        const verdict = await judgeRun(makeCase(), [turnRecord()], direct(claude));
        expect(verdict.pass).toBe(true);
        const [request] = claude.requests;
        expect(request).toEqual(judgeRequest(makeCase(), [turnRecord()]));
        expect(request).toEqual({
            model: JUDGE_MODEL_ID,
            max_tokens: 16_000,
            system: JUDGE_SYSTEM,
            messages: [{ role: 'user', content: buildJudgePrompt(makeCase(), [turnRecord()]) }],
            output_config: { effort: 'high', format: { type: 'json_schema', schema: VERDICT_SCHEMA } },
        });
        expect(VERDICT_SCHEMA.required).toEqual(['right_sources', 'grounded', 'complete', 'scoped', 'summary']);
        expect((VERDICT_SCHEMA.properties as Record<string, unknown>).grounded).toMatchObject({
            required: ['pass', 'cause', 'reason'],
            properties: { cause: { enum: ['none', 'server', 'calls'] } },
        });
        expect(JUDGE_SYSTEM).toContain("You do not see the agent's answer.");
        expect(JUDGE_SYSTEM).toContain('"calls": the outputs lack it only because the agent never made a call');
        for (const field of ['temperature', 'top_p', 'top_k', 'thinking', 'tools', 'tool_choice']) {
            expect(request).not.toHaveProperty(field);
        }
    });

    it('asks once more after a malformed or cut-off verdict', async () => {
        const claude = fakeClaude((_, n) =>
            n === 1 ? claudeReply('{"grounded": ', 'max_tokens') : verdictReply(passingVerdict),
        );
        expect((await judgeRun(makeCase(), [turnRecord()], direct(claude))).pass).toBe(true);
        expect(claude.requests).toHaveLength(2);
        expect(claude.requests[1]).toEqual(claude.requests[0]);

        const incomplete = fakeClaude((_, n) =>
            n === 1 ? verdictReply({ summary: 'x' }) : verdictReply(passingVerdict),
        );
        expect((await judgeRun(makeCase(), [turnRecord()], direct(incomplete))).pass).toBe(true);
    });

    it('fails after two attempts without a valid verdict', async () => {
        const text = fakeClaude(() => claudeReply('It passes.'));
        await expect(judgeRun(makeCase(), [turnRecord()], direct(text))).rejects.toThrow(
            'no valid verdict after 2 attempts: not JSON (stop reason end_turn)',
        );
        const empty = fakeClaude(() => verdictReply({}));
        await expect(judgeRun(makeCase(), [turnRecord()], direct(empty))).rejects.toThrow(
            'no valid verdict after 2 attempts: no pass/reason for right_sources, grounded, complete, scoped',
        );
        const noReason = fakeClaude(() => ({ ...claudeReply('x'), stop_reason: null }));
        await expect(judgeRun(makeCase(), [turnRecord()], direct(noReason))).rejects.toThrow(
            'not JSON (stop reason none)',
        );
    });

    it('treats a refusal as a judge error at once', async () => {
        const claude = fakeClaude(() => claudeRefusal('general_harms'));
        await expect(judgeRun(makeCase(), [turnRecord()], direct(claude))).rejects.toThrow(
            'the judge refused (general_harms)',
        );
        expect(claude.requests).toHaveLength(1);
        const uncategorised = fakeClaude(() => claudeRefusal(null));
        await expect(judgeRun(makeCase(), [turnRecord()], direct(uncategorised))).rejects.toThrow(
            'the judge refused (no category)',
        );
    });
});
