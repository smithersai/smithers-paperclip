import { PaperclipApiError } from "./client.js";

export type McpTextResponse = {
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
};

export function formatTextResponse(value: unknown): McpTextResponse {
  return {
    content: [
      {
        type: "text",
        text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
  };
}

export function formatErrorResponse(error: unknown): McpTextResponse {
  const details = error instanceof PaperclipApiError
    ? {
        error: error.message,
        status: error.status,
        method: error.method,
        path: error.path,
        body: error.body,
      }
    : { error: error instanceof Error ? error.message : String(error) };
  return { ...formatTextResponse(details), isError: true };
}
