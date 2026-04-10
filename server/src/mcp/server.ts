import type { ServerConfig } from "../config.js";
import { createProductMcpTools, type ProductMcpTool } from "./tools.js";

type JsonRpcId = string | number | null;

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: any;
};

type ProductMcpServerOptions = {
  config: ServerConfig;
  name?: string;
  version?: string;
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
};

type ProductMcpServerHandle = {
  close: () => Promise<void>;
  tools: ProductMcpTool[];
};

const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

export async function serveProductMcpServer(options: ProductMcpServerOptions): Promise<ProductMcpServerHandle> {
  const server = new ProductMcpStdioServer(options);
  server.start();
  return {
    tools: server.tools,
    close: async () => server.close(),
  };
}

class ProductMcpStdioServer {
  readonly tools: ProductMcpTool[];
  private readonly toolsByName: Map<string, ProductMcpTool>;
  private readonly stdin: NodeJS.ReadStream;
  private readonly stdout: NodeJS.WriteStream;
  private readonly name: string;
  private readonly version: string;
  private buffer = "";
  private started = false;

  constructor(options: ProductMcpServerOptions) {
    this.tools = createProductMcpTools(options.config);
    this.toolsByName = new Map(this.tools.map((tool) => [tool.name, tool]));
    this.stdin = options.stdin ?? process.stdin;
    this.stdout = options.stdout ?? process.stdout;
    this.name = options.name ?? "paperclip-smithers";
    this.version = options.version ?? "0.1.0";
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", this.onData);
    this.stdin.on("end", this.onEnd);
    this.stdin.resume();
  }

  async close() {
    if (!this.started) return;
    this.started = false;
    this.stdin.off("data", this.onData);
    this.stdin.off("end", this.onEnd);
    if (this.stdin.listenerCount("data") === 0) {
      this.stdin.pause();
    }
  }

  private readonly onData = (chunk: string | Buffer) => {
    this.buffer += chunk.toString();
    while (true) {
      const index = this.buffer.indexOf("\n");
      if (index === -1) break;
      const line = this.buffer.slice(0, index).replace(/\r$/, "");
      this.buffer = this.buffer.slice(index + 1);
      if (!line.trim()) continue;
      void this.handleLine(line);
    }
  };

  private readonly onEnd = () => {
    void this.close();
  };

  private async handleLine(line: string) {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch (error) {
      this.sendError(null, -32700, "Parse error", { message: error instanceof Error ? error.message : String(error) });
      return;
    }

    if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      if ("id" in message) {
        this.sendError(message.id ?? null, -32600, "Invalid Request");
      }
      return;
    }

    const isNotification = !("id" in message);
    if (isNotification) {
      this.handleNotification(message.method);
      return;
    }

    try {
      const result = await this.dispatch(message.method, message.params ?? {});
      this.sendResult(message.id ?? null, result);
    } catch (error) {
      this.sendError(
        message.id ?? null,
        -32603,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private handleNotification(method: string) {
    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return;
    }
  }

  private async dispatch(method: string, params: any) {
    switch (method) {
      case "initialize":
        return {
          protocolVersion:
            typeof params?.protocolVersion === "string" ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION,
          capabilities: {
            tools: {
              listChanged: false,
            },
          },
          serverInfo: {
            name: this.name,
            version: this.version,
          },
        };
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: this.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: jsonSchemaForTool(tool),
            annotations: {
              readOnlyHint: !tool.sideEffect,
            },
          })),
        };
      case "tools/call":
        return this.callTool(params);
      case "resources/list":
        return { resources: [] };
      case "resources/templates/list":
        return { resourceTemplates: [] };
      case "prompts/list":
        return { prompts: [] };
      default:
        throw new Error(`Method not found: ${method}`);
    }
  }

  private async callTool(params: any) {
    const name = params?.name;
    if (typeof name !== "string") {
      return toolFailure("INVALID_INPUT", "Tool name is required");
    }

    const tool = this.toolsByName.get(name);
    if (!tool) {
      return toolFailure("NOT_FOUND", `Tool not found: ${name}`, { name });
    }

    const args = params?.arguments ?? {};
    const parsed = await tool.inputSchema.safeParseAsync(args);
    if (!parsed.success) {
      return toolFailure("INVALID_INPUT", "Tool input validation failed", {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      });
    }

    const result = await tool.tool.execute(parsed.data);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
      ...(result.ok ? {} : { isError: true }),
    };
  }

  private sendResult(id: JsonRpcId, result: unknown) {
    this.write({
      jsonrpc: "2.0",
      id,
      result,
    });
  }

  private sendError(id: JsonRpcId, code: number, message: string, data?: unknown) {
    this.write({
      jsonrpc: "2.0",
      id,
      error: {
        code,
        message,
        ...(data === undefined ? {} : { data }),
      },
    });
  }

  private write(message: unknown) {
    this.stdout.write(`${JSON.stringify(message)}\n`);
  }
}

function jsonSchemaForTool(tool: ProductMcpTool) {
  const schema = (tool.tool.inputSchema as any)?.jsonSchema;
  if (schema && typeof schema === "object") return schema;
  return {
    type: "object",
    properties: {},
    additionalProperties: false,
  };
}

function toolFailure(code: string, message: string, details?: Record<string, unknown>) {
  const payload = {
    ok: false,
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
  };

  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: true,
  };
}
