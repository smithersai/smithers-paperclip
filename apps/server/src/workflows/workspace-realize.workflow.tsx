/** @jsxImportSource smithers-orchestrator */
import { Workflow, Task, outputs, smithers } from "./schemas.js";
import { executionWorkspaceService } from "../domain/services/execution-workspace-service.js";

type WorkspaceRealizeInput = {
  companyId: string;
  issueId: string;
  runId?: string | null;
  agentId?: string | null;
};

export default smithers((ctx: any) => {
  const input = ctx.input as WorkspaceRealizeInput;

  return (
    <Workflow name="workspace.realize">
      <Task id="realize" output={outputs.workspaceRealize}>
        {() => {
          const workspace = executionWorkspaceService.realizeForIssue({
            companyId: input.companyId,
            issueId: input.issueId,
            runId: input.runId ?? ctx.runId,
            agentId: input.agentId ?? null,
          });
          return {
            workspaceId: workspace?.id ?? null,
            workspace,
          };
        }}
      </Task>
    </Workflow>
  );
});
