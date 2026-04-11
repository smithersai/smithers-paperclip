// smithers-source: generated
// smithers-display-name: Design Review
/** @jsxImportSource smithers-orchestrator */
import { createSmithers } from "smithers-orchestrator";
import { Loop, Sequence, Task } from "smithers-orchestrator";
import { z } from "zod/v4";
import { agents, providers } from "../agents";
import { reviewOutputSchema } from "../components/Review";
import { gatherDiff } from "../lib/gather-diff";
import ImplementPrompt from "../prompts/implement.mdx";
import FrontendDesignReviewPrompt from "../prompts/frontend-design-review.mdx";
import DesignSkill from "../prompts/frontend-design-skill.mdx";

const { Workflow, smithers, outputs } = createSmithers({
  input: z.object({
    prompt: z
      .string()
      .default(
        "Review the current branch's frontend changes for design quality.",
      ),
  }),
  diff: z.object({ diff: z.string() }),
  review: reviewOutputSchema,
});

export default smithers((ctx) => {
  const review = ctx.outputMaybe(outputs.review, { nodeId: "review" });
  const approved = review?.approved === true;

  const feedback =
    review && !approved
      ? `REVIEWER REJECTED:\n${review.feedback}${
          review.issues?.length
            ? "\n" +
              review.issues
                .map(
                  (i: any) =>
                    `  [${i.severity}] ${i.title}: ${i.description}${i.file ? ` (${i.file})` : ""}`,
                )
                .join("\n")
            : ""
        }`
      : null;

  return (
    <Workflow name="design-review">
      <Sequence>
        <Task id="diff" output={outputs.diff}>
          {async () => ({ diff: await gatherDiff() })}
        </Task>
        <Loop
          id="loop"
          until={approved}
          maxIterations={3}
          onMaxReached="return-last"
        >
          <Sequence>
            {feedback && (
              <Task id="implement" agent={providers.gemini}>
                <ImplementPrompt
                  prompt={`Improve the frontend design based on this feedback:\n\n${feedback}`}
                />
              </Task>
            )}
            <Task id="re-diff" output={outputs.diff}>
              {async () => ({ diff: await gatherDiff() })}
            </Task>
            <Task
              id="review"
              output={outputs.review}
              agent={agents.smart}
              continueOnFail
            >
              <FrontendDesignReviewPrompt
                reviewer="design-reviewer"
                diff={ctx.outputs.diff.diff}
                designSkill={<DesignSkill />}
              />
            </Task>
          </Sequence>
        </Loop>
      </Sequence>
    </Workflow>
  );
});
