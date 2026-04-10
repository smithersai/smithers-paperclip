# Smithers Reference for Paperclip Implementation

> Condensed from the full Smithers documentation (smithers.sh).
> Contains everything needed to plan and implement a Paperclip-equivalent product using Smithers workflows.
>
> Part 1: Smithers mechanics (the tool we're building with)
> Part 2: Paperclip architecture (the product we're cloning)

---

## What Smithers Is

Smithers is a durable AI workflow orchestration runtime. You author workflows as JSX trees, run them from the CLI, and rely on durable state in SQLite so completed work survives crashes and restarts.

If React turns state into UI, Smithers turns state into executable work. Each render answers one question: given what has already completed, what can run now?

### The Core Loop

1. Smithers renders your workflow tree with the current `ctx`.
2. It finds the tasks that are ready to execute.
3. It runs those tasks and validates their outputs.
4. It persists the outputs and runtime metadata to SQLite.
5. It renders again with the updated state.

That loop continues until the workflow finishes, fails, pauses for human input, or is cancelled.

---

## Installation & Setup

```bash
bunx smithers-orchestrator init
```

Scaffolds `.smithers/` with workflows, prompts, components, agent config, and TypeScript config.

### Manual JSX project:

```bash
bun add smithers-orchestrator ai @ai-sdk/anthropic zod
bun add -d typescript @types/bun @types/ws @types/diff
```

### tsconfig.json:

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "jsxImportSource": "smithers-orchestrator",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true
  }
}
```

### MDX prompt support (optional):

```ts
// preload.ts
import { mdxPlugin } from "smithers-orchestrator";
mdxPlugin();
```

```toml
# bunfig.toml
preload = ["./preload.ts"]
```

### Requirements:
- Bun >= 1.3
- TypeScript >= 5
- Provider credentials (e.g. `ANTHROPIC_API_KEY`)

---

## JSX API — Authoring Workflows

### Basic Shape

```tsx
/** @jsxImportSource smithers-orchestrator */
import { createSmithers, Sequence, Task } from "smithers-orchestrator";
import { ToolLoopAgent as Agent } from "ai";
import { anthropic } from "@ai-sdk/anthropic";
import { z } from "zod";

const { Workflow, smithers, outputs } = createSmithers({
  analysis: z.object({ summary: z.string() }),
});

const analyst = new Agent({
  model: anthropic("claude-sonnet-4-20250514"),
  instructions: "You are an expert analyst.",
});

export default smithers((ctx) => (
  <Workflow name="analyze-repo">
    <Sequence>
      <Task id="analyze" output={outputs.analysis} agent={analyst}>
        {`Analyze ${ctx.input.repo}`}
      </Task>
    </Sequence>
  </Workflow>
));
```

### How JSX Execution Works (Render-Driven)

1. Smithers renders the workflow tree with the current `ctx`.
2. It extracts executable task descriptors from the rendered tree.
3. It runs the ready tasks and persists their outputs.
4. It renders again with the updated outputs in `ctx`.

Branching and task visibility are expressed with normal JSX conditions:

```tsx
const analysis = ctx.outputMaybe(outputs.analysis, { nodeId: "analyze" });

return (
  <Workflow name="code-review">
    <Task id="analyze" output={outputs.analysis}>...</Task>
    {analysis ? (
      <Task id="fix" output={outputs.fix}>...</Task>
    ) : null}
  </Workflow>
);
```

### createSmithers — Schema Registry

Each Zod schema passed to `createSmithers` becomes a named, auto-created SQLite output table. Returns `Workflow`, `Task`, `smithers`, `outputs`, `tables`, `useCtx`.

```ts
const { Workflow, smithers, outputs, tables, useCtx } = createSmithers({
  analysis: z.object({ summary: z.string(), issues: z.array(z.string()) }),
  fix: z.object({ patch: z.string(), explanation: z.string() }),
  report: z.object({ title: z.string(), body: z.string() }),
});
```

`outputs` provides typed references (`outputs.analysis` instead of the string `"analysis"`). Typos become compile errors. `runId`, `nodeId`, and `iteration` columns are auto-added.

---

## Components Reference

### `<Workflow>`

Root container. Direct children execute sequentially (implicit `<Sequence>`).

| Prop | Type | Default | Description |
|---|---|---|---|
| `name` | `string` | required | Unique workflow name |
| `cache` | `boolean` | `false` | Enable per-node output caching |
| `children` | `ReactNode` | -- | Tasks and control-flow components |

### `<Task>`

Single executable node. Three modes:

**Agent mode** — `agent` provided; children become the prompt:
```tsx
<Task id="analyze" output={outputs.analysis} agent={claude}>
  {`Analyze the codebase in ${ctx.input.repo}`}
</Task>
```

**Compute mode** — children is a function, no `agent`:
```tsx
<Task id="validate" output={outputs.validation}>
  {async () => {
    const result = await $`bun test`.quiet();
    return { passed: result.exitCode === 0 };
  }}
</Task>
```

**Static mode** — children is a plain value:
```tsx
<Task id="config" output={outputs.config}>
  {{ environment: "production", debug: false }}
</Task>
```

#### Key Task Props

| Prop | Type | Default | Description |
|---|---|---|---|
| `id` | `string` | required | Stable node identity, must be unique |
| `output` | `ZodObject \| Table \| string` | required | Output destination |
| `outputSchema` | `ZodObject` | undefined | Expected output structure for validation |
| `agent` | `AgentLike \| AgentLike[]` | undefined | Agent or ordered fallback array |
| `fallbackAgent` | `AgentLike` | undefined | Single retry fallback |
| `deps` | `Record<string, OutputTarget>` | undefined | Typed render-time dependencies |
| `needs` | `Record<string, string>` | undefined | Named dependencies (keys=context keys, values=task IDs) |
| `dependsOn` | `string[]` | undefined | Explicit dependency on task IDs |
| `skipIf` | `boolean` | false | Skip this task |
| `needsApproval` | `boolean` | false | Pause for approval before executing |
| `async` | `boolean` | false | With needsApproval: unrelated downstream can continue |
| `timeoutMs` | `number` | undefined | Max execution time in ms |
| `retries` | `number` | Infinity | Retry attempts on failure |
| `noRetry` | `boolean` | false | Disable retries entirely |
| `retryPolicy` | `RetryPolicy` | exponential 1s | `{ backoff?: "fixed"\|"linear"\|"exponential", initialDelayMs? }` |
| `continueOnFail` | `boolean` | false | Workflow continues even if task fails |
| `cache` | `CachePolicy` | undefined | `{ by?: fn, version?: string }` |
| `allowTools` | `string[]` | undefined | CLI-agent tool allowlist override |
| `scorers` | `ScorersMap` | undefined | Eval scorers for task output |
| `memory` | `TaskMemoryConfig` | undefined | Per-task memory integration |
| `heartbeatTimeoutMs` | `number` | undefined | Detect stalled tasks |
| `label` | `string` | undefined | Human-readable label |
| `meta` | `Record<string, unknown>` | undefined | Arbitrary metadata |

#### Deps (typed data handoff between tasks)

```tsx
<Task id="report" output={outputs.report} deps={{ analyze: outputs.analysis }}>
  {(deps) => `Write a report for ${deps.analyze.summary}`}
</Task>
```

### `<Sequence>`

Run children one after another in source order.

```tsx
<Sequence>
  <Task id="fetch" output={outputs.fetch}>...</Task>
  <Task id="transform" output={outputs.transform}>...</Task>
</Sequence>
```

`<Workflow>` already sequences direct children implicitly. Explicit `<Sequence>` needed inside `<Parallel>`, `<Branch>`, `<Loop>`.

### `<Parallel>`

Run children concurrently.

| Prop | Type | Default | Description |
|---|---|---|---|
| `maxConcurrency` | `number` | Infinity | Max simultaneous children |
| `skipIf` | `boolean` | false | Skip entire group |

```tsx
<Parallel maxConcurrency={2}>
  <Task id="lint" output={outputs.lint}>...</Task>
  <Task id="typecheck" output={outputs.typecheck}>...</Task>
  <Task id="test" output={outputs.test}>...</Task>
</Parallel>
```

Combining Parallel and Sequential:

```tsx
<Parallel>
  <Sequence>
    <Task id="build-web" .../>
    <Task id="deploy-web" .../>
  </Sequence>
  <Sequence>
    <Task id="build-api" .../>
    <Task id="deploy-api" .../>
  </Sequence>
</Parallel>
```

### `<Branch>`

Conditional branching. Only the selected branch is mounted.

```tsx
<Branch
  if={ctx.output(outputs.test, { nodeId: "test" }).passed}
  then={<Task id="deploy" .../>}
  else={<Task id="notify" .../>}
/>
```

### `<Loop>`

Iterative loop. Re-executes children until `until` is true or `maxIterations` hit.

| Prop | Type | Default | Description |
|---|---|---|---|
| `id` | `string` | auto | Loop identifier |
| `until` | `boolean` | required | Stop condition, re-evaluated each iteration |
| `maxIterations` | `number` | 5 | Maximum iterations |
| `onMaxReached` | `"fail" \| "return-last"` | "return-last" | Behavior at limit |
| `continueAsNewEvery` | `number` | undefined | Checkpoint every N iterations for unbounded loops |

```tsx
<Loop until={latestReview?.approved === true} maxIterations={5}>
  <Sequence>
    <Task id="write" output={outputs.draft} agent={writer}>...</Task>
    <Task id="review" output={outputs.review} agent={reviewer}>...</Task>
  </Sequence>
</Loop>
```

Access previous iteration output with `ctx.latest()`:

```tsx
const latestReview = ctx.latest("review", "review");
const latestDraft = ctx.latest("draft", "write");
```

### `<Approval>`

First-class durable approval node. Pauses workflow until human approves or denies.

```tsx
import { Approval, approvalDecisionSchema } from "smithers-orchestrator";

<Approval
  id="approve-deploy"
  output={outputs.approval}
  request={{
    title: "Deploy to production?",
    summary: "Human review required.",
    metadata: { commitSha: ctx.input.sha },
  }}
  onDeny="continue"  // "fail" | "continue" | "skip"
/>
```

Produces an `ApprovalDecision`:
```ts
type ApprovalDecision = {
  approved: boolean;
  note: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
};
```

Supports `mode="select"` and `mode="rank"` for choosing among options.
Supports `allowedScopes`, `allowedUsers`, `autoApprove` for scoped/auto approvals.

### `<ApprovalGate>`

Conditional approval — requires sign-off only when `when` is true, auto-approves otherwise.

```tsx
<ApprovalGate
  id="deploy-approval"
  output={outputs.deployDecision}
  when={risk.level === "high"}
  request={{ title: "Approve high-risk deploy?" }}
  onDeny="fail"
/>
```

### `<HumanTask>`

Task where the human is the agent — enters JSON matching the output schema with validation retries.

```tsx
<HumanTask
  id="human-review"
  output={outputs.review}
  prompt="Review the PR. Provide: approved (boolean), comments (string), severity (low/medium/high)."
  maxAttempts={5}
  timeoutMs={86_400_000}
/>
```

### `<WaitForEvent>`

Durably suspend until a correlated external event arrives.

```tsx
<WaitForEvent
  id="wait-deploy"
  event="deploy.completed"
  correlationId={ctx.input.deployId}
  output={outputs.deployEvent}
  timeoutMs={600_000}
  onTimeout="fail"  // "fail" | "skip" | "continue"
/>
```

### `<Signal>`

Typed wrapper around `<WaitForEvent>` keyed by node id. Supports typed render callback:

```tsx
<Signal id="user-feedback" schema={outputs.feedback} async>
  {(feedback) => (
    <Task id="summarize" output={outputs.summary}>
      {{ upper: feedback.comment.toUpperCase() }}
    </Task>
  )}
</Signal>
```

### `<Timer>`

Durable sleep — suspends for a relative duration or until an absolute time.

```tsx
<Timer id="cooldown" duration="30s" />
<Timer id="wait-until" until={ctx.input.reminderAt} />
```

Duration strings: `"500ms"`, `"30s"`, `"5m"`, `"2h"`, `"7d"`.

### `<MergeQueue>`

Queue tasks so at most `maxConcurrency` run (defaults to 1).

```tsx
<MergeQueue maxConcurrency={2}>
  {items.map((it, i) => (
    <Task key={i} id={`t${i}`} output={outputs.out}>{{ value: i }}</Task>
  ))}
