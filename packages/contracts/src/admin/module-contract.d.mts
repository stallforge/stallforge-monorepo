export declare const CONTRACT_VERSION: 1;
export declare const ERROR_CODES: readonly [
  'module_missing',
  'module_outside_bundle',
  'module_too_large',
  'module_hash_mismatch',
  'module_not_esm',
  'module_permission_missing',
  'module_duplicate_id',
];
export type ModuleErrorCode = (typeof ERROR_CODES)[number];
export declare const HOST_KEYS: readonly string[];
export declare const SESSION_KEYS: readonly ['identityId', 'permissions'];
export declare function isHash(value: unknown): value is string;
export declare function checkModuleEntry(entry: unknown): { code: ModuleErrorCode; message: string }[];
export declare function checkModuleExport(namespace: unknown): { ok: true } | { ok: false; message: string };
export declare function checkMounted(
  result: unknown,
): { ok: true; unmount: (() => unknown) | null } | { ok: false; message: string };

/** What a plugin module receives. Methods return promises or plain data; the object is frozen. */
export interface AdminModuleHost {
  readonly version: 1;
  readonly plugin: string;
  readonly locale: string;
  readonly api: {
    fetch(
      path: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string },
    ): Promise<{ status: number; headers: Record<string, string>; body: unknown }>;
  };
  readonly session: { readonly identityId: string; readonly permissions: readonly string[] };
  readonly theme: { readonly name: 'light' | 'dark' };
  t(key: string, params?: Record<string, string | number>): string;
  navigate(path: string): void;
  announce(text: string): void;
  setDirty(flag: boolean): void;
}
export interface AdminModule {
  mount(
    container: HTMLElement,
    host: AdminModuleHost,
  ): undefined | { unmount(): unknown } | Promise<undefined | { unmount(): unknown }>;
}
