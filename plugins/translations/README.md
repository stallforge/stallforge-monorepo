# @stallforge/translations

Store content translations keyed by entity, locale and field. You manage rows through
`PUT/GET /translations` and `DELETE /translations/:id`, and the storefront reads a resolved view
from `GET /store/translations/:entity_type/:entity_id` with a locale fallback chain and a
`Vary: Accept-Language` header. See `docs/plugins/translations.md` for the chain order and content
limits.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source
code only through the brand module of the contracts package. Metadata files, such as this readme,
the package manifest and the changelog, may carry it.
