// smithers-display-name: Kanban
/** @jsxImportSource smithers-orchestrator */
import { createSmithers, Sequence, Parallel, Loop, Worktree } from "smithers-orchestrator";
import { z } from "zod/v4";
import { agents } from "../agents";
import { ValidationLoop, implementOutputSchema, validateOutputSchema } from "../components/ValidationLoop";
import { reviewOutputSchema } from "../components/Review";
import { discoverTickets, type Ticket } from "../lib/tickets";
import MergeTicketsPrompt from "../prompts/merge-tickets.mdx";

const ticketResultSchema = z.object({
  ticketId: z.string(),
  branch: z.string(),
  status: z.enum(["success", "partial", "failed"]),
  summary: z.string(),
});

const mergeResultSchema = z.object({
  merged: z.array(z.string()),
  conflicted: z.array(z.string()),
  summary: z.string(),
});

const { Workflow, Task, smithers, outputs } = createSmithers({
  implement: implementOutputSchema,
  validate: validateOutputSchema,
  review: reviewOutputSchema,
  ticketResult: ticketResultSchema,
  merge: mergeResultSchema,
});

const terminalTicketStatuses = new Set(["done", "cancelled"]);

function isTerminalStatus(status: string | null): boolean {
  if (!status) return false;
  return terminalTicketStatuses.has(status);
}

/** Build feedback string from validation + review outputs for a ticket. */
function buildFeedback(
  ctx: any,
  slug: string,
): { feedback: string | null; done: boolean; hasValidated: boolean } {
  const validate = ctx.outputMaybe("validate", { nodeId: `${slug}:validate` });
  const ticketReviews = agents.smart
    .map((_, index) => ctx.outputMaybe("review", { nodeId: `${slug}:review:${index}` }))
    .filter((review: any) => review !== undefined);

  const hasValidated = validate !== undefined;
  const validationPassed = hasValidated && validate.allPassed !== false;
  const anyReviewApproved = ticketReviews.length > 0 && ticketReviews.some((r: any) => r.approved === true);
  const done = validationPassed && anyReviewApproved;

  if (!hasValidated) return { feedback: null, done: false, hasValidated: false };

  const parts: string[] = [];

  if (!validationPassed && validate.failingSummary) {
    parts.push(`VALIDATION FAILED:\n${validate.failingSummary}`);
  }

  for (const review of ticketReviews) {
    if (review.approved === false) {
      parts.push(`REVIEWER REJECTED:\n${review.feedback}`);
      if (review.issues?.length) {
        for (const issue of review.issues) {
          parts.push(`  [${issue.severity}] ${issue.title}: ${issue.description}${issue.file ? ` (${issue.file})` : ""}`);
        }
      }
    }
  }

  return {
    feedback: parts.length > 0 ? parts.join("\n\n") : null,
    done,
    hasValidated,
  };
}

function summarizeBlockedTickets(blockedTickets: Ticket[]): string | null {
  if (blockedTickets.length === 0) return null;
  return blockedTickets
    .map((ticket) => {
      const pendingDependencies = ticket.dependencies.join(", ");
      return `- ${ticket.id}: waiting on ${pendingDependencies}`;
    })
    .join("\n");
}

export default smithers((ctx) => {
  const tickets = discoverTickets()
    .filter((ticket) => ticket.type !== "index");
  const maxConcurrency = Number(ctx.input.maxConcurrency) || 3;
  const ticketResults = (ctx.outputs.ticketResult ?? []) as Array<{
    ticketId: string;
    branch: string;
    status: "success" | "partial" | "failed";
    summary: string;
  }>;

  const successfulTicketIds = new Set(
    ticketResults
      .filter((result) => result.status === "success")
      .map((result) => result.ticketId),
  );
  const finalizedTicketIds = new Set(ticketResults.map((result) => result.ticketId));
  const terminalTicketIds = new Set(
    tickets
      .filter((ticket) => isTerminalStatus(ticket.status))
      .map((ticket) => ticket.id),
  );

  const resolvedDependencies = new Set([...successfulTicketIds, ...terminalTicketIds]);
  const remainingTickets = tickets.filter(
    (ticket) => !finalizedTicketIds.has(ticket.id) && !terminalTicketIds.has(ticket.id),
  );
  const runnableTickets = remainingTickets.filter((ticket) => ticket.dependencies.every((dep) => resolvedDependencies.has(dep)));
  const blockedTickets = remainingTickets.filter((ticket) => !runnableTickets.includes(ticket));
  const blockedSummary = summarizeBlockedTickets(blockedTickets);
  const loopMaxIterations = Math.max(1, tickets.length + 1);

  return (
    <Workflow name="kanban">
      <Sequence>
        <Loop id="ticket-batches" until={runnableTickets.length === 0} maxIterations={loopMaxIterations} onMaxReached="return-last">
          <Parallel maxConcurrency={maxConcurrency}>
            {runnableTickets.map((ticket) => {
              const { feedback, done, hasValidated } = buildFeedback(ctx, ticket.slug);
              const implementation = ctx.outputMaybe("implement", { nodeId: `${ticket.slug}:implement` });
              const resultStatus = done
                ? "success"
                : hasValidated
                  ? "partial"
                  : "failed";
              const summary = implementation?.summary && implementation.summary.length > 0
                ? implementation.summary
                : done
                  ? `Implemented ${ticket.slug}`
                  : hasValidated
                    ? `Implemented ${ticket.slug} with remaining validation/review issues`
                    : `Implementation of ${ticket.slug} did not produce a validation result`;

              return (
                <Worktree
                  key={ticket.slug}
                  path={`.worktrees/${ticket.slug}`}
                  branch={`ticket/${ticket.slug}`}
                >
                  <Sequence>
                    <ValidationLoop
                      idPrefix={ticket.slug}
                      prompt={`Implement the ticket below.\n\nTICKET FILE: .smithers/tickets/${ticket.id}\n\n${ticket.content}`}
                      implementAgents={agents.smart}
                      validateAgents={agents.smart}
                      reviewAgents={agents.smart}
                      feedback={feedback}
                      done={done}
                      maxIterations={3}
                    />
                    <Task
                      id={`result-${ticket.slug}`}
                      output={outputs.ticketResult}
                      continueOnFail
                    >
                      {{
                        ticketId: ticket.id,
                        branch: `ticket/${ticket.slug}`,
                        status: resultStatus,
                        summary,
                      }}
                    </Task>
                  </Sequence>
                </Worktree>
              );
            })}
          </Parallel>
        </Loop>

        {/* Agent merges completed branches back into main */}
        <Task id="merge" output={outputs.merge} agent={agents.smart}>
          <MergeTicketsPrompt ticketSummary={[
            ...ticketResults.map((r) => `- ${r.ticketId}: branch "${r.branch}" — ${r.status} (${r.summary})`),
            blockedSummary ? `\nBlocked tickets:\n${blockedSummary}` : null,
          ]
            .filter((line): line is string => line !== null)
            .join("\n")} />
        </Task>
      </Sequence>
    </Workflow>
  );
});
