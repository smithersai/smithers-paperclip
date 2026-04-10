/** @jsxImportSource smithers-orchestrator */
import { Workflow, Task, smithers, outputs } from "./schemas.js";
import { portabilityService, type CollisionStrategy } from "../domain/services/portability-service.js";

type CompanyImportPreviewInput = {
  package?: unknown;
  packageData?: unknown;
  targetCompanyId?: string;
  target?: {
    companyId?: string;
  };
  collisionStrategy?: CollisionStrategy;
};

export default smithers((ctx: any) => {
  const input = ctx.input as CompanyImportPreviewInput;

  return (
    <Workflow name="company.import-preview">
      <Task id="preview" output={outputs.importPreview}>
        {() => {
          const preview = portabilityService.previewImport(input);
          return {
            valid: preview.valid,
            warnings: preview.warnings,
            entityCounts: preview.entityCounts,
          };
        }}
      </Task>
    </Workflow>
  );
});
