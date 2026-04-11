/** @jsxImportSource smithers-orchestrator */
import { Workflow, Task, smithers, outputs } from "./schemas.js";
import { portabilityService, type PortabilityInclude } from "../domain/services/portability-service.js";

type CompanyExportInput = {
  companyId: string;
  include?: PortabilityInclude;
};

export default smithers((ctx: any) => {
  const input = ctx.input as CompanyExportInput;

  return (
    <Workflow name="company.export">
      <Task id="export" output={outputs.exportPackage}>
        {() => {
          const packageData = portabilityService.exportCompany(input.companyId, {
            include: input.include,
          });
          return {
            companyId: input.companyId,
            packageData: JSON.stringify(packageData),
            fileCount: portabilityService.estimateFileCount(packageData),
          };
        }}
      </Task>
    </Workflow>
  );
});