</MergeQueue>
```

### `<Worktree>`

Execute a subtree in a separate JJ/git worktree.

```tsx
<Worktree path="/tmp/smithers/wt-a" branch="feature">
  <Task id="build" output={outputs.out}>...</Task>
</Worktree>
```

### `<Subflow>`

Invoke a child workflow with its own retry, cache, and resume boundary.

```tsx
<Subflow
  id="run-child"
  workflow={childWorkflow}
  input={{ repo: "acme/app" }}
  output={outputs.childResult}
  mode="childRun"  // "childRun" | "inline"
  retries={2}
/>
```

### `<ContinueAsNew>`

End the current run and start fresh with carried state (prevents unbounded history growth).

```tsx
<ContinueAsNew state={{ cursor: nextCursor, count: count + 1 }} />
```

### `<Saga>`

Forward steps with registered compensations executed in reverse on failure.

```tsx
<Saga
  id="deploy"
  onFailure="compensate"  // "compensate" | "compensate-and-fail" | "fail"
  steps={[
    { id: "create-pr", action: <Task .../>, compensation: <Task .../> },
    { id: "deploy", action: <Task .../>, compensation: <Task .../> },
  ]}
/>
```

### `<TryCatchFinally>`

Workflow-scoped error boundaries.

```tsx
<TryCatchFinally
  try={<Sequence>...</Sequence>}
  catch={(error) => <Task id="recover" .../>}
  catchErrors={["TASK_TIMEOUT", "AGENT_CLI_ERROR"]}
  finally={<Task id="cleanup" .../>}
/>
```

### `<Aspects>`

Declarative cross-cutting concerns — token budgets, latency SLOs, cost tracking.

```tsx
<Aspects
  tokenBudget={{ max: 100_000, perTask: 25_000, onExceeded: "warn" }}
  costBudget={{ maxUsd: 5.00, onExceeded: "skip-remaining" }}
>
  <Task id="analyze" .../>
  <Task id="review" .../>
</Aspects>
```

---

## Composite Components (Higher-Level Patterns)

### `<Supervisor>`

Boss agent plans, delegates to parallel workers, reviews results, re-delegates failures.

```tsx
<Supervisor
  boss={boss}
  workers={{ coder, tester }}
  planOutput={outputs.plan}
  workerOutput={outputs.workerResult}
  reviewOutput={outputs.review}
  finalOutput={outputs.final}
  maxIterations={3}
  maxConcurrency={4}
  useWorktrees={false}
>
  Build the user authentication module with tests.
</Supervisor>
```

### `<ReviewLoop>`

Produce, review, fix, repeat until approved.

```tsx
<ReviewLoop
  producer={coder}
  reviewer={reviewer}
  produceOutput={outputs.code}
  reviewOutput={outputs.review}
  maxIterations={3}
>
  Implement a REST API for user authentication.
</ReviewLoop>
```

### `<Kanban>`

Process items through columns with pluggable ticket source.

```tsx
<Kanban
  columns={[
    { name: "triage", agent: triageAgent, output: outputs.triage },
    { name: "work", agent: workerAgent, output: outputs.work },
    { name: "review", agent: reviewAgent, output: outputs.review },
  ]}
  useTickets={() => tickets}
  maxConcurrency={2}
  until={allDone}
  maxIterations={3}
/>
```

### `<Panel>`

Parallel specialist agents review same input, moderator synthesizes.

```tsx
<Panel
  panelists={[
    { agent: securityAgent, role: "Security Reviewer" },
    { agent: qualityAgent, role: "Code Quality Reviewer" },
  ]}
  moderator={moderatorAgent}
  panelistOutput={outputs.review}
  moderatorOutput={outputs.synthesis}
  strategy="vote"  // "synthesize" | "vote" | "consensus"
  minAgree={2}
>
  Review the changes.
</Panel>
```

### `<CheckSuite>`

Parallel checks with auto-aggregated pass/fail verdict.

```tsx
<CheckSuite
  checks={[
    { id: "lint", agent: lintAgent },
    { id: "test", agent: testAgent },
  ]}
  verdictOutput={outputs.verdict}
  strategy="all-pass"  // "all-pass" | "majority" | "any-pass"
/>
```

### `<EscalationChain>`

Sequential agent escalation with optional human fallback.

```tsx
<EscalationChain
  id="support"
  escalationOutput={outputs.escalation}
  humanFallback
  levels={[
    { agent: fastAgent, output: outputs.tier1, escalateIf: (r) => r.confidence < 0.7 },
    { agent: powerAgent, output: outputs.tier2, escalateIf: (r) => r.confidence < 0.9 },
  ]}
>
  Resolve this ticket.
</EscalationChain>
```

### `<Debate>`

Adversarial multi-round debate between proposer/opponent, then judge verdict.

### `<Optimizer>`

Generate, evaluate, improve in a loop with score convergence.

### `<ContentPipeline>`

Progressive content refinement through explicit stages.

### `<ClassifyAndRoute>`

Classify items into categories then route each to a category-specific agent.

### `<GatherAndSynthesize>`

Parallel data collection followed by synthesis into a unified result.

### `<ScanFixVerify>`

Scan for problems, fix in parallel, verify, report.

### `<Poller>`

Poll an external condition with configurable backoff.

### `<DriftDetector>`

Capture state, compare to baseline, alert on meaningful drift.

### `<Runbook>`

Sequential steps with risk classification — auto-executes safe steps, gates risky ones.

### `<DecisionTable>`

Structured deterministic routing replacing nested Branches with flat rule table.

### `<Sandbox>`

Run a child workflow inside an isolated execution environment (Docker, Bubblewrap, Codeplane).

---

## Workflow State & Context API

### ctx — The Context Object

| Method | Returns | Use case |
|---|---|---|
| `ctx.output(schema, { nodeId })` | `T` (throws if missing) | Inside Sequence where upstream guaranteed |
| `ctx.outputMaybe(schema, { nodeId })` | `T \| undefined` | Conditional rendering / gating |
| `ctx.latest(table, nodeId)` | `T \| undefined` | Inside loops, most recent iteration |
| `ctx.latestArray(value, schema)` | `T[]` | Parse JSON array, validate elements |
| `ctx.iterationCount(table, nodeId)` | `number` | How many iterations completed |
| `ctx.input` | Input object | Immutable workflow input |
| `ctx.auth` | `RunAuthContext \| null` | Authentication context |
| `ctx.iteration` | `number` | Current loop iteration (0-indexed) |

### Data Flow Between Tasks

Tasks communicate through persisted outputs and re-renders:

```tsx
export default smithers((ctx) => {
  const analysis = ctx.outputMaybe(outputs.analysis, { nodeId: "analyze" });

  return (
    <Workflow name="pipeline">
      <Task id="analyze" output={outputs.analysis} agent={analyst}>
        {`Analyze ${ctx.input.repo}`}
      </Task>
      {analysis ? (
        <Task id="fix" output={outputs.fix} agent={coder}>
          {`Fix these issues: ${analysis.issues.join(", ")}`}
        </Task>
      ) : null}
    </Workflow>
  );
});
```

### Iteration State (Loops)

Each loop iteration produces separate output rows keyed by `(runId, nodeId, iteration)`. Use `ctx.latest()` to feed one iteration into the next.

---

## Execution Model

### Five-Phase Cycle

```
1. Render    build a frame from JSX + current context
2. Extract   turn mounted nodes into task descriptors
3. Schedule  find ready tasks whose dependencies are satisfied
4. Execute   run agent, compute, or static tasks
5. Persist   write outputs, attempts, events, and frame state
             -> render again until terminal
```

### Task States

| State | Meaning |
|---|---|
| `pending` | Known but not yet runnable |
| `in-progress` | Currently executing |
| `finished` | Persisted successfully |
| `failed` | Terminal failure after retries exhausted |
| `waiting-approval` | Blocked on approval |
| `waiting-event` | Blocked on external signal |
| `waiting-timer` | Suspended until timer fires |
| `cancelled` | Interrupted |
| `skipped` | Not mounted or bypassed |

### Resume Semantics

When you run with `resume: true`, Smithers loads prior state, renders with persisted outputs in `ctx`, skips tasks with valid output rows, and continues from the first unfinished work.

### Determinism

Stable `id` props identify tasks durably. Renaming an ID creates a new node; the old output is orphaned.

---

## Suspend and Resume

### The Durability Contract

> A completed task is never re-executed. When a workflow resumes, it picks up from the first incomplete task.

Every completed task writes its output to SQLite immediately. Approval gates survive restarts. Loop iteration state is preserved.

### Three Ways Workflows Pause

1. **Crash Recovery** — Stale in-progress attempts (>15 min) auto-cancelled on resume
2. **Approval Gates** — `waiting-approval` until human decides
3. **Manual Cancellation** — Cancel now, resume later

### What Gets Skipped on Resume

| Node state | Behavior on resume |
|---|---|
| `finished` | Skipped |
| `skipped` | Remains skipped |
| `failed` (retries exhausted) | Stays failed |
| `in-progress` (stale >15 min) | Cancelled, retried as pending |
| `pending` | Scheduled for execution |
| `waiting-approval` | Stays waiting |

---

## Agents and Tools

### SDK Agents (API billing)

```ts
import { AnthropicAgent, OpenAIAgent, tools } from "smithers-orchestrator";
import { stepCountIs } from "ai";

const claude = new AnthropicAgent({
  model: "claude-opus-4-6",
  tools,
  instructions: "You are a careful planner.",
  stopWhen: stepCountIs(40),
});

const codex = new OpenAIAgent({
  model: "gpt-5.3-codex",
  tools,
  instructions: "You are a precise implementation agent.",
  stopWhen: stepCountIs(40),
});
```

### CLI Agents (subscription-based)

```ts
import { ClaudeCodeAgent, CodexAgent, GeminiAgent, PiAgent, KimiAgent } from "smithers-orchestrator";

const claude = new ClaudeCodeAgent({
  model: "claude-opus-4-6",
  systemPrompt: SYSTEM_PROMPT,
  dangerouslySkipPermissions: true,
  timeoutMs: 30 * 60 * 1000,
});

const codex = new CodexAgent({
  model: "gpt-5.3-codex",
  systemPrompt: SYSTEM_PROMPT,
  yolo: true,
  config: { model_reasoning_effort: "high" },
  timeoutMs: 30 * 60 * 1000,
});
```

### Agent Fallback Chains

```tsx
<Task id="implement" output={outputs.implement} agent={[codex, claude]} retries={2}>
  Implement the feature.
</Task>
```

### Built-in Tools

```ts
import { tools, read, write, edit, grep, bash } from "smithers-orchestrator";
```

| Tool | Purpose |
|---|---|
| `read` | Read a file |
| `write` | Write a file |
| `edit` | Apply unified diff patch |
| `grep` | Search files with regex (ripgrep) |
| `bash` | Execute shell command |

All sandboxed to `rootDir`. Network blocked by default in `bash`.

### Custom Tools (defineTool)

```ts
import { defineTool } from "smithers-orchestrator";
import { z } from "zod";

