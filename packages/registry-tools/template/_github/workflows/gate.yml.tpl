name: gate
on:
  pull_request:
permissions:
  contents: read
concurrency:
  group: gate-${{ github.ref }}
  cancel-in-progress: true
jobs:
  gate:
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1 verified
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0 verified
        with:
          node-version-file: .node-version
      - run: npm ci --ignore-scripts
      - name: Fetch the published index
        run: |
          mkdir -p previous
          code=$(curl -sS -o previous/index.json -w '%{http_code}' '{{pages_url}}index.json')
          if [ "$code" = 404 ]; then rm -f previous/index.json; elif [ "$code" != 200 ]; then echo "published index answered $code" >&2; exit 1; fi
      - name: Gate and review check
        run: |
          npx --no-install {{tools_bin}} gate run-all --entries entries --work work --previous previous/index.json
          npx --no-install {{tools_bin}} entries prepare-all --entries entries --work work --out built --previous previous/index.json
          npx --no-install {{tools_bin}} review check --entries built --reviews reviews --reviewers reviewers.json --previous previous/index.json
      - name: Fetch the tagged sources and their locked dependencies
        run: npx --no-install {{tools_bin}} rebuild fetch --entries entries --prepared built --out rebuild-work
      - name: Rebuild with no network
        run: |
          sudo unshare --net -- setpriv --reuid "$(id -u)" --regid "$(id -g)" --clear-groups -- \
            env -i PATH="$PATH" node node_modules/.bin/{{tools_bin}} rebuild run --plan rebuild-work/rebuild-plan.json --out rebuilt --require-os-isolation
