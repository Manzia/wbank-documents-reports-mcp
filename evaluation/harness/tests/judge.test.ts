import { beforeEach, describe, expect, it } from '@jest/globals';
import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandInput } from '@aws-sdk/client-bedrock-runtime';
import { mockClient } from 'aws-sdk-client-mock';
import { JUDGE_MODEL_ID, JUDGE_TOOL_OUTPUT_BUDGET } from '../src/config.ts';
import { buildJudgePrompt, JUDGE_SYSTEM, judgeRun, outputCap, parseVerdict, verdictTool } from '../src/judge.ts';
import { makeCase, passingVerdict, textReply, turnRecord, verdictReply } from './helpers.ts';

const bedrockMock = mockClient(BedrockRuntimeClient);
const bedrock = new BedrockRuntimeClient({ region: 'us-east-1' });
const inputs = (): ConverseCommandInput[] => bedrockMock.commandCalls(ConverseCommand).map((c) => c.args[0].input);

beforeEach(() => {
    bedrockMock.reset();
});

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
        expect(prompt).toContain('<answer>\nThree documents.\n</answer>');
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
    it('derives the overall result from the four parts', () => {
        expect(parseVerdict(passingVerdict)).toEqual({
            parts: {
                right_sources: passingVerdict.right_sources,
                grounded: passingVerdict.grounded,
                complete: passingVerdict.complete,
                scoped: passingVerdict.scoped,
            },
            summary: 'Good answer.',
            pass: true,
        });
        const failing = parseVerdict({ ...passingVerdict, scoped: { pass: false, reason: 'No coverage note.' } });
        expect(typeof failing !== 'string' && failing.pass).toBe(false);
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
    it('asks Opus with the rubric system prompt and the verdict tool, without forcing it', async () => {
        bedrockMock.on(ConverseCommand).resolves(verdictReply(passingVerdict));
        const verdict = await judgeRun(makeCase(), [turnRecord()], bedrock);
        expect(verdict.pass).toBe(true);
        const [input] = inputs();
        expect(input.modelId).toBe(JUDGE_MODEL_ID);
        expect(input.system).toEqual([{ text: JUDGE_SYSTEM }]);
        expect(input.toolConfig).toEqual({ tools: [verdictTool], toolChoice: { auto: {} } });
        expect(input.messages?.[0].content?.[0].text).toBe(buildJudgePrompt(makeCase(), [turnRecord()]));
    });

    it('asks again when the judge answers in text or sends a malformed verdict', async () => {
        bedrockMock
            .on(ConverseCommand)
            .resolvesOnce(textReply('It passes.'))
            .resolvesOnce(verdictReply(passingVerdict));
        expect((await judgeRun(makeCase(), [turnRecord()], bedrock)).pass).toBe(true);
        expect(inputs()[1].messages?.[2].content).toEqual([{ text: 'Record your verdict by calling record_verdict.' }]);

        bedrockMock.reset();
        bedrockMock
            .on(ConverseCommand)
            .resolvesOnce(verdictReply({ summary: 'x' }, 'bad'))
            .resolvesOnce(verdictReply(passingVerdict));
        expect((await judgeRun(makeCase(), [turnRecord()], bedrock)).pass).toBe(true);
        expect(inputs()[1].messages?.[2].content?.[0].toolResult).toMatchObject({ toolUseId: 'bad', status: 'error' });
    });

    it('fails after two attempts without a valid verdict, or with no message', async () => {
        bedrockMock.on(ConverseCommand).resolves(textReply('No.'));
        await expect(judgeRun(makeCase(), [turnRecord()], bedrock)).rejects.toThrow(
            'no valid verdict after 2 attempts: no record_verdict call (stop reason end_turn)',
        );
        bedrockMock.reset();
        bedrockMock.on(ConverseCommand).resolves({ $metadata: {} });
        await expect(judgeRun(makeCase(), [turnRecord()], bedrock)).rejects.toThrow('the judge returned no message');
        bedrockMock.reset();
        bedrockMock.on(ConverseCommand).resolves(verdictReply({}));
        await expect(judgeRun(makeCase(), [turnRecord()], bedrock)).rejects.toThrow(
            'no valid verdict after 2 attempts: no pass/reason for right_sources, grounded, complete, scoped',
        );
    });
});