const placeOrder = defineTool({
  name: "wholefoods.place_order",
  description: "Place a grocery order",
  schema: z.object({ sku: z.string() }),
  sideEffect: true,
  idempotent: false,
  async execute(args, ctx) {
    return await wholeFoods.placeOrder({ sku: args.sku, idempotencyKey: ctx.idempotencyKey });
  },
});
```

`sideEffect: true` + `idempotent: false` — Smithers warns on retry and provides stable `ctx.idempotencyKey`.

### Dual-Agent Setup Pattern

```ts
const USE_CLI = process.env.USE_CLI_AGENTS !== "0";
export const claude = USE_CLI ? claudeCli : claudeApi;
export const codex = USE_CLI ? codexCli : codexApi;
```

---

## Structured Output

Every `<Task>` produces structured output validated against a Zod schema.

### Validation Flow

1. JSON extraction (structured output, raw JSON, code-fenced, balanced-brace)
2. Auto-populated column stripping (`runId`, `nodeId`, `iteration`)
3. Schema validation against Zod
4. Auto-retry on failure (up to 2 retries within same attempt with Zod error feedback)
5. Persistence on success

---

## Error Handling

| Mechanism | Prop | Effect |
|---|---|---|
| Retries | `retries={N}` | Retry N times. Default: Infinity with exponential backoff |
| No retry | `noRetry` | Disable retries |
| Retry backoff | `retryPolicy` | fixed/linear/exponential |
| Timeout | `timeoutMs={N}` | Fail attempt after N ms |
| Continue on fail | `continueOnFail` | Workflow continues |
| Skip | `skipIf={bool}` | Skip at render time |
| Branch | `<Branch if={...}/>` | Route to different tasks |

---

## Data Model

### Three Kinds of Data (Kept Separate)

1. **Run input** — `ctx.input`, persisted once, immutable
2. **Task outputs** — Your domain data, one table per schema key
3. **Internal metadata** — `_smithers_*` tables (runs, nodes, attempts, frames, approvals, events, cache, etc.)

### Output Identity

Each row keyed by `(runId, nodeId, iteration)`.

### Internal Tables

| Table | Purpose |
|---|---|
| `_smithers_runs` | Run metadata, status, heartbeat |
| `_smithers_nodes` | Per-node state |
| `_smithers_attempts` | Every execution attempt |
| `_smithers_frames` | Rendered JSX tree snapshots |
| `_smithers_approvals` | Approval requests and decisions |
| `_smithers_events` | Sequential event journal |
| `_smithers_cache` | Cached task outputs |
| `_smithers_tool_calls` | Tool invocation log |
| `_smithers_scorers` | Scorer results |
| `_smithers_signals` | Inbound signals |
| `_smithers_cron` | Cron schedules |
| `_smithers_human_requests` | Human-in-the-loop requests |
| `_smithers_vectors` | RAG vector store |
| `_smithers_ralph` | Loop iteration state |
| `_smithers_snapshots` | Time-travel snapshots |
| `_smithers_branches` | Fork relationships |

---

## CLI Reference

### Essential Commands

| Command | Purpose |
|---|---|
| `init` | Install `.smithers/` workflow pack |
| `up <workflow>` | Start or resume a workflow |
| `ps` | List runs |
| `inspect <runId>` | Structured run state |
| `logs <runId>` | Lifecycle events |
| `chat <runId>` | Agent transcripts |
| `why <runId>` | Explain why blocked |
| `approve <runId>` | Approve pending gate |
| `deny <runId>` | Deny pending gate |
| `signal <runId> <name>` | Deliver signal |
| `cancel <runId>` | Cancel run |
| `down` | Cancel all runs |
| `node <nodeId>` | Node detail |
| `graph <workflow>` | Preview graph |
| `workflow run <name>` | Run discovered workflow |
| `workflow list` | List discovered workflows |

### `up` Key Options

| Option | Default | Description |
|---|---|---|
| `--detach`, `-d` | false | Background mode |
| `--run-id`, `-r` | auto | Explicit run ID |
| `--resume` | false | Resume existing run |
| `--force` | false | Resume even if marked running |
| `--input`, `-i` | -- | Input JSON string |
| `--max-concurrency` | 4 | Max parallel tasks |
| `--root` | workflow dir | Tool sandbox root |
| `--hot` | false | Hot reload |
| `--serve` | false | Start HTTP server alongside |
| `--port` | 7331 | HTTP server port |
| `--log` | true | NDJSON event log |

### Run Statuses

| Status | Meaning |
|---|---|
| `finished` | All tasks completed |
| `failed` | Task failed after retries |
| `waiting-approval` | Paused at approval gate |
| `waiting-event` | Waiting for signal |
| `waiting-timer` | Suspended on timer |
| `cancelled` | Stopped |
| `continued` | Ended via ContinueAsNew |

### Exit Codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Execution failure |
| 2 | Cancelled |
| 3 | Waiting-approval |
| 4 | Invalid arguments |

---

## runWorkflow — Programmatic API

```ts
import { runWorkflow } from "smithers-orchestrator";
import workflow from "./workflow";

const result = await runWorkflow(workflow, {
  input: { description: "Fix auth bug" },
  runId: "my-run",
  maxConcurrency: 4,
  onProgress: (event) => { /* SmithersEvent */ },
  signal: abortController.signal,
  resume: false,
  rootDir: "/my-project",
  allowNetwork: false,
  hot: true,
});

// result: { runId, status, output?, error? }
```

### RunResult

```ts
type RunResult = {
  runId: string;
  status: "finished" | "failed" | "cancelled" | "continued" | "waiting-approval" | "waiting-event" | "waiting-timer";
  output?: unknown;  // populated only when schema has key named "output"
  error?: unknown;
};
```

---

## Server Integration

### HTTP Server (Multi-Workflow)

```ts
import { startServer } from "smithers-orchestrator";
const server = startServer({ port: 7331, db, authToken: "sk-secret", rootDir: process.cwd() });
```

Key routes:
- `POST /v1/runs` — Start/resume workflow
- `GET /v1/runs/:runId` — Run status
- `GET /v1/runs/:runId/events` — SSE event stream
- `POST /v1/runs/:runId/nodes/:nodeId/approve` / `deny`
- `GET /v1/runs` — List all runs
- `GET /v1/approvals` — List pending approvals
- `POST /v1/runs/:runId/signals/:signalName` — Deliver signal

### Serve Mode (Single-Workflow)

```bash
smithers up workflow.tsx --serve --port 3000
```

Routes: `/`, `/events`, `/approve/:nodeId`, `/deny/:nodeId`, `/cancel`, `/health`

### Gateway (Headless Control Plane)

Long-lived remote control for bots, dashboards, webhook receivers, schedulers.

```ts
import { Gateway } from "smithers-orchestrator";

const gateway = new Gateway({
  auth: { mode: "token", tokens: { "op-token": { role: "operator", scopes: ["*"] } } },
});

gateway.register("deploy", deployWorkflow, { schedule: "0 8 * * 1-5" });
await gateway.listen({ port: 7331 });
```

WebSocket RPC protocol + `POST /rpc` HTTP fallback.

Key RPC methods: `runs.create`, `runs.get`, `runs.list`, `runs.cancel`, `approvals.list`, `approvals.decide`, `signals.send`, `cron.add`, `cron.list`, `cron.trigger`.

Auth modes: `token`, `jwt`, `trusted-proxy`.

Cron triggers supported via `gateway.register("name", workflow, { schedule: "..." })` or `cron.add` RPC.

### MCP Server

```bash
smithers --mcp
```

Exposes Smithers as a Model Context Protocol stdio server. Tools: `list_workflows`, `run_workflow`, `list_runs`, `get_run`, `watch_run`, `explain_run`, `list_pending_approvals`, `resolve_approval`, `get_node_detail`, `revert_attempt`, `list_artifacts`, `get_chat_transcript`, `get_run_events`.

---

## Events

Events emitted throughout a run via `onProgress` and persisted to NDJSON logs and `_smithers_events` table.

### Key Event Types

| Event | When |
|---|---|
| `RunStarted` / `RunFinished` / `RunFailed` / `RunCancelled` | Run lifecycle |
| `NodeStarted` / `NodeFinished` / `NodeFailed` / `NodeCancelled` / `NodeSkipped` | Task lifecycle |
| `NodeRetrying` | Before retry |
| `NodeWaitingApproval` / `NodeWaitingTimer` | Suspension |
| `ApprovalRequested` / `ApprovalGranted` / `ApprovalDenied` | Approval lifecycle |
| `ToolCallStarted` / `ToolCallFinished` | Tool invocations |
| `NodeOutput` | Streaming agent text |
| `TokenUsageReported` | Token usage |
| `FrameCommitted` | Render frame persisted |
| `TimerCreated` / `TimerFired` / `TimerCancelled` | Timer lifecycle |
| `WorkflowReloaded` / `WorkflowReloadFailed` | Hot reload |
| `ScorerStarted` / `ScorerFinished` / `ScorerFailed` | Eval scoring |
| `RunContinuedAsNew` / `RunForked` / `ReplayStarted` | Time travel |
| `SandboxCreated` / `SandboxCompleted` / `SandboxFailed` | Sandbox lifecycle |

---

## Caching

Step-level caching. Declare what matters in the cache key:

```tsx
<Task
  id="summarize"
  output={outputs.summary}
  agent={summarizer}
  cache={{
    by: ({ analysis }) => ({ summary: analysis.summary }),
    version: "summary-v1",
  }}
>
  ...
</Task>
```

Cache validation: cached payload re-validated against current output schema before reuse.

---

## Time Travel

Smithers captures snapshots at every frame commit. You can:
- `smithers diff run-123:3 run-123:7` — Compare two snapshots
- `smithers replay workflow.tsx --run-id run-123 --frame 5` — Fork and resume from a frame
- `smithers fork workflow.tsx --run-id run-123 --frame 5` — Fork without executing
- `smithers timeline run-123 --tree` — View execution history with forks
- `smithers revert workflow.tsx --run-id run-123 --node-id analyze` — Restore workspace to attempt state
- `smithers timetravel workflow.tsx --run-id run-123 --node-id implement --resume true` — Atomic DB+VCS revert
- `smithers retry-task workflow.tsx --run-id run-123 --node-id implement` — Retry specific task

---

## Scorers / Evals

Attach evaluation functions to tasks. Scores persisted to `_smithers_scorers`.

```tsx
import { schemaAdherenceScorer, latencyScorer, relevancyScorer } from "smithers-orchestrator/scorers";

<Task
  id="analyze"
  agent={claude}
  output={outputs.analysis}
  scorers={{
    schema: { scorer: schemaAdherenceScorer() },
    latency: { scorer: latencyScorer({ targetMs: 5000, maxMs: 30000 }) },
    relevancy: { scorer: relevancyScorer(judge), sampling: { type: "ratio", rate: 0.2 } },
  }}
>
  ...
</Task>
```

Built-in: `schemaAdherenceScorer`, `latencyScorer`, `relevancyScorer`, `toxicityScorer`, `faithfulnessScorer`.

Custom: `createScorer({ id, name, score: async ({ output }) => ({ score, reason }) })`.

LLM-as-judge: `llmJudge({ id, name, judge, instructions, promptTemplate })`.

---

## Cross-Run Memory

Three layers: working memory (key-value facts), message history (ordered threads), semantic recall (vector search).

```tsx
<Task
  id="review"
  agent={reviewer}
  output={outputs.analysis}
  memory={{
    recall: { namespace: { kind: "workflow", id: "code-review" }, topK: 3 },
    remember: { namespace: { kind: "workflow", id: "code-review" }, key: "last-review" },
  }}
>
  Review the code.
</Task>
```

---

## Observability

- Persisted lifecycle events (NDJSON + SQLite)
- OpenTelemetry spans and metrics (OTLP export)
- Built-in Prometheus `/metrics` endpoint
- Local Grafana/Prometheus/Tempo stack via Docker Compose

---

## Project Structure (Production)

```
scripts/my-workflow/
  workflow.tsx          # Root — thin, just composition
  smithers.ts           # createSmithers() + schema registry
  agents.ts             # Agent definitions
  config.ts             # Shared constants
  system-prompt.ts      # System prompt from MDX + docs
  preload.ts / bunfig.toml
  package.json / tsconfig.json
  run.sh
  components/
    index.ts            # Re-export all
    Discover.tsx / .schema.ts / .mdx
    Implement.tsx / .schema.ts / .mdx
    Validate.tsx / .schema.ts / .mdx
    Review.tsx / .schema.ts / .mdx
    Report.tsx / .schema.ts / .mdx
    ValidationLoop.tsx
    TicketPipeline.tsx
  prompts/
    system-prompt.mdx
    *.md
