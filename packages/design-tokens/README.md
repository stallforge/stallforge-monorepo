# `@stallforge/design-tokens`

Design tokens as CSS custom properties (`--ds-*`) for the admin shell and the starter storefront.

## Imports

```css
@import "@stallforge/design-tokens/tokens.css";
@import "@stallforge/design-tokens/theme.css";
```

Contrast helpers (plain functions, no runtime deps):

```js
import { contrastRatio, checkPairs } from '@stallforge/design-tokens/contrast';
```

## Surfaces

- Light defaults live on `:root`.
- Dark values apply under `[data-theme="dark"]` and under `@media (prefers-color-scheme: dark)` when no explicit light theme is set.
- The starter warm override lives under `[data-surface="storefront"]`.

Plugins use these variables only. They ship no CSS, fonts or icons of their own.

## About the name

Stallforge is a placeholder product name until the owner confirms the final brand.
