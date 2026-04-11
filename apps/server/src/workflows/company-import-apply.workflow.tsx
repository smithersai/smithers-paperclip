/** @jsxImportSource smithers-orchestrator */
import { Workflow, Task, smithers, outputs } from "./schemas.js";
import { portabilityService, type CollisionStrategy, type PortabilityInclude } from "../domain/services/portability-service.js";

type CompanyImportApplyInput = {
  package?: unknown;
  packageData?: unknown;
  targetCompanyId?: string;
  target?: {
    companyId?: string;
    newCompanyName?: string;
  };
  newCompanyName?: string;
  collisionStrategy?: CollisionStrategy;
  include?: PortabilityInclude;
  enableImportedTimers?: boolean;
  actorId?: string | null;
};

export default smithers((ctx: any) => {
  const input = ctx.input as CompanyImportApplyInput;

  return (
    <Workflow name="company.import-apply">
      <Task id="apply" output={outputs.companyImportApply}>
        {() => portabilityService.importApply(input)}
      </Task>
    </Workflow>
  );
});