```

### Principles

- MDX prompts separated from orchestration logic
- Schema files per step with Zod
- One component per step, composable, independently testable
- Thin `workflow.tsx` — root file only composes
- Shared `agents.ts` — single place to configure and swap models

### Task ID Naming Conventions

- Static tasks: `id="analyze"`, `id="report"`
- Dynamic tasks: `id={`${ticket.id}:implement`}`
- Loop tasks: same ID, differentiated by `iteration` column

---

## Best Practices

1. **Give agents big, coherent tasks** — Every task boundary is a context boundary
2. **Use measurable stop conditions for loops** — Not subjective judgment
3. **Ask for validation in prompts** — Be explicit about what to verify
4. **Request structured reports** — Design schemas to capture actionable data
5. **Mark side-effect tools** — `sideEffect: true` for external mutations
6. **Design for resumability** — Deterministic IDs, idempotent tasks
7. **Set reasonable timeouts and retry limits** — Guard against hangs
8. **Keep prompts and schemas separate from logic** — Separate concerns

---

## Implement-Review Loop Pattern

The recommended pattern for production workflows:

1. **Implement** — Agent writes code (preferably Codex)
2. **Validate** — Separate agent runs tests
3. **Review** — Two agents review in parallel (Claude + Codex)
4. **ReviewFix** — Agent addresses review issues

Loop repeats until both reviewers approve or `maxIterations` hit.

```tsx
function ValidationLoop({ ticket }) {
  const ctx = useCtx();
  const claudeReview = ctx.latest(tables.review, `${ticket.id}:review-claude`);
  const codexReview = ctx.latest(tables.review, `${ticket.id}:review-codex`);
  const allApproved = !!claudeReview?.approved && !!codexReview?.approved;

  return (
    <Loop id={`${ticket.id}:loop`} until={allApproved} maxIterations={3}>
      <Sequence>
        <Implement ticket={ticket} />
        <Validate ticket={ticket} />
        <Review ticket={ticket} />
        <ReviewFix ticket={ticket} />
      </Sequence>
    </Loop>
  );
}
```

---

## Dynamic Ticket Discovery

For large projects: agent explores codebase, generates tickets at runtime.

```tsx
export default smithers((ctx) => {
  const discoverOutput = ctx.latest(tables.discover, "discover");
  const unfinishedTickets = ctx
    .latestArray(discoverOutput?.tickets, Ticket)
    .filter((t) => !ctx.latest(tables.report, `${t.id}:report`));

  return (
    <Workflow name="my-project">
      <Sequence>
        <Branch if={unfinishedTickets.length === 0} then={<Discover />} />
        {unfinishedTickets.map((ticket) => (
          <TicketPipeline key={ticket.id} ticket={ticket} />
        ))}
      </Sequence>
    </Workflow>
  );
});
```

---

## Hot Reload

```bash
smithers up workflow.tsx --hot true
```

Edit prompts, config, agents, or component structure while running. In-flight tasks keep original code; new tasks use updated definition. Schema changes require restart.

---

## Model Selection Guide

| Task Type | Recommended Model |
|---|---|
| Implementing code | Codex (gpt-5.3-codex) |
| Reviewing code | Claude Opus + Codex (parallel) |
| Research and planning | Claude Opus |
| Running tests / validation | Codex |
| Simple tool calls | Claude Sonnet |
| Report generation | Sonnet or Opus |

---

## External Workflows (Python)

Build workflows from non-TSX sources using the host node JSON protocol.

```ts
import { createPythonWorkflow } from "smithers-orchestrator/external";

const workflow = createPythonWorkflow({
  scriptPath: "./workflow.py",
  agents: { claude: myClaudeAgent },
});
```

Python script reads `SerializedCtx` from stdin, writes `HostNodeJson` tree to stdout. Pydantic schemas auto-discovered and converted to Zod.

---

## renderFrame — Preview Without Executing

```ts
import { renderFrame } from "smithers-orchestrator";

const snapshot = await renderFrame(workflow, {
  runId: "preview",
  iteration: 0,
  input: { description: "Fix bug" },
  outputs: {},
});
// snapshot.tasks, snapshot.xml
```

---

## Key Type Reference

### RunOptions (subset)

| Field | Type | Default | Description |
|---|---|---|---|
| `input` | `Record<string, unknown>` | required | Input data |
| `runId` | `string` | auto | Run identifier |
| `resume` | `boolean` | false | Resume existing run |
| `maxConcurrency` | `number` | 4 | Max parallel tasks |
| `onProgress` | `(e: SmithersEvent) => void` | -- | Event callback |
| `signal` | `AbortSignal` | -- | Cancellation |
| `rootDir` | `string` | -- | Sandbox root |
| `allowNetwork` | `boolean` | false | bash network access |
| `hot` | `boolean \| HotReloadOptions` | -- | Hot reload |
| `auth` | `RunAuthContext` | -- | Auth context (`ctx.auth`) |

### SmithersError

```ts
type SmithersError = {
  code: SmithersErrorCode;
  message: string;
  summary: string;
  docsUrl: string;
  details?: Record<string, unknown>;
};
```

### Common Error Codes

| Code | When |
|---|---|
| `INVALID_INPUT` | Input fails validation |
| `TASK_TIMEOUT` | Task exceeds timeout |
| `AGENT_CLI_ERROR` | CLI agent fails |
| `DUPLICATE_ID` | Two nodes with same id |
| `MISSING_OUTPUT` | ctx.output() for missing node |
| `DB_WRITE_FAILED` | SQLite write fails |

---
---

# PART 2: Paperclip Architecture (The Product We're Cloning)

---

## What Paperclip Is

Paperclip is an open-source orchestration platform for autonomous AI companies. It's a control plane that manages teams of AI agents as employees within a company structure — with org charts, roles, reporting lines, task assignment, budgets, approval gates, and real-time observability.

It is **not** an agent framework or chatbot. It's the operating system for running a company staffed by AI agents.

### Core Architecture

```
┌─────────┐    ┌──────────────────┐    ┌──────────────┐
│   CLI   │    │    React UI      │    │  Agent       │
│ (paperclipai)│    │  (Vite + React)  │    │  Runtimes    │
└────┬────┘    └────────┬─────────┘    │  (Claude,    │
     │                  │              │   Codex, etc) │
     │        REST + WebSocket         └──────┬───────┘
     └──────────┬───────┘                     │
           ┌────▼─────────────────────────────▼──┐
           │         Express API Server          │
           │  (routes → services → adapters)     │
           └────────────┬────────────────────────┘
                        │
                ┌───────▼───────┐
                │  PostgreSQL   │
                │  (Drizzle ORM)│
                └───────────────┘
```

### Tech Stack

- **Backend**: Node.js, TypeScript, Express.js
- **Database**: PostgreSQL (Drizzle ORM), embedded PostgreSQL for dev/local
- **Frontend**: React 18+, Vite, TailwindCSS
- **Auth**: Better Auth (session management)
- **Real-time**: WebSockets (live-events-ws)
- **Storage**: Pluggable (S3, local file system)
- **Plugins**: Custom worker-based sandboxing with event bus

### Folder Structure

```
paperclip/
├── server/              # Node.js Express REST API + orchestration logic
│   ├── routes/          #   29 API route modules
│   ├── services/        #   75+ service modules
│   ├── adapters/        #   Process & HTTP adapter runtime abstraction
│   └── realtime/        #   WebSocket server for live events
├── ui/                  # React + Vite dashboard
├── packages/
│   ├── db/              # Drizzle ORM schema (50+ tables), migrations
│   ├── shared/          # Shared TypeScript types, Zod validators, constants
│   ├── adapters/        # Agent adapter implementations (claude-local, codex-local, etc.)
│   ├── adapter-utils/   # Shared adapter utilities
│   ├── plugins/         # Plugin system (SDK, examples, scaffolding)
│   └── mcp-server/      # MCP protocol integration
├── cli/                 # `paperclipai` CLI (onboarding, config)
├── doc/                 # Strategic docs (GOAL, PRODUCT, SPEC)
├── tests/               # E2E / smoke tests
└── docker/              # Docker setup
```

---

## Concept Mapping: Paperclip → Smithers

| Paperclip Concept | What it does | Smithers Primitive | How to implement |
|---|---|---|---|
| **Company** | Multi-tenant root entity, all data scoped | Workflow input + SQLite DB per company (or company-scoped tables) | Each company gets its own `createSmithers()` registry or a company-scoped workflow |
| **Agent** | AI employee with role, adapter, budget | `ClaudeCodeAgent`, `CodexAgent`, etc. + metadata tables | Agents defined in `agents.ts`, agent metadata/state in custom output tables |
| **Issue / Task** | Unit of work assigned to an agent | `<Task>` + issue tracking output tables | Issues are rows in a custom Drizzle table; `<Task>` executes them |
| **Heartbeat** | Scheduled agent wake-up cycle | `<Loop>` + `<Timer>` + cron | Outer `<Loop>` polls for ready issues, inner tasks execute them |
| **Adapter** | How an agent runtime is invoked | CLI/SDK agent wrappers | `ClaudeCodeAgent`, `CodexAgent`, `GeminiAgent`, etc. |
| **Budget** | Per-agent/project spend limits | `<Aspects>` token/cost budgets + custom budget tables | `<Aspects costBudget={...}>` wrapping agent tasks + budget policy tables |
| **Approval Gate** | Human governance checkpoint | `<Approval>`, `<ApprovalGate>`, `<HumanTask>` | Explicit `<Approval>` nodes in workflow |
| **Project** | Strategic initiative grouping issues | Custom output table + workflow composition | Project metadata table, issues linked by projectId |
| **Goal** | Hierarchical objective (company→team→agent→task) | Custom output tables | Goals table with self-referential parentId |
| **Routine** | Recurring scheduled automation | `<Loop>` + `<Timer>` + cron triggers | Gateway cron schedule or `<Loop>` with `<Timer>` intervals |
| **Execution Workspace** | Runtime environment (project dir, env vars) | `<Worktree>` + `<Sandbox>` | `<Worktree>` for git isolation, env vars via agent config |
| **Cost Event** | Token usage / spend record | Scorer + custom tables + `TokenUsageReported` events | Listen to events, persist cost rows, aggregate |
| **Org Chart** | Agent reporting hierarchy | Custom table with `reportsTo` self-reference | Agents table with reportsTo FK |
| **Real-time Events** | Live WebSocket updates | Gateway WebSocket + `onProgress` events | Gateway streams events to connected clients |
| **Plugin** | Extensibility (tools, UI, hooks) | `defineTool()` + custom tools | Custom tools registered with agents |
| **Company Portability** | Export/import org structures | Custom workflow + serialization | Workflow that reads/writes company state |
| **Activity Log** | Audit trail of all mutations | `_smithers_events` + custom activity table | Events auto-persisted; extend with custom activity rows |
| **Agent Config Versioning** | Rollback agent configuration | Custom table with version history | Config revisions table, latest-wins query |
| **Session Persistence** | Stateful agent conversations across runs | CLI agent session IDs + `agentRuntimeState` | `ClaudeCodeAgent` with `resume`/`sessionId` + state table |

---

## Paperclip Domain Model — Complete Schema

### Companies

```
Table: companies
- id (uuid, PK)
- name (text, notNull)
- description (text, nullable)
- status: "active" | "paused" | "archived" (default: "active")
- pauseReason: "manual" | "budget" | "system" (nullable)
- pausedAt (timestamp, nullable)
- issuePrefix (text, notNull, unique, default: "PAP")
- issueCounter (integer, default: 0)
- budgetMonthlyCents (integer, default: 0)
- spentMonthlyCents (integer, default: 0)
- requireBoardApprovalForNewAgents (boolean, default: true)
- brandColor (text, nullable)
- createdAt, updatedAt (timestamps)
```

### Agents

```
Table: agents
- id (uuid, PK)
- companyId (uuid, FK → companies)
- name (text, notNull)
- role: "ceo" | "cto" | "cmo" | "cfo" | "engineer" | "designer" | "pm" | "qa" | "devops" | "researcher" | "general"
- title (text, nullable)
- icon (text, nullable)
- status: "active" | "paused" | "idle" | "running" | "error" | "pending_approval" | "terminated"
- reportsTo (uuid, FK → agents, self-referential, nullable)
- capabilities (text, nullable)
- adapterType: "process" | "http" | "claude_local" | "codex_local" | "gemini_local" | "opencode_local" | "pi_local" | "cursor" | "openclaw_gateway"
- adapterConfig (jsonb, default: {})
- runtimeConfig (jsonb, default: {})
- budgetMonthlyCents (integer, default: 0)
- spentMonthlyCents (integer, default: 0)
- pauseReason: "manual" | "budget" | "system" (nullable)
- pausedAt (timestamp, nullable)
- permissions (jsonb, default: {}) — { canCreateAgents }
- lastHeartbeatAt (timestamp, nullable)
- metadata (jsonb, nullable)
- createdAt, updatedAt (timestamps)
```

### Agent Runtime State

```
Table: agent_runtime_state
- agentId (uuid, PK, FK → agents)
- companyId (uuid, FK)
- adapterType (text)
- sessionId (text, nullable) — for stateful adapters
- stateJson (jsonb, default: {})
- lastRunId, lastRunStatus (nullable)
- totalInputTokens, totalOutputTokens, totalCachedInputTokens (bigint, default: 0)
- totalCostCents (bigint, default: 0)
- lastError (text, nullable)
- createdAt, updatedAt (timestamps)
```

### Issues (Tasks/Work Items)

```
Table: issues
- id (uuid, PK)
- companyId (uuid, FK)
- projectId (uuid, FK → projects, nullable)
- goalId (uuid, FK → goals, nullable)
- parentId (uuid, self-referential, nullable) — subtasks
- title (text, notNull)
- description (text, nullable)
- status: "backlog" | "todo" | "in_progress" | "in_review" | "done" | "blocked" | "cancelled"
- priority: "critical" | "high" | "medium" | "low"
- assigneeAgentId (uuid, FK → agents, nullable)
- assigneeUserId (text, nullable)
- checkoutRunId (uuid, FK → heartbeat_runs, nullable) — atomic checkout
- executionRunId (uuid, FK → heartbeat_runs, nullable)
- executionLockedAt (timestamp, nullable)
- issueNumber (integer, nullable)
- identifier (text, unique, nullable) — e.g., "PAP-123"
- originKind: "manual" | "routine_execution"
- billingCode (text, nullable)
- assigneeAdapterOverrides (jsonb, nullable)
- executionPolicy (jsonb, nullable) — review/approval stages
- executionState (jsonb, nullable) — current stage tracking
- executionWorkspaceId (uuid, FK → execution_workspaces, nullable)
- startedAt, completedAt, cancelledAt (timestamps, nullable)
- createdAt, updatedAt (timestamps)
```

### Projects

```
Table: projects
- id (uuid, PK)
- companyId (uuid, FK)
- goalId (uuid, FK → goals, nullable)
- name (text, notNull)
- description (text, nullable)
- status: "backlog" | "planned" | "in_progress" | "completed" | "cancelled"
- leadAgentId (uuid, FK → agents, nullable)
- targetDate (date, nullable)
- color (text, nullable)
- env (jsonb, nullable) — shared env vars with secret bindings
- executionWorkspacePolicy (jsonb, nullable)
- createdAt, updatedAt (timestamps)
```

### Goals (Hierarchical)

```
Table: goals
- id (uuid, PK)
- companyId (uuid, FK)
- title (text, notNull)
- description (text, nullable)
- level: "company" | "team" | "agent" | "task"
- status: "planned" | "active" | "achieved" | "cancelled"
- parentId (uuid, self-referential, nullable)
- ownerAgentId (uuid, FK → agents, nullable)
- createdAt, updatedAt (timestamps)
```

### Heartbeat Runs (Execution History)

```
Table: heartbeat_runs
- id (uuid, PK)
- companyId (uuid, FK)
- agentId (uuid, FK → agents)
- invocationSource: "timer" | "assignment" | "on_demand" | "automation"
- triggerDetail: "manual" | "ping" | "callback" | "system" (nullable)
- status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "timed_out"
- startedAt, finishedAt (timestamps, nullable)
- error (text, nullable)
- exitCode (integer, nullable)
- signal (text, nullable) — Unix signal if process killed
- usageJson (jsonb, nullable) — token counts, costs
- resultJson (jsonb, nullable)
- sessionIdBefore, sessionIdAfter (text, nullable) — session continuity
- logStore (text, nullable), logRef (text, nullable) — log storage
- stdoutExcerpt, stderrExcerpt (text, nullable)
- processPid (integer, nullable)
- retryOfRunId (uuid, self-referential, nullable)
- processLossRetryCount (integer, default: 0)
- contextSnapshot (jsonb, nullable)
- createdAt, updatedAt (timestamps)
```

### Cost Events

```
Table: cost_events
- id (uuid, PK)
- companyId (uuid, FK)
- agentId (uuid, FK → agents)
- issueId, projectId, goalId (uuid, FK, nullable)
- heartbeatRunId (uuid, FK, nullable)
- billingCode (text, nullable)
- provider: text — "anthropic", "openai", "google", etc.
- biller: text (default: "unknown")
- billingType: "metered_api" | "subscription_included" | "subscription_overage" | "credits" | "fixed" | "unknown"
- model (text)
- inputTokens, cachedInputTokens, outputTokens (integer, default: 0)
- costCents (integer)
- occurredAt (timestamp)
- createdAt (timestamp)
```

### Budget Policies

```
Table: budget_policies
- id (uuid, PK)
- companyId (uuid, FK)
- scopeType: "company" | "agent" | "project"
- scopeId (uuid)
- metric: "billed_cents"
- windowKind: "calendar_month_utc" | "lifetime"
- amount (integer, default: 0)
- warnPercent (integer, default: 80)
- hardStopEnabled (boolean, default: true)
- isActive (boolean, default: true)
- Unique: (companyId, scopeType, scopeId, metric, windowKind)
```

### Budget Incidents

```
Table: budget_incidents
- id (uuid, PK)
- companyId, policyId (uuid, FK)
- scopeType, scopeId
- thresholdType: "soft" | "hard"
- amountLimit, amountObserved (integer)
- status: "open" | "resolved" | "dismissed"
- approvalId (uuid, FK → approvals, nullable)
- createdAt, updatedAt (timestamps)
```

### Routines (Scheduled Automation)

```
Table: routines
- id (uuid, PK)
- companyId (uuid, FK)
- projectId (uuid, FK, nullable)
- goalId, parentIssueId (uuid, FK, nullable)
- title (text)
- description (text, nullable)
- assigneeAgentId (uuid, FK, nullable)
- priority: "critical" | "high" | "medium" | "low"
- status: "active" | "paused" | "archived"
- concurrencyPolicy: "coalesce_if_active" | "always_enqueue" | "skip_if_active"
- catchUpPolicy: "skip_missed" | "enqueue_missed_with_cap"
- variables (jsonb, array of RoutineVariable)
- createdAt, updatedAt (timestamps)

