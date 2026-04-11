declare module "smithers-orchestrator" {
  export type AgentLike = {
    id?: string;
    model?: string;
    tools?: any[];
    generate: (args: any) => any;
  };

  export type MemoryNamespace = any;
  export type RetrievalResult = any;
  export type SmithersEvent = any;
  export type SmithersWorkflow<T = any> = any;

  export const Approval: any;
  export const ContinueAsNew: any;
  export const Kanban: any;
  export const MergeQueue: any;
  export const Parallel: any;
  export const Poller: any;
  export const Saga: any;
  export const Signal: any;
  export const Timer: any;
  export const TryCatchFinally: any;
  export const WaitForEvent: any;
  export const Worktree: any;

  export const ClaudeCodeAgent: any;
  export const CodexAgent: any;
  export const GeminiAgent: any;
  export const PiAgent: any;
  export const KimiAgent: any;
  export const ForgeAgent: any;
  export const AmpAgent: any;

  export const MemoryService: any;
  export const RagService: any;
  export const createMemoryLayer: any;
  export const createMemoryStore: any;
  export const createRagPipeline: any;
  export const createRagTool: any;
  export const createSqliteVectorStore: any;
  export function namespaceToString(namespace: any): string;

  export function createSmithers(...args: any[]): any;
  export function runWorkflow(...args: any[]): Promise<any>;
  export function defineTool(config: any): any;
  export function getDefinedToolMetadata(tool: any): any;

  export class Gateway {
    constructor(options?: any);
    register(key: string, workflow: any, options?: any): this;
    listen(options?: { port?: number }): Promise<any>;
    close(): Promise<void>;
  }

  export const prometheusContentType: string;
  export function renderPrometheusMetrics(): string;
  export const smithersMetrics: any;
}

declare module "smithers-orchestrator/jsx-runtime" {
  export const Fragment: any;
  export function jsx(type: any, props: any, key?: any): any;
  export function jsxs(type: any, props: any, key?: any): any;
  export function jsxDEV(type: any, props: any, key?: any): any;

  export namespace JSX {
    type Element = any;
    interface IntrinsicElements {
      [name: string]: any;
    }
  }
}

declare module "smithers-orchestrator/jsx-dev-runtime" {
  export * from "smithers-orchestrator/jsx-runtime";
}
