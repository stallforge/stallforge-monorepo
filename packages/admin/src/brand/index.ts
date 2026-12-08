// The only admin module that reads the product name. Other source files import from here.
import { brand } from '@stallforge/contracts/brand';

export { brand };
export const ADMIN_TITLE = brand.displayName;
export const DOCS_URL = `https://github.com/${brand.slug}/${brand.slug}-monorepo#readme`;