Table: routine_triggers
- id (uuid, PK)
- routineId (uuid, FK)
- kind: "schedule" | "webhook" | "api"
- cronExpression (text, nullable)
- timezone (text, nullable)
- enabled (boolean)
- publicId (text, unique) — for webhook URLs
- signingMode: "bearer" | "hmac_sha256" | "github_hmac" | "none"
- nextRunAt, lastFiredAt (timestamps, nullable)

Table: routine_runs
- id (uuid, PK)
- routineId, triggerId (uuid, FK)
- source: "schedule" | "manual" | "api" | "webhook"
- status: "received" | "coalesced" | "skipped" | "issue_created" | "completed" | "failed"
- idempotencyKey (text, nullable)
- triggerPayload (jsonb, nullable)
- linkedIssueId (uuid, FK, nullable)
```

### Execution Workspaces

```
Table: execution_workspaces
- id (uuid, PK)
- companyId (uuid, FK)
- projectId (uuid, FK → projects)
- mode: "inherit" | "shared_workspace" | "isolated_workspace" | "operator_branch" | "reuse_existing" | "agent_default"
- strategyType: "project_primary" | "git_worktree" | "adapter_managed" | "cloud_sandbox"
- name (text)
- status: "active" | "idle" | "in_review" | "archived" | "cleanup_failed"
- cwd (text, nullable)
- repoUrl, baseRef, branchName (text, nullable)
- providerType: "local_fs" | "git_worktree" | "adapter_managed" | "cloud_sandbox"
- derivedFromExecutionWorkspaceId (uuid, self-referential, nullable)
- lastUsedAt, openedAt, closedAt (timestamps)
- metadata (jsonb, nullable)
```

### Approvals

```
Table: approvals
- id (uuid, PK)
- companyId (uuid, FK)
- type: "hire_agent" | "approve_ceo_strategy" | "budget_override_required" | "request_board_approval"
- status: "pending" | "revision_requested" | "approved" | "rejected" | "cancelled"
- requestedByAgentId (uuid, FK, nullable)
- requestedByUserId (text, nullable)
- decidedByUserId (text, nullable)
- title (text)
- description (text, nullable)
- metadata (jsonb, nullable)
- decidedAt (timestamp, nullable)
- notes (text, nullable)
- createdAt, updatedAt (timestamps)
```

### Issue Comments

```
Table: issue_comments
- id (uuid, PK)
- companyId, issueId (uuid, FK)
- authorAgentId (uuid, FK, nullable)
- authorUserId (text, nullable)
- createdByRunId (uuid, FK → heartbeat_runs, nullable)
- body (text)
- createdAt, updatedAt (timestamps)
```

### Plugins

```
Table: plugins
- id (uuid, PK)
- pluginKey (text, unique)
- packageName (text)
- version (text)
- categories (jsonb, array)
- manifestJson (jsonb) — full manifest
- status: "installed" | "loaded" | "error"
- packagePath (text, nullable)
- lastError (text, nullable)
```

---

## Key Domain Relationships

```
Company (root tenant)
├─→ Agents (employees)
│   ├─ reportsTo → Agent (org hierarchy)
│   ├─→ AgentRuntimeState (session, cumulative tokens/costs)
│   ├─→ HeartbeatRuns (execution history)
│   └─→ CostEvents (billing)
│
├─→ Issues (tasks)
│   ├─ parentId → Issue (subtasks)
│   ├─ assigneeAgentId → Agent
│   ├─ projectId → Project
│   ├─ goalId → Goal
│   ├─ executionRunId → HeartbeatRun
│   ├─ executionWorkspaceId → ExecutionWorkspace
│   ├─→ IssueComments
│   └─→ IssueExecutionDecisions (review/approval outcomes)
│
├─→ Projects
│   ├─ leadAgentId → Agent
│   ├─ goalId → Goal
│   ├─→ ProjectWorkspaces
│   ├─→ ExecutionWorkspaces
│   └─→ Issues
│
├─→ Goals (hierarchical: company → team → agent → task)
│   └─ parentId → Goal
│
├─→ Routines (automation)
│   ├─ assigneeAgentId → Agent
│   ├─→ RoutineTriggers (schedule, webhook, API)
│   └─→ RoutineRuns
│
├─→ BudgetPolicies (per company/agent/project)
│   └─→ BudgetIncidents
│
├─→ Approvals (governance gates)
│
└─→ HeartbeatRuns (all execution)
    ├─ agentId → Agent
    └─→ CostEvents
