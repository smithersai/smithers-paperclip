import { Gateway } from "smithers-orchestrator";
import paperclipUnified from "./paperclip-unified.workflow.js";

export function registerWorkflows(gateway: Gateway) {
  gateway.register("paperclip.unified", paperclipUnified, { schedule: "* * * * *" });
}

export { paperclipUnified };
