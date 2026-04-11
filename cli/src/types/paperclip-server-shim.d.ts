declare module "@paperclipai/server" {
  export interface StartedServer {
    apiUrl: string;
    databaseUrl: string;
    host: string;
    listenPort: number;
  }

  export function startServer(): Promise<StartedServer>;
}