```

---

## Critical Invariants

1. **Company scoping** — Every entity has `companyId`. All queries filter by it. No cross-company data leakage.
2. **Single-assignee tasks** — Each issue has at most one assignee (agent or user) at a time.
3. **Atomic checkout** — Issue execution is mutually exclusive; `checkoutRunId` prevents double-execution.
4. **Approval gates** — Budget overrides and agent hiring require human approval.
5. **Budget hard-stop** — When spend exceeds limit, agent is auto-paused. Requires approval to resume.
6. **Activity logging** — All mutations logged for audit trail.
7. **Session persistence** — Stateful adapters preserve `sessionId` across heartbeats for context continuity.

---

## The Heartbeat Execution Loop

This is the core engine of Paperclip — how agents actually do work:

### Flow

1. **Wakeup request created** (timer, assignment, manual, automation)
   - Idempotency key prevents duplicates
   - Coalescence policy (skip, merge, or queue)

2. **Heartbeat run initiated** (status: queued → running)
   - Adapter selected from `agent.adapterType`
   - Config resolved: `adapterConfig` + secrets + project env
   - Execution workspace provisioned if needed

3. **Issue checkout** (atomic)
   - Find ready issues assigned to this agent
   - Set `checkoutRunId` to prevent double-execution
   - Set issue status to `in_progress`

4. **Context assembly**
   - Build agent instructions from: agent config + company goal + project context + issue details + previous comments
   - Include tool permissions and workspace info

5. **Adapter invocation**
   - Process adapter: spawn subprocess, capture stdout/stderr, stream logs
   - HTTP adapter: send webhook with payload
   - Session management: pass `sessionId` for continuity

6. **Result processing**
   - Parse exit code, signal, usage data
   - Extract tool calls, artifacts, decisions
   - Record in `resultJson` and `usageJson`

7. **Cost accounting**
   - Token counts → `CostEvent` record
   - Attribute to agent, issue, project, goal
   - Check budget policies: warn at soft threshold, pause at hard threshold
   - Auto-pause agent if budget exceeded

8. **Outcome handling**
   - Success: post summary comment on linked issue, update issue status
   - Failure: record error, attempt retry if configured
   - Mark run as succeeded/failed/cancelled

### Mapping to Smithers

```tsx
// The heartbeat loop as a Smithers workflow
export default smithers((ctx) => {
  const readyIssues = /* query for issues assigned to agent with status todo/backlog */;

  return (
    <Workflow name="heartbeat">
      <Loop until={false} maxIterations={1000} continueAsNewEvery={50}>
        <Sequence>
          {/* 1. Check for ready work */}
          <Task id="poll-issues" output={outputs.readyIssues}>
            {async () => { /* query DB for assigned issues */ }}
          </Task>

          {/* 2. Execute each issue */}
          {readyIssues?.map((issue) => (
            <Sequence key={issue.id}>
              {/* Atomic checkout */}
              <Task id={`${issue.id}:checkout`} output={outputs.checkout}>
                {async () => { /* set checkoutRunId, lock issue */ }}
              </Task>

              {/* Agent execution with budget guard */}
              <Aspects costBudget={{ maxUsd: agent.budgetMonthlyCents / 100 }}>
                <Task id={`${issue.id}:execute`} output={outputs.execution} agent={agentForIssue}>
                  {buildPromptFromIssue(issue)}
                </Task>
              </Aspects>

              {/* Cost recording */}
              <Task id={`${issue.id}:record-cost`} output={outputs.costEvent}>
                {async () => { /* persist cost event, check budget */ }}
              </Task>
            </Sequence>
          ))}

          {/* 3. Wait for next heartbeat interval */}
          <Timer id="heartbeat-interval" duration={ctx.input.heartbeatIntervalMs + "ms"} />
        </Sequence>
      </Loop>
    </Workflow>
  );
});
```

---

## Budget Enforcement Model

### Three-Tier Approach

| Tier | Threshold | Action |
|---|---|---|
| **Soft warning** | `observed / limit >= warnPercent` (default 80%) | Notify user, agent continues |
| **Hard stop** | `observed >= limit` | Auto-pause agent, create BudgetIncident, require approval to resume |
| **Override** | Human approves budget increase | Resume agent with new limit |

### Scopes

- **Company-level**: total spend across all agents
- **Agent-level**: per-agent monthly cap
- **Project-level**: per-project spend cap

### Window Types

- `calendar_month_utc`: resets on UTC month boundary
- `lifetime`: never resets

### Enforcement Point

Checked pre-execution in the heartbeat loop. Hard-stop prevents next heartbeat from starting.

---

## Adapter System

### How Adapters Work

Each agent has an `adapterType` that determines how it's invoked:

| Adapter Type | Mechanism | Smithers Equivalent |
|---|---|---|
| `claude_local` | Spawn `claude` CLI process | `ClaudeCodeAgent` |
| `codex_local` | Spawn `codex` CLI process | `CodexAgent` |
| `gemini_local` | Spawn `gemini` CLI process | `GeminiAgent` |
| `pi_local` | Spawn `pi` CLI process | `PiAgent` |
| `cursor` | Cursor editor integration | Custom adapter |
| `opencode_local` | Spawn `opencode` CLI | Custom adapter |
| `openclaw_gateway` | HTTP webhook to OpenClaw | HTTP client in compute task |
| `process` | Generic subprocess spawn | `bash` tool or custom |
| `http` | Generic HTTP webhook | `fetch()` in compute task |

### Adapter Config

Each adapter stores its config in `agent.adapterConfig` (JSON):
- Model name
- System prompt / instructions
- Tool permissions
- Provider-specific flags (temperature, max tokens, etc.)
- Session management settings

### Adapter Registry Pattern

Mutable registry where adapters self-register. External adapters can be added at runtime.

```ts
// Paperclip pattern — maps adapter type string to implementation
const registry = new Map<string, AdapterImplementation>();
registry.set("claude_local", claudeLocalAdapter);
registry.set("codex_local", codexLocalAdapter);

// Smithers equivalent — agents.ts with conditional construction
export function getAgentForType(adapterType: string, config: any): AgentLike {
  switch (adapterType) {
    case "claude_local": return new ClaudeCodeAgent({ model: config.model, ... });
    case "codex_local": return new CodexAgent({ model: config.model, ... });
    case "gemini_local": return new GeminiAgent({ model: config.model, ... });
    default: throw new Error(`Unknown adapter: ${adapterType}`);
  }
}
```

---

## Approval Workflows

### Types of Approvals

| Type | Trigger | Required For |
|---|---|---|
| `hire_agent` | Agent created when `requireBoardApprovalForNewAgents` is true | Adding new agents |
| `approve_ceo_strategy` | CEO agent proposes strategic change | Major decisions |
| `budget_override_required` | Hard budget stop triggered | Resuming over-budget agents |
| `request_board_approval` | General board-level decisions | Custom governance |

### Lifecycle

```
pending → approved | rejected | revision_requested | cancelled
```

### Issue Execution Policies

Issues can have multi-stage execution policies:

```ts
type IssueExecutionPolicy = {
  mode: "normal" | "auto";
  stages: Array<{
    id: string;
    type: "review" | "approval";
    assigneeAgentId?: string;
    assigneeUserId?: string;
    required: boolean;
  }>;
};
```

Each stage produces an `IssueExecutionDecision` with outcome `"approved"` or `"changes_requested"`.

---

## Routines System

### What Routines Do

Routines are the scheduled/triggered automation layer. They create issues on a schedule or in response to events.

### Trigger Types

| Type | Mechanism |
|---|---|
| `schedule` | Cron expression + timezone |
| `webhook` | External HTTP POST with signature verification |
| `api` | Programmatic trigger via API |

### Concurrency Policies

| Policy | Behavior |
|---|---|
| `coalesce_if_active` | Merge into running routine's issue |
| `always_enqueue` | Always create a new issue |
| `skip_if_active` | Drop if one is already running |

### Catch-Up Policies

| Policy | Behavior |
|---|---|
| `skip_missed` | Ignore missed schedule ticks |
| `enqueue_missed_with_cap` | Enqueue missed ticks, capped |

---

## Execution Workspace Modes

| Mode | Behavior |
|---|---|
| `agent_default` | Adapter chooses (usually local) |
| `shared_workspace` | All issues share one project workspace |
| `isolated_workspace` | Each issue gets a dedicated branch/worktree |
| `operator_branch` | User-controlled branch selection |
| `reuse_existing` | Return to previous workspace if available |
| `inherit` | Inherit from project default |

---

## Real-Time Events

WebSocket server at `realtime/live-events-ws.js`:
- Activities and issues publish via `publishLiveEvent(companyId, event)`
- UI subscribes via `subscribeCompanyLiveEvents(companyId)`
- Events sync dashboard in real-time without polling

### Mapping to Smithers

Use Gateway WebSocket protocol:
- Each company subscribes to its own event stream
- Node lifecycle events (`NodeStarted`, `NodeFinished`, etc.) map to activity updates
- Approval events map to inbox notifications
- Cost events map to budget dashboard updates

---

## Key Service Responsibilities

| Service | Lines | Responsibility |
|---|---|---|
| `heartbeat.ts` | ~4000 | Core execution orchestration — run lifecycle, adapter invocation, log streaming, cost recording |
| `issues.ts` | ~2200 | Issue CRUD, status transitions, assignment, execution state, search |
| `workspace-runtime.ts` | ~2000 | Runtime service management, provisioning, teardown, env binding |
| `routines.ts` | ~1500 | Routine definitions, triggers, runs, concurrency/catch-up policies |
| `budgets.ts` | ~800 | Budget policies, incident detection, auto-pause, approval workflow |
| `execution-workspaces.ts` | ~600 | Workspace provisioning, mode resolution, git integration, cleanup |
| `agents.ts` | ~600 | Agent CRUD, config versioning, permissions, status transitions |
| `costs.ts` | ~400 | Cost event recording, spend aggregation, utilization |
| `approvals.ts` | ~200 | Approval CRUD, status transitions, decision recording |

---

## Implementation Strategy Notes

### What Maps Directly to Smithers

- Agent execution → `<Task>` with CLI/SDK agents
- Approval gates → `<Approval>`, `<ApprovalGate>`, `<HumanTask>`
- Scheduled work → `<Loop>` + `<Timer>`, Gateway cron
- Parallel execution → `<Parallel>` with `maxConcurrency`
- Error recovery → `retries`, `continueOnFail`, `<TryCatchFinally>`
- Cost tracking → `<Aspects>` + `TokenUsageReported` events
- Real-time updates → Gateway WebSocket event streaming
- Execution isolation → `<Worktree>`, `<Sandbox>`
- Review workflows → `<ReviewLoop>`, `<Panel>`

### What Needs Custom Implementation (not built into Smithers)

- **Multi-tenant company isolation** — Smithers has one DB per workflow; need company-scoped data architecture
- **Agent lifecycle management** — Hire/fire/pause/terminate state machine for agents
- **Issue tracking system** — Full CRUD with assignment, priorities, statuses, search
- **Org chart / reporting hierarchy** — Self-referential agent relationships
- **Budget policy engine** — Policy definition, spend aggregation, incident management
- **Adapter registry** — Dynamic adapter type resolution from agent config
- **Routine system** — Trigger management, webhook verification, concurrency policies
- **Execution workspace management** — Workspace provisioning, mode resolution, cleanup
- **Plugin system** — Tool registration, worker isolation, job scheduling
- **REST API layer** — Express routes for the UI and CLI to consume
- **React dashboard** — Full UI for managing companies, agents, issues, etc.
- **Authentication** — User auth, company membership, API keys

---
---

# PART 3: Smithers Operational Details for Paperclip Integration

> These are the deeper Smithers mechanics needed when implementing
> the API layer, Gateway, scheduling, and real-time features that
> Paperclip requires.

---

## Gateway — Full Reference

The Gateway is Smithers' headless control plane for remote workflow execution. It maps directly to Paperclip's API server: bots, dashboards, webhook receivers, and schedulers connect, authenticate, start runs, subscribe to progress, decide approvals, inject signals, and manage cron.

### GatewayOptions

```ts
const gateway = new Gateway({
  protocol: 1,
  features: ["streaming", "runs"],
  heartbeatMs: 15_000,           // tick interval and scheduler polling cap
  maxBodyBytes: 1_048_576,       // max JSON body for POST /rpc
  auth: { /* see Auth Modes */ },
  defaults: {
    cliAgentTools: "explicit-only",  // restrict CLI agent tools by default
  },
});
```

### Registering Workflows

```ts
gateway.register("deploy", deployWorkflow);
gateway.register("nightly-report", reportWorkflow, {
  schedule: "0 2 * * *",   // optional cron schedule
});
await gateway.listen({ port: 7331 });
```

When a cron schedule is registered, the Gateway writes a cron row to the workflow database on startup with `cronId = "gateway:<workflowKey>"`.

### Auth Context in Workflows

Runs started through the Gateway receive auth metadata in `ctx.auth`:

```ts
{
  triggeredBy: string;   // user ID, "cron:gateway", etc.
  role: string;          // "operator", "viewer", "system", etc.
  scopes: string[];      // ["*"], ["runs.list", "runs.get"], etc.
  createdAt: string;     // ISO timestamp
}
```

Cron-triggered runs get `{ triggeredBy: "cron:gateway", role: "system", scopes: ["*"] }`.

---

### Gateway Auth Modes — Full Detail

#### Token Mode

Static tokens mapping directly to role, scopes, and optional userId:

```ts
new Gateway({
  auth: {
    mode: "token",
    tokens: {
      "viewer-token": {
        role: "viewer",
        scopes: ["health", "runs.list", "runs.get", "approvals.list"],
      },
      "approver-token": {
        role: "approver",
        scopes: ["approve", "approvals.list", "runs.get"],
        userId: "user:oncall",
      },
      "operator-token": {
        role: "operator",
        scopes: ["*"],
        userId: "user:ops",
      },
    },
  },
});
```

#### JWT Mode

HS256 JWT verification with configurable claim mapping:

```ts
new Gateway({
  auth: {
    mode: "jwt",
    issuer: "https://auth.example.com",
    audience: "smithers",
    secret: process.env.GATEWAY_JWT_SECRET!,
    scopesClaim: "permissions",   // claim containing scopes (string or array)
    roleClaim: "role",
    userClaim: "sub",
    defaultRole: "operator",
    defaultScopes: ["runs.get"],
    clockSkewSeconds: 60,
  },
});
```

Validates: `alg === "HS256"`, HMAC signature, `iss`, `aud`, `exp`, `nbf`.

#### Trusted Proxy Mode

Assumes an upstream proxy already authenticated the user:

```ts
new Gateway({
  auth: {
    mode: "trusted-proxy",
    allowedOrigins: ["https://ops.example.com"],
    trustedHeaders: ["x-user-id", "x-user-scopes", "x-user-role"],
    defaultRole: "operator",
    defaultScopes: ["runs.list", "runs.get"],
  },
});
```

### Scope System

Scopes can be granted in three styles:
- **Access level keywords**: `read`, `execute`, `approve`, `admin` (higher implies lower)
- **Exact method names**: `runs.create`, `approvals.decide`
- **Wildcards**: `runs.*`, `cron.*`, `*`

Approval-level restrictions can be narrowed per-node:

```tsx
<Approval
  id="deploy-prod"
  output={outputs.approval}
  request={{ title: "Deploy?" }}
  allowedScopes={["approve"]}
  allowedUsers={["user:oncall", "user:release-manager"]}
