/** @jsxImportSource smithers-orchestrator */
import { Workflow, Task, smithers, outputs } from "./schemas.js";
import { routineService } from "../domain/services/routine-service.js";

type RoutineDispatchInput = {
  companyId: string;
  routineId: string;
  triggerId?: string;
  source: "schedule" | "webhook" | "api" | "manual";
  payload?: Record<string, unknown>;
  idempotencyKey?: string;
};

export default smithers((ctx: any) => {
  const input = ctx.input as RoutineDispatchInput;

  return (
    <Workflow name="routine.dispatch">
      <Task id="dispatch" output={outputs.routineDispatch}>
        {() => {
          try {
            const result = routineService.dispatchRoutine({
              companyId: input.companyId,
              routineId: input.routineId,
              triggerId: input.triggerId,
              source: input.source,
              payload: input.payload,
              idempotencyKey: input.idempotencyKey,
            });
            return {
              issueId: result.issueId,
              issueIdentifier: result.issueIdentifier,
              coalesced: result.coalesced,
              wakeupQueued: result.wakeupQueued,
            };
          } catch {
            return { issueId: "", issueIdentifier: "", coalesced: false, wakeupQueued: false };
          }
        }}
      </Task>
    </Workflow>
  );
});

export const routineSchedulerTick = smithers(() => {
  return (
    <Workflow name="routine.scheduler-tick">
      <Task id="tick" output={outputs.routineDispatch}>
        {() => {
          const result = routineService.dispatchDueScheduleTriggers();
          return {
            issueId: result.lastIssueId,
            issueIdentifier: result.lastIssueIdentifier,
            coalesced: result.coalesced > 0,
            wakeupQueued: result.wakeupQueued > 0,
          };
        }}
      </Task>
    </Workflow>
  );
});
