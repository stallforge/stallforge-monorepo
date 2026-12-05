export interface HostHandle {
  load(dir: string): Promise<{ state: string; errors: string[] }>;
  unload(name: string): Promise<unknown>;
  callHandler(plugin: string, handler: string, input?: unknown): Promise<unknown>;
  audit(): Promise<{ plugin: string; action: string; outcome: string; details: unknown }[]>;
  close(): Promise<void>;
}
export interface HostAdapter {
  create(): Promise<HostHandle>;
}
export function createTestkitAdapter(): HostAdapter;