/>
```

Even if a caller has general approval access, the Gateway checks these narrower constraints.

---

### WebSocket Protocol — Full Detail

#### Frame Types

```ts
// Client → Server
type RequestFrame = {
  type: "req";
  id: string;          // client-chosen correlation ID
  method: string;
  params?: unknown;
};

// Server → Client
type ResponseFrame = {
  type: "res";
  id: string;          // matches request id
  ok: boolean;
  payload?: unknown;
  error?: { code: string; message: string };
};

// Server → Client (push)
type EventFrame = {
  type: "event";
  event: string;       // event name
  payload?: unknown;
  seq: number;         // per-connection sequence
  stateVersion: number; // global state version
};
```

#### Handshake Flow

1. Server sends `connect.challenge` with `nonce` and `ts`
2. Client sends `connect` request with auth token and optional `subscribe: ["run_123"]`
3. Server replies with `hello` containing: `protocol`, `features`, `policy.heartbeatMs`, `auth` (sessionToken, role, scopes, userId), and `snapshot` (current runs, approvals, stateVersion)

#### Subscriptions

- Omit `subscribe` to receive events for every run
- Pass run IDs to filter delivery
- `runs.create`, `approvals.decide`, `signals.send`, `cron.trigger` auto-add affected run to connection's subscription set

#### Heartbeat

Server emits `tick` events every `heartbeatMs`:

```json
{ "type": "event", "event": "tick", "payload": { "ts": 1765158415000 }, "seq": 9, "stateVersion": 14 }
```

#### Streamed Event Names

| Event | Payload highlights |
|---|---|
| `node.started` | `runId`, `nodeId`, `state: "in-progress"` |
| `node.finished` | `runId`, `nodeId`, `state: "finished"` |
| `node.failed` | `runId`, `nodeId`, `state: "failed"`, `error` |
| `task.output` | `runId`, `nodeId`, `output`, `stream` |
| `task.heartbeat` | `runId`, `nodeId`, `iteration`, `attempt` |
| `approval.requested` | `runId`, `nodeId`, `iteration` |
| `approval.decided` | `runId`, `nodeId`, `iteration`, `approved` |
| `approval.auto_approved` | `runId`, `nodeId`, `iteration` |
| `run.completed` | `runId`, `status`, optional `error` |
| `cron.triggered` | `cronId`, `workflow`, `runId` |

---

### Gateway RPC Methods — Full Detail

#### System

| Method | Access | Params | Returns |
|---|---|---|---|
| `health` | `read` | none | `protocol`, `features`, `stateVersion`, `uptimeMs` |

#### Runs

| Method | Access | Params | Returns |
|---|---|---|---|
| `runs.list` | `read` | `limit?`, `status?` | Recent runs across registered workflows |
| `runs.create` | `execute` | `workflow` (registered key), `input?`, `runId?` | `{ runId, workflow }` |
| `runs.get` | `read` | `runId` | Run row + node-state summary + `workflowKey` |
| `runs.diff` | `read` | `leftRunId`, `rightRunId` | Snapshot diff between two runs |
| `runs.cancel` | `execute` | `runId` | `{ runId, status: "cancelling" }` |
| `runs.rerun` | `execute` | `runId`, `newRunId?` | Starts new run with original input |

`runs.create` requires a registered workflow key, not a file path.
`runs.diff` compares latest saved snapshot for each run; returns `NOT_FOUND` if no snapshot exists.
`runs.rerun` reloads original input from the workflow's input table.

#### Frames and Attempts

| Method | Access | Params | Returns |
|---|---|---|---|
| `frames.list` | `read` | `runId`, `limit?`, `afterFrameNo?` | Render frames |
| `frames.get` | `read` | `runId`, `frameNo?` | One frame (latest if omitted) |
| `attempts.list` | `read` | `runId`, `nodeId?`, `iteration?` | Attempts for run or node |
| `attempts.get` | `read` | `runId`, `nodeId`, `iteration`, `attempt` | One attempt row |

#### Approvals

| Method | Access | Params | Returns |
|---|---|---|---|
| `approvals.list` | `read` | none | All pending approvals with rich metadata |
| `approvals.decide` | `approve` | `runId`, `nodeId`, `approved`, `iteration?`, `note?`, `decision?` | `{ runId, nodeId, iteration, approved }` |

`approvals.list` returns: `requestTitle`, `requestSummary`, `approvalMode`, `options`, `allowedScopes`, `allowedUsers`, `autoApprove`.

`approvals.decide` enforces Gateway-level restrictions:
- `allowedUsers` → caller's `userId` must match
- `allowedScopes` → caller must have one of those scopes

For selection/ranking approvals, `decision` must match the mode:

```json
// mode="select"
{ "decision": { "selected": "balanced", "notes": "best fit" } }

// mode="rank"
{ "decision": { "ranked": ["canary", "regional", "global"], "notes": "lowest blast radius" } }
```

After recording, the Gateway auto-resumes the run if it was paused on that approval.

#### Signals

| Method | Access | Params | Returns |
|---|---|---|---|
| `signals.send` | `execute` | `runId`, `signalName`, `data?`, `correlationId?` | Delivery metadata: `seq`, `receivedAtMs` |

After delivering, the Gateway tries to resume the run if it was waiting.

#### Cron

| Method | Access | Params | Returns |
|---|---|---|---|
| `cron.list` | `read` | none | All cron rows across registered workflows |
| `cron.add` | `admin` | `workflow`, `pattern`, `cronId?`, `enabled?` | Created cron row |
| `cron.remove` | `admin` | `cronId` | `{ cronId, removed: true }` |
| `cron.trigger` | `execute` | `cronId` or `workflow`, `input?` | `{ runId, workflow }` |

### HTTP Fallback: POST /rpc

Stateless callers (webhooks, GitHub Actions, etc.) use `POST /rpc` with the same request/response shape:

```json
// Request
{
  "id": "create-1",
  "method": "runs.create",
  "params": { "workflow": "deploy", "input": { "env": "staging" } }
}

// Success response
{
  "type": "res",
  "id": "create-1",
  "ok": true,
  "payload": { "runId": "run_abc123", "workflow": "deploy" }
}

// Error response
{
  "type": "res",
  "id": "create-1",
  "ok": false,
  "error": { "code": "FORBIDDEN", "message": "Missing scope for runs.create" }
}
```

Auth via `Authorization: Bearer <token>` or `x-smithers-key: <token>` header.

---

## HTTP Server — Route Details

### POST /v1/runs — Start or Resume

```ts
// Request body
{
  workflowPath: string;          // .tsx file (required)
  input?: Record<string, any>;   // default: {}
  runId?: string;                // default: auto-generated
  resume?: boolean;              // default: false
  config?: { maxConcurrency?: number };
}

// Response
{ "runId": "smi_abc123" }
```

| Error | Code | Condition |
|---|---|---|
| 400 | `INVALID_REQUEST` | Missing/invalid workflowPath, input, or config |
| 400 | `RUN_ID_REQUIRED` | `resume: true` without `runId` |
| 400 | `WORKFLOW_PATH_OUTSIDE_ROOT` | Path resolves outside `rootDir` |
| 404 | `RUN_NOT_FOUND` | resume but run doesn't exist |
| 409 | `RUN_IN_PROGRESS` | Run with this ID already active |
| 409 | `RUN_ALREADY_EXISTS` | Run exists (no resume) |

### POST /v1/runs/:runId/resume

Same body as `POST /v1/runs`. If currently active, returns 200 with current status.

### GET /v1/runs/:runId

```json
{
  "runId": "smi_abc123",
  "workflowName": "bugfix",
  "status": "running",
  "startedAtMs": 1707500000000,
  "finishedAtMs": null,
  "summary": { "finished": 3, "in-progress": 1, "pending": 2 }
}
```

### GET /v1/runs/:runId/events — SSE Stream

Query param: `afterSeq` (number, default -1).

```
retry: 1000

event: smithers
data: {"type":"RunStarted","runId":"smi_abc123","timestampMs":1707500000000}

event: smithers
data: {"type":"NodeStarted","runId":"smi_abc123","nodeId":"analyze","iteration":0,"attempt":0,"timestampMs":1707500001000}

: keep-alive
```

- Events named `smithers` with JSON payloads matching `SmithersEvent`.
- Polls database every 500ms.
- Keep-alive comment every 10s.
- Closes on terminal state (`finished`, `failed`, `cancelled`).
- Reconnect with `afterSeq` to resume.

### POST /v1/runs/:runId/nodes/:nodeId/approve

```ts
{ iteration?: number; note?: string; decidedBy?: string; }
```

### POST /v1/runs/:runId/nodes/:nodeId/deny

Same body as approve.

### GET /v1/runs — List All Runs

Query params: `limit` (number, default 50), `status` (string).

### GET /v1/approvals — List Pending Approvals

Returns all pending approvals across runs, sorted by `requestedAtMs` ascending:

```json
{
  "approvals": [{
    "runId": "smi_abc123",
    "nodeId": "deploy",
    "iteration": 0,
    "workflowName": "bugfix",
    "runStatus": "waiting-approval",
    "label": "deploy",
    "requestTitle": "deploy",
    "requestSummary": null,
    "requestedAtMs": 1707500100000,
    "waitingMs": 45000
  }]
}
```

### POST /v1/runs/:runId/signals/:signalName

```ts
{
  data?: Record<string, any>;    // default: {}
  correlationId?: string;
  receivedBy?: string;
}
// Response: { "delivered": true } or { "delivered": false }
```

### GET /health

Always `200` with `{ "ok": true }`. No auth required.

### GET /metrics

Prometheus text exposition format. No auth required.

### Error Response Format

```json
{
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-readable description",
    "details": {}
  }
}
```

### Run Heartbeat Tracking

Active runs write heartbeat every 5 seconds to `_smithers_runs.heartbeat_at_ms`. `isRunHeartbeatFresh` returns false if >5s old, enabling resume of stale runs.

### Hot Reload in Server Mode

Each `POST /v1/runs` and `POST /v1/runs/:runId/resume` performs a fresh load of the workflow file. The server hashes the source, writes a content-addressed shadow copy, and imports via unique URL. No restart needed.

---

## Signal Delivery — Full Detail

### Delivering Signals Programmatically

Signals wake workflows blocked on `<Signal>` or `<WaitForEvent>`:

```ts
// Via Gateway RPC
{ "method": "signals.send", "params": {
    "runId": "run_123",
    "signalName": "github.comment",
    "correlationId": "pr-42",
    "data": { "body": "@smithers re-run", "author": "octocat" }
}}

// Via HTTP server
POST /v1/runs/run_123/signals/github.comment
{ "data": { "body": "@smithers re-run" }, "correlationId": "pr-42" }

