---
title: Translations plugin
section: Plugins
order: 85
---

# Translations Plugin

Store content translations are keyed by entity type, entity id, locale, field, and content text. Operators manage rows through admin routes; the storefront reads a resolved view through a publishable route.

## Manage Translation Rows

`PUT /translations`, `GET /translations`, and `DELETE /translations/:id` use `translations:write` and `translations:read`. Put stores a canonical language tag, answers `201` on create and `200` on update of the same key, and refuses a bad entity type, entity id, locale, field, empty or over-20000-character content, a non-string content value, and unknown body keys (`bad_input`). List filters by entity type, entity id, and locale, orders by id, and paginates with `limit` and `cursor`.

## Resolve Storefront Fields Through a Locale Chain

`GET /store/translations/:entity_type/:entity_id` (policy `publishable`) resolves each field through the chain: requested locale, its language, the store `default_locale` setting, that setting's language, then `en`. Resolution is field by field, so one field can keep a French value while another falls back to English. The answer carries `entity_type`, `entity_id`, `locale`, `fields`, and `resolved_locales`, allow-listed in `public-fields.json`. The answer also sets `Vary: Accept-Language`. Query `locale` wins over `Accept-Language`; an invalid query locale is `bad_input`; an invalid language header is ignored.

## Keep Translated Text Public by Design

Translations are public store content. Do not store private text here. The plugin reads only its own tables, so it cannot check that an entity still exists; orphan rows stay until an operator deletes them.

## Caching Translated Answers

The store route declares no cache. A future cached version must read the locale from the query string only, because the response cache key ignores request headers. Keep the `Vary: Accept-Language` header when you add caching so shared caches stay correct.
