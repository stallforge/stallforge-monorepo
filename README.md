# Stallforge

Headless, developer-first commerce platform as a small kernel with plugins on one SDK.

## Setup

```bash
npm ci --ignore-scripts
npm run ts6:install
npx husky
```

## Commands

```bash
npm run lint
npm run typecheck
npm test
npm run ci:local
npm run docs:dev
npm run docs:build
npm run docs:check
```

`ci:local` is the local CI gate. A missing tool prints `NOT RUN` and exits 2; that is never counted as passed.

## Documentation

Product guides, slot contracts, and built-in plugin documentation live in [docs/index.md](docs/index.md) and [docs/README.md](docs/README.md).

## Alpha and security

- [ALPHA.md](ALPHA.md) explains the invite-only alpha, what works and what is not built.
- [SECURITY.md](SECURITY.md) explains how to report a vulnerability privately.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final.
