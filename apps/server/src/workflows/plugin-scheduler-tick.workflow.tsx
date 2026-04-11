/** @jsxImportSource smithers-orchestrator */
import { randomUUID } from "node:crypto";
import { resolveConfig } from "../config.js";
import { listDuePluginJobs } from "../plugins/runtime.js";
import { startWorkflowRun } from "./run-service.js";
import { Workflow, Task, smithers, outputs } from "./schemas.js";

export default smithers(() => {
  return (
    <Workflow name="plugin.schedulerTick">
      <Task id="plugin.scheduler.tick" output={outputs.runResult}>
        {async () => runPluginSchedulerTick()}
      </Task>
    </Workflow>
  );
});

async function runPluginSchedulerTick() {
  const config = resolveConfig();
  const dueJobs = listDuePluginJobs(25);

  let launched = 0;
  let failed = 0;
  for (const due of dueJobs) {
    const runId = `plugin.job:${due.pluginId}:${due.jobKey}:${Date.now()}:${randomUUID().slice(0, 8)}`;
    try {
      await startWorkflowRun(config, {
        workflow: "plugin.job",
        runId,
        auth: {
          actorType: "system",
          actorId: "plugin-scheduler",
          companyIds: [],
        },
        input: {
          pluginId: due.pluginId,
          jobKey: due.jobKey,
          trigger: "schedule",
          requestedAt: Math.floor(Date.now() / 1000),
          metadata: { source: "plugin.schedulerTick" },
        },
      });
      launched += 1;
    } catch {
      failed += 1;
    }
  }

  return {
    status: failed > 0 ? "failed" as const : "succeeded" as const,
    summary: `Plugin scheduler tick scanned ${dueJobs.length}, launched ${launched}, failed ${failed}`,
    costCents: 0,
    error: failed > 0 ? `${failed} plugin jobs failed to launch` : null,
  };
}
