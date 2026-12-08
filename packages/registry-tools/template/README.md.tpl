# {{display_name}} plugin registry

This repository is the source of truth for listed plugins. Contributors add one plugin by opening a pull request that adds one small pointer file under `entries/`. CI rebuilds every listed version from the pinned source, builds the signed index, and publishes static files to GitHub Pages at {{pages_url}}.

## For contributors

1. Publish your plugin source in its own public repository and tag a release.
2. Add `entries/<plugin-name>.json` with the repository URL, version, tag and 40-character commit. See [CONTRIBUTING.md](CONTRIBUTING.md).
3. Open a pull request. The `gate` workflow runs with a read-only token and no secrets. It must pass before merge.

A published version never changes. To ship a fix, add a new version row and open another pull request.

## For maintainers

After reading the code at the exact commit, add a review record under `reviews/` and keep `reviewers.json` accurate. CODEOWNERS protects those paths. See the publishing guide that ships with `{{tools_package}}`.

## Pages address

{{pages_url}}
