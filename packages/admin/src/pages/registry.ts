// pages/registry.ts: the only file that calls the glob, so node tests can load build-registry.ts without Vite. The glob is eager on purpose: a register file only holds a lazy import.

import type { PageComponent } from '../shell/routes.ts';
import { buildRegistry, type PageEntry } from './build-registry.ts';

const modules = import.meta.glob('./*/register.ts', { eager: true }) as Record<
  string,
  { default: PageEntry<PageComponent> | readonly PageEntry<PageComponent>[] }
>;

export const registry = buildRegistry<PageComponent>(modules);
