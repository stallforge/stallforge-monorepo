// The one place that holds the default registry address. Built from the brand slug so a rename changes one file.
import { brand } from './index.mjs';

export const DEFAULT_REGISTRY_URL = `https://${brand.slug}.github.io/registry/`;
