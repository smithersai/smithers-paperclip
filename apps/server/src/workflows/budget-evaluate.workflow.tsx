/** @jsxImportSource smithers-orchestrator */
import { Workflow, Task, smithers, outputs } from "./schemas.js";
import { budgetService } from "../domain/services/budget-service.js";

type BudgetEvalInput = {
  companyId: string;
  costEventId?: string;
};

export default smithers((ctx: any) => {
  const input = ctx.input as BudgetEvalInput;

  return (
    <Workflow name="budget.evaluate">
      <Task id="evaluate" output={outputs.budgetResult}>
        {() => {
          const result = budgetService.evaluate(input.companyId, { costEventId: input.costEventId });
          const incident = result.incidents[0];
          if (!incident) {
            return { breached: false, scope: "company", scopeId: input.companyId, observed: 0, threshold: 0, incidentId: null };
          }

          return {
            breached: true,
            scope: incident.scope,
            scopeId: incident.scopeId,
            observed: incident.currentSpend,
            threshold: incident.threshold,
            incidentId: incident.id,
          };
        }}
      </Task>
    </Workflow>
  );
});
