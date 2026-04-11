type GreetArgs = {
  name: string;
};

type JobArgs = {
  jobKey?: string;
  trigger?: string;
  metadata?: Record<string, unknown>;
};

type WebhookArgs = {
  endpointKey?: string;
  payload?: Record<string, unknown>;
  headers?: Record<string, string>;
};

export async function greet(args: GreetArgs) {
  const name = args.name.trim() || "world";
  return {
    message: `Hello, ${name}!`,
  };
}

export async function sync(args: JobArgs) {
  return {
    status: "ok",
    jobKey: args.jobKey ?? "sync",
    trigger: args.trigger ?? "manual",
    metadata: args.metadata ?? {},
  };
}

export async function incoming(args: WebhookArgs) {
  return {
    accepted: true,
    endpointKey: args.endpointKey ?? "incoming",
    payload: args.payload ?? {},
    headerCount: Object.keys(args.headers ?? {}).length,
  };
}

export default {
  "hello.greet": greet,
  sync,
  incoming,
};
