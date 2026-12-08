# @stallforge/privacy-retention

Core privacy and retention plugin. It turns a customer deletion request into a
tracked erasure request, emits the erasure event for every plugin that holds
personal data to anonymize its own rows, completes the request only when every
expected plugin has reported, and stores retention policies, legal holds,
consent records and an append-only privacy ledger.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source
code only through the brand module of the contracts package. Metadata files, such as this readme,
the package manifest and the changelog, may carry it.
