// The shared module contract. This folder may name the package scope; other admin sources import from here.
export type {
  AdminModule,
  AdminModuleHost,
  ModuleErrorCode,
} from '@stallforge/contracts/admin/module-contract';
export {
  CONTRACT_VERSION,
  checkModuleEntry,
  checkModuleExport,
  checkMounted,
  ERROR_CODES,
  HOST_KEYS,
  isHash,
  SESSION_KEYS,
} from '@stallforge/contracts/admin/module-contract';
