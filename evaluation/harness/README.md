# Evaluation harness

Runs the evaluation set (`evaluation/cases/`, MCP-120) against the public endpoint and scores each answer
(design §10.3). It runs **on demand only**: never in CI or on a schedule (design §13, A7). It runs on the operator's
Mac with the `wb-mcp` profile, which can read the two API keys: the full run MCP-150, the `--case` re-runs that end
each fix task, and MCP-172's launch sample. Dispatcher sessions can't run it (their policy denies Secrets Manager and
their sandbox can't reach either API); they can run `--dry-run` and analyse committed results.

```sh
cd evaluation
npm ci
npm run eval -- --dry-run                 # validate all cases and print the plan; no secret, no model, no server
AWS_PROFILE=wb-mcp npm run eval -- --case Q3-11 --runs 1 --label fix-160
AWS_PROFILE=wb-mcp npm run eval           # the full set: 41 cases × 3 runs
AWS_PROFILE=wb-mcp npm run eval -- --rejudge 2026-11-30-run1   # judge a recorded run again; Claude key only
```

Options: `--case <ID>` (repeat, or comma-separated), `--runs <n>` (default 3), `--label <name>` (default `run`),
`--rejudge <dir>` (a directory under `results/`; default label: its own label plus `-rejudge`).
Results go to `results/<UTC date>-<label>/`; an existing directory is never overwritten.

**What is scored (design §10.3, OPS-006): what the server returned, not the agent's answer.** The agent drives
the tool calls the way a user's model would. The judge then asks whether the server's tool outputs held what a
correct answer needs, and whether all of it was accurate. It never sees the agent's answers.

## What it does

- **Agent under test:** Gemini 3.8 Flash (`gemini-3.8-flash`) on the Gemini API, through Google's Gen AI SDK
  (`@google/genai`). It connects to `https://worldbank-mcp.manzia.com/mcp` with the official MCP client SDK
  (`@modelcontextprotocol/client`) and gets **only the server's tools and the case's turns**: no system instruction,
  no skill, default model settings (no thinking, temperature or token settings). The tools are the server's
  `tools/list`, declared as functions with their JSON schemas as they are (`parametersJsonSchema`). Automatic
  function calling is off: the harness makes every tool call itself, paced and recorded. The model's content goes
  back into the history unchanged, thought signatures included, and all function responses of one step go back in
  one turn. 2-turn cases continue the same conversation.
- **Judge:** Claude Haiku 5.5 (`claude-haiku-5-5`) on the Claude API, at effort `high` (its default is `medium`),
  with no sampling parameters. It gets the case (turns, expected sources, reference answer, rubric, notes) and the
  transcript **without the agent's answers**: each user turn and every tool call with its input and output. It reads
  each rubric criterion as a question about the outputs. Criteria only about how an answer is written pass when the
  outputs hold the content they rely on. It returns the `record_verdict` structure through structured outputs
  (`output_config.format`, a JSON schema), which keeps its thinking on. For each of `right_sources` (expected
  sources in the outputs), `grounded` (nothing in the outputs wrong or misleading), `complete` (the outputs cover
  the reference answer) and `scoped` (the outputs show counts, pages returned and term interpretations), it gives
  pass/fail, a **cause** and a reason, then a summary. A failed part's cause is `server` (an output for a call the
  agent made was wrong, misleading or short) or `calls` (the agent never made a call that would have returned it).
  **A run passes when no part failed for a `server` cause**; `calls` gaps are reported, not counted. The harness
  derives the result, not the judge, and counts a failed part without a usable cause as `server`. A malformed or
  cut-off verdict is asked for once more; a refusal is a judge error. If the tool outputs together exceed 800,000
  characters, the longest are cut to a common length, marked as cut.
- **Re-judging (`--rejudge`):** scores the conversations recorded in an earlier results directory again with the
  current judge. It calls neither Gemini nor the server and reads only the Claude key. A run whose conversation
  failed keeps its error; a run whose judging failed is judged again. Up to 4 cases are judged at once.
- **Stability:** each case runs 3 times and passes when at least 2 runs pass (with `--runs n`: at least ⌈2n/3⌉). A
  run whose conversation or judging fails is recorded with its error and fails: an API error, a judge refusal, a
  turn that does not end in 40 model calls, or any Gemini finish reason other than a normal stop (`SAFETY`,
  `MAX_TOKENS`, `RECITATION`, `MALFORMED_FUNCTION_CALL`, …).
- **Pacing (plan G16):** at most 200 tool calls in any 5 minutes across the whole run, and at most 2 cases in
  flight; the runs of one case go one after another. The run opens one MCP connection, so the only other requests
  are `initialize` and `tools/list`.

## Keys

Both API keys come from Secrets Manager through the default AWS credential chain, read once per run before
anything else is called:

| Use | Secret | Field |
|---|---|---|
| Agent (Gemini API) | `wbank-documents-reports-mcp/gemini/access` | `gemini-api-key` |
| Judge (Claude API) | `wbank-documents-reports-mcp/claude/access` (the server's key) | `claude-api-key` |

If an API rejects a key, the harness reads it again once and retries the call, as the server does. A key is never
logged or written to results; an error message that quoted one would have it replaced. `--dry-run` reads neither.

## Output

`results/<date>-<label>/` holds one `<case ID>.json` per case, written as the case finishes (both model IDs, each
run's turns, tool calls with inputs and outputs, answers, token usage, judge verdict with each part's cause, or
error; `rejudgeOf` names the source of a re-judge), and `summary.md`. The summary has the pass count, the launch
gate when the full set ran, the runs that pass only through `calls` gaps, a per-case table with server failures
and call gaps, failures by part and cause, and the judge's reasons. A person reviews every failure and at least 25% of passes (design §10.3).

## Code

`src/` (TypeScript, run directly by Node 24's type stripping): `cli.ts` (entry: clients and keys) → `main.ts`
(arguments, plan, results directory) → `run.ts` (cases, runs, files) → `agent.ts` (Gemini tool loop), `judge.ts`
(verdict), `rejudge.ts` (`--rejudge`), `keys.ts` (Secrets Manager, re-read on rejection), `mcp.ts` (MCP client),
`pacer.ts` (rate limit, concurrency), `report.ts` (`summary.md`), `cases.ts` (schema validation). `npm run lint`,
`npm run compile`, `npm run test:coverage` (Jest; the Gemini and Claude clients faked, Secrets Manager mocked with
`aws-sdk-client-mock`, the MCP server in memory; no test touches the network), `npm run test:cases` (MCP-120's set
checks).
