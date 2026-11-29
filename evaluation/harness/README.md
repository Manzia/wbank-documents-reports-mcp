# Evaluation harness

Runs the evaluation set (`evaluation/cases/`, MCP-120) against the public endpoint and scores each answer
(design §10.3). It runs **on demand only**: never in CI or on a schedule (design §13, A7), and only in the tasks
that ask for it (MCP-150, MCP-171, fix tasks with `--case`) or when Roy asks in a PR comment.

```sh
cd evaluation
npm ci
npm run eval -- --dry-run                 # validate all cases and print the plan; no Bedrock, no server
npm run eval -- --case Q3-11 --runs 1 --label fix-160
npm run eval                              # the full set: 41 cases × 3 runs
```

Options: `--case <ID>` (repeat, or comma-separated), `--runs <n>` (default 3), `--label <name>` (default `run`).
Results go to `results/<UTC date>-<label>/`; an existing directory is never overwritten.

## What it does

- **Agent under test:** Claude Sonnet 5.5 on Bedrock (`us.anthropic.claude-sonnet-5-5`, `us-east-1`), through the
  Converse API with default model settings. It connects to `https://worldbank-mcp.manzia.com/mcp` with the official
  MCP client SDK (`@modelcontextprotocol/client`) and gets **only the server's tools and the case's turns**: no
  system prompt, no skill. 2-turn cases continue the same conversation.
- **Judge:** Claude Opus 5.5 on Bedrock (`us.anthropic.claude-opus-5-5`). It gets the case (turns, expected sources,
  reference answer, rubric, notes) and the full transcript (every tool call with its output, and each answer), and
  records pass/fail with a reason for each rubric part (`right_sources`, `grounded`, `complete`, `scoped`) through a
  `record_verdict` tool. A run passes only if all four parts pass; the harness derives that, not the judge. If the
  tool outputs together exceed 800,000 characters, the longest are cut to a common length, marked as cut.
- **Stability:** each case runs 3 times and passes when at least 2 runs pass (with `--runs n`: at least ⌈2n/3⌉). A
  run whose conversation or judging fails (a Bedrock error, a turn that does not end in 40 model calls) is recorded
  with its error and fails.
- **Pacing (plan G16):** at most 200 tool calls in any 5 minutes across the whole run, and at most 2 cases in
  flight; the runs of one case go one after another. The run opens one MCP connection, so the only other requests
  are `initialize` and `tools/list`.

## Output

`results/<date>-<label>/` holds one `<case ID>.json` per case, written as the case finishes (each run's turns, tool
calls with inputs and outputs, answers, token usage, judge verdict or error), and `summary.md` (pass count, the
launch gate when the full set ran, a per-case table, failures by rubric part, and the judge's reasons for each
failing run). A person reviews every failure and at least 25% of passes (design §10.3).

## Credentials

The AWS SDK's default chain (profile or environment), with `bedrock:InvokeModel` on the two inference profiles in
`us-east-1`. The harness reads no secrets and sends nothing but the case turns to the server.

## Code

`src/` (TypeScript, run directly by Node 24's type stripping): `cli.ts` (entry) → `main.ts` (arguments, plan,
results directory) → `run.ts` (cases, runs, files) → `agent.ts` (Converse tool loop), `judge.ts` (verdict),
`mcp.ts` (MCP client), `pacer.ts` (rate limit, concurrency), `report.ts` (`summary.md`), `cases.ts` (schema
validation). `npm run lint`, `npm run compile`, `npm run test:coverage` (Jest; Bedrock mocked with
`aws-sdk-client-mock`, the MCP server faked in memory; no test touches the network), `npm run test:cases`
(MCP-120's set checks).
