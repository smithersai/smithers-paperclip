export const type = "opencode_local" as const;
export const label = "OpenCode (local)";
export const DEFAULT_OPENCODE_LOCAL_MODEL = "openai/gpt-5.2-codex";
export const models = [
  { id: "openai/gpt-5.2-codex", label: "GPT-5.2 Codex" },
  { id: "openai/gpt-5.4", label: "GPT-5.4" },
  { id: "openai/gpt-5.2", label: "GPT-5.2" },
];
