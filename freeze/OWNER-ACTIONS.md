# Owner actions

These steps are the owner's. An assistant may prepare them but must not do them, and must ask before the first push and before creating any GitHub repository. Record each finished step in `owner-gates.json`. Run `node scripts/freeze-check.mjs` to see what is still open.

## Stops the freeze

1. **Name.** Decide the final product name. Check the trademark. Register the npm scope. When it is registered set `name.npm_scope_registered` to true. The GitHub organization is already registered and the project has no domain, so nothing else is needed. If the freeze must go on before the scope is registered, record an explicit waiver in `name.owner_waiver` with your name, the date and the reason. Until one of the two is done the freeze check reports "blocked" and stops.
2. **Money spot-check.** Pick at least 10 vectors from `packages/contracts/vectors/money-vectors.json` across the categories, work each by hand from the rules in `packages/contracts/specs/money.md`, and compare. Record your name, the date and the vector ids in `money_spot_check`. Until then the spec stays provisional, the freeze check warns, and a 1.0 release of money code is refused.

## Needed before anything is public

3. **GitHub organization.** It is already registered, so there is nothing to create and no gate to set. Check that you are an owner and that its members, default permissions and Actions settings suit private repositories.
4. **GitHub repository.** Create the private GitHub repository `stallforge/stallforge-monorepo` yourself, or tell the assistant to do it after a written yes. Never let it create one without asking you first. Set `github_repositories_created`.
5. **First push.** Confirm the first push of `active-dev` yourself. Check first that the repository root and the branch are right (`git rev-parse --show-toplevel`, `git branch --show-current`) and that no secret or test credential is staged. Never push `main`. Set `first_push_confirmed`.
6. **Branch protection.** Protect `main`: changes only through a pull request from `active-dev`, merged by you with a merge commit. Set `main_protected`.
7. **Signing key.** Register your SSH signing key on GitHub so signed commits show as verified. Set `signing_key_registered`.
8. **Release gate variable.** The monorepo has one root CI and one release workflow; there is no cross-repository token. When ready to publish, set the repository variable `RELEASE_ENABLED` after trusted publishing is configured. Until then leave `cross_repo_token_set` false (unused) and keep the publish job off.
9. **Trusted publishing.** After the name is registered, re-point each package trusted publisher (contracts, plugin-sdk, cli) to `stallforge/stallforge-monorepo` and the release workflow (interactive 2FA). Use staged publishing for plugin-sdk and contracts. Deprecate or remove the old `plugin-template` package and the other old npm packages. Archive the old repositories after the first monorepo publish. Set `trusted_publishing_configured`. The packages stay `private` until you decide to publish.

## Steps added for the monorepo first release

14. **Package list.** Read the `npm pack --dry-run` file list for `@stallforge/contracts`, `@stallforge/plugin-sdk` and `@stallforge/cli` (plugin-template is not published; runtime is an image). Approve it, then set `package_list_approved` in `owner-gates.json`. Search the lists for `.local`, `.env`, `master.key` and `credentials` first.
15. **Release dry run.** After a green merge gate, run `npm publish --dry-run` per package in order contracts, plugin-sdk, cli. Do not publish. Confirm the publish job in `.github/workflows/release.yml` stays gated on `vars.RELEASE_ENABLED` and has no `NPM_TOKEN`.
16. **Trusted publishers.** Re-point each package trusted publisher to `stallforge/stallforge-monorepo` and the release workflow (interactive 2FA). Set `trusted_publishing_configured`.
17. **Enable release.** Set the repository variable `RELEASE_ENABLED` to true only after trusted publishers are re-pointed. Set `release_enabled_set`.
18. **First monorepo publish.** Promote `active-dev` to `main` with a merge-commit PR and a green CI on `main`, then dispatch the release workflow **on `main` only** (the workflow refuses other branches). Changesets order: contracts 0.4.0, plugin-sdk 0.4.0, cli 0.2.0. Verify with `npm view`. Set `first_monorepo_publish_done`. Never reuse a published version. Archive the old repositories after the first publish.

## To review

10. **CI actions.** The workflow files use action versions pinned to full commit SHAs. Check them.
11. **First CI run.** Check that the test matrix passes on Node 26 and on Node 24.15 for the monorepo root.
12. **Design choices to review.** Read the section "Design choices to review" in each plan summary. The main ones: plugin names have no npm-style scope; jobs are declared in the manifest and the plugin can only change their schedule; there is no logger area and no number-series area in version 0; an in-flight idempotency entry older than five minutes counts as abandoned; the exponent table is limited to the currencies listed; a column is filterable only when it is in a declared index.
13. **Slots whose handler shape is pending.** Confirm the freeze `no-shape-pending` check stays green (every slot suite runs a shape case on its reference plugin).

## Steps added by the PostgreSQL release

19. **Second vendor result or waiver.** Run a second managed PostgreSQL vendor (not the one already exercised) with `packages/runtime/tools/vendor-probe.mjs`, or record a waiver of at least 40 characters. Set `second_vendor_result` (vendor label and date) or `second_vendor_waiver` in `owner-gates.json` yourself. Env files stay outside every repository.
20. **RLS default decision.** Decide whether the row-level security backup stays on by default after the measured overhead. Record `rls_default_decided`.
21. **Image plugin pin.** Confirm `packages/runtime/image-plugins.json` matches the hash from `plugins/database-postgres/tools/print-hash.mjs` before tagging a runtime image. database-postgres stays private and is not published; it ships only inside the runtime image. Publishing covers contracts, plugin-sdk and cli through the release workflow only (steps 14–18).