// Via CLI
smithers signal run_123 github.comment --data '{"body":"re-run"}' --correlation pr-42
```

### Signal Persistence

Signals written to `_smithers_signals` with auto-allocated sequence number (`MAX(seq) + 1` inside `BEGIN IMMEDIATE`). Deduplication: identical signals (same runId, signalName, correlationId, payloadJson, receivedAtMs, receivedBy) return existing seq without inserting.

### Signal Query Filters

| Filter | Description |
|---|---|
| `signalName` | Match specific signal type |
| `correlationId` | Match specific correlation key (supports null) |
| `receivedAfterMs` | Only signals received at or after timestamp |
| `limit` | Max rows (default 200) |

Results ordered by `seq ASC` (arrival order).

---

## Cron Scheduling — Full Detail

### CLI Commands

```bash
# Add a schedule
smithers cron add "0 * * * *" .smithers/workflows/implement.tsx

# List schedules
smithers cron list

# Start the scheduler loop
smithers cron start

# Remove a schedule
smithers cron rm <cronId>
```

### Scheduler Behavior

- Polls every 15 seconds
- Due jobs launch as detached `smithers up ... -d` processes
- `workflowPath` replayed through `smithers up`

### Cron Persistence

| Operation | Description |
|---|---|
| `upsertCron` | Insert or update by `cronId` |
| `listCrons(enabledOnly?)` | Return all, optionally filtering `enabled = true` |
| `updateCronRunTime` | Update `lastRunAtMs`, `nextRunAtMs`, optional `errorJson` |
| `deleteCron` | Remove by ID |

Cron row contains: `cronId`, `pattern`, `workflowPath`, `enabled`, `lastRunAtMs`, `nextRunAtMs`, `errorJson`.

### Gateway Cron

When registered via `gateway.register("name", workflow, { schedule: "..." })`:
- Writes cron row with `cronId = "gateway:<workflowKey>"`
- Polls on interval derived from `heartbeatMs` (clamped 1s–15s)
- Due jobs set `ctx.auth = { triggeredBy: "cron:gateway", role: "system", scopes: ["*"] }`
- Emits `cron.triggered` event

---

## ContinueAsNew — Full Detail

For workflows that run indefinitely (heartbeat loops, pollers, daemons).

### Mechanism

When the scheduler encounters `<ContinueAsNew>`:
1. Current run closes with status `continued`
2. Engine emits `RunContinuedAsNew` event
3. Immediately starts a new run of the same workflow
4. If `state` provided, serialized to JSON and available at `ctx.input.__smithersContinuation.payload`
5. Tasks after `<ContinueAsNew>` in the same sequence do NOT execute

### Constraints

- `state` must be JSON-serializable (no classes, functions, circular refs)
- Serialized continuation must be under **10 MB**
- Temporal max event history: 50,000 events / 50 MB — continue-as-new before approaching

### Conditional Pattern

```tsx
export default smithers((ctx) => {
  const continuation = (ctx.input as any)?.__smithersContinuation as
    | { payload?: { cursor?: string } }
    | undefined;

  const nextCursor = ctx.outputMaybe(outputs.batch, { nodeId: "fetch" })?.nextCursor;
  const isDone = nextCursor == null;

  return (
    <Workflow name="cursor-drain">
      <Sequence>
        <Task id="fetch" output={outputs.batch} agent={fetcherAgent}>
          {`Fetch from cursor: ${continuation?.payload?.cursor ?? "start"}`}
        </Task>
        {isDone ? null : <ContinueAsNew state={{ cursor: nextCursor }} />}
        {isDone ? <Task id="finalize" output={outputs.summary}>...</Task> : null}
      </Sequence>
    </Workflow>
  );
});
```

### Combined with Loop

Common pattern: bounded loop per run, continue-as-new across runs:

```tsx
<Loop until={...} maxIterations={50} onMaxReached="return-last">
  <Task id="do-work" .../>
</Loop>
<ContinueAsNew state={{ generation: generation + 1 }} />
```

---

## Supervisor Component — Full Detail

Maps closely to Paperclip's heartbeat→assign→execute→review pattern.

### Props

| Prop | Type | Default | Description |
|---|---|---|---|
| `id` | `string` | `"supervisor"` | ID prefix for all generated nodes |
| `boss` | `AgentLike` | required | Agent that plans, delegates, reviews |
| `workers` | `Record<string, AgentLike>` | required | Map of worker type names to agents |
| `planOutput` | `OutputTarget` | required | Schema for plan (should include `tasks: Array<{ id, workerType, instructions }>`) |
| `workerOutput` | `OutputTarget` | required | Schema for individual worker results |
| `reviewOutput` | `OutputTarget` | required | Schema for review (should include `allDone: boolean`, `retriable: string[]`) |
| `finalOutput` | `OutputTarget` | required | Schema for final summary |
| `maxIterations` | `number` | 3 | Max delegate-review cycles |
| `maxConcurrency` | `number` | 5 | Max parallel workers per cycle |
| `useWorktrees` | `boolean` | false | Each worker gets its own git worktree |
| `children` | `string \| ReactNode` | required | Goal/prompt for the boss agent |

### Generated Structure

```
Sequence
  ├── Task (boss plan)          id: "{id}-plan"
  ├── Loop (until allDone)      id: "{id}-loop"
  │   └── Sequence
  │       ├── Parallel
  │       │   ├── [Worktree?] → Task (worker A)   id: "{id}-worker-{type}"
  │       │   ├── [Worktree?] → Task (worker B)
  │       │   └── ...
  │       └── Task (boss review)                   id: "{id}-review"
  └── Task (final summary)     id: "{id}-final"
```

- Workers run with `continueOnFail` so one worker failure doesn't abort the cycle
- The `until` condition reads `reviewOutput.allDone`
- `retriable` array in review output tells the boss which workers to re-delegate
- With `useWorktrees`, each worker Task is wrapped in `<Worktree>` at `.worktrees/{id}-worker-{type}`
- Final summary Task depends on both plan and review via `needs`

---

## Hot Reload — Constraints & Behavior

### What Can Change Live

| Change | Effect |
|---|---|
| Prompt strings / `.md` files | New tasks get updated prompt |
| Focus lists, config values | Scheduler sees new priorities |
| Agent configuration (model, timeout, system prompt) | New agent instances for new tasks |
| JSX tree structure (add/remove/reorder tasks) | New plan tree on next render |
| Concurrency / retry settings | Applied to newly scheduled tasks |

### What Requires Restart

| Change | Why |
|---|---|
| Output Zod schemas (shape changes) | Schema identity used for output table resolution |
| `createSmithers()` dbPath | Would create second DB connection |
| Adding/removing output schema keys | Changes the schema registry |

Blocked changes log a warning:
```
[00:12:34] Warning: Workflow reload blocked: Schema change detected; restart required.
```

### In-Flight Task Behavior

- Tasks already running continue with original code
- Hot reload only affects unscheduled work
- Changing a task's `id` creates a new node (old one orphaned)
- `cancelUnmounted` option (default false) can cancel tasks that disappear after reload

### Events

| Event | When |
|---|---|
| `WorkflowReloadDetected` | File changes detected (before attempt) |
| `WorkflowReloaded` | Success; includes `generation` number, `changedFiles` |
| `WorkflowReloadFailed` | Syntax/import error; includes `error` |
| `WorkflowReloadUnsafe` | Schema change blocked; includes `reason` |

---

## Serve Mode — Single-Workflow HTTP Server

Lighter alternative to the full HTTP server. Runs alongside a single workflow:

```bash
smithers up workflow.tsx --serve --port 3000 --host 0.0.0.0 --auth-token sk-secret
```

### Routes

| Route | Method | Purpose |
|---|---|---|
| `/` | GET | Run status and node summary |
| `/events` | GET | SSE stream (same format as multi-workflow server) |
| `/frames` | GET | Render frames |
| `/approve/:nodeId` | POST | Approve pending gate |
| `/deny/:nodeId` | POST | Deny pending gate |
| `/cancel` | POST | Cancel the run |
| `/health` | GET | Liveness probe (no auth) |
| `/metrics` | GET | Prometheus text |

### Programmatic

```ts
import { createServeApp } from "smithers-orchestrator/serve";

const app = createServeApp({
  workflow,
  adapter,
  runId,
  abort: new AbortController(),
  authToken: "sk-secret",
  metrics: true,
});

Bun.serve({ port: 3000, fetch: app.fetch });
```

Returns a standard Hono app. Process stays alive after workflow completes.

### Serve vs Multi-Workflow Server vs Gateway

| | Serve Mode | HTTP Server | Gateway |
|---|---|---|---|
| Scope | Single workflow, single run | Any workflow, multiple runs | Registered workflows, multiple runs |
| Start | `--serve` or `createServeApp()` | `startServer()` | `new Gateway()` + `listen()` |
| Routes | `/`, `/events`, `/approve` | `/v1/runs`, `/v1/runs/:id` | WebSocket RPC + `POST /rpc` |
| Framework | Hono | Node.js `http` | Custom WebSocket + Hono |
| Auth | Bearer token | Bearer token | Token/JWT/Trusted-proxy + scopes |
| Cron | No | No | Yes |
| Use case | Dev, single-purpose | Production REST API | Bots, dashboards, schedulers |

---

## MCP Server — Tool Reference

```bash
smithers --mcp                    # semantic surface (default)
smithers --mcp --surface raw      # CLI-mirroring tools
smithers --mcp --surface both     # both surfaces
```

### Semantic Tools (stable, structured)

Every tool returns `{ ok: boolean, data?: {...}, error?: { code, message, details?, docsUrl? } }`.

| Tool | Purpose | Key Params |
|---|---|---|
| `list_workflows` | Discover workflows | none |
| `run_workflow` | Start/resume a workflow | `workflowId`, `input?`, `prompt?`, `runId?`, `resume?`, `waitForTerminal?` |
| `list_runs` | List recent runs | `limit?`, `status?` |
| `get_run` | Full run detail | `runId` |
| `watch_run` | Poll until terminal | `runId`, `intervalMs?`, `timeoutMs?` |
| `explain_run` | Why is it blocked? | `runId` |
| `list_pending_approvals` | Find waiting approvals | `runId?`, `workflowName?`, `nodeId?` |
| `resolve_approval` | Approve or deny | `action`, `runId?`, `nodeId?`, `note?`, `decidedBy?`, `decision?` |
| `get_node_detail` | Node attempts, tools, output | `runId`, `nodeId`, `iteration?` |
| `revert_attempt` | Revert workspace to attempt | `runId`, `nodeId`, `attempt`, `iteration?` |
| `list_artifacts` | Node output artifacts | `runId`, `nodeId?`, `includeRaw?` |
| `get_chat_transcript` | Agent chat history | `runId`, `all?`, `includeStderr?`, `tail?` |
| `get_run_events` | Raw event history | `runId`, `afterSeq?`, `limit?`, `nodeId?`, `types?` |

### run_workflow Detail

| Param | Type | Default | Description |
|---|---|---|---|
| `workflowId` | string | required | From `list_workflows` |
| `input` | object | `{}` | Workflow input |
| `prompt` | string | -- | Shorthand: sets `input.prompt` |
| `runId` | string | auto | Custom run ID |
| `resume` | boolean | false | Resume existing run |
| `force` | boolean | false | Force-start even if exists |
| `waitForTerminal` | boolean | false | Block until terminal state |
| `waitForStartMs` | number | 1000 | How long to wait for run row |
| `maxConcurrency` | number | -- | Max concurrent nodes |
| `rootDir` | string | -- | Tool sandbox root |
| `allowNetwork` | boolean | false | bash network access |
| `hot` | boolean | false | Hot reload |

Background launch (default): returns immediately with `launchMode: "background"`.
Waited launch (`waitForTerminal: true`): blocks until done, returns `result`.

### resolve_approval Ambiguity Guard

If filters match zero approvals → `INVALID_INPUT`. If filters match >1 → `INVALID_INPUT` with `details.matches`. Never guesses.

---

## Supervise Command — Stale Run Recovery

```bash
smithers supervise --interval 10s --stale-threshold 30s --max-concurrent 3
smithers supervise --dry-run
```

Each poll cycle:
1. Query stale `running` runs (heartbeat > threshold)
2. Query `waiting-timer` runs past fire time
3. For each candidate, guard before resuming:
   - **Workflow existence**: skip if `.tsx` file missing
   - **PID liveness**: skip if owner PID still alive
   - **Claim acquisition**: skip if another supervisor claimed it
4. Stale runs processed first up to `--max-concurrent`; timer-due runs fill remaining slots

Events: `SupervisorStarted`, `SupervisorPollCompleted`, `RunAutoResumed`, `RunAutoResumeSkipped`.
