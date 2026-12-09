name: publish
on:
  push:
    branches: [main]
  schedule:
    - cron: '17 4 * * 1'
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: registry-publish
  cancel-in-progress: false
jobs:
  build:
    runs-on: ubuntu-24.04
    timeout-minutes: 60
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
      - name: Gate, prepare, and build the unsigned site
        run: |
          PREV=previous/index.json
          if [ ! -f "$PREV" ]; then PREV=; fi
          if [ -n "$PREV" ]; then
            npx --no-install {{tools_bin}} gate run-all --entries entries --work work --previous "$PREV"
            npx --no-install {{tools_bin}} entries prepare-all --entries entries --work work --out built --previous "$PREV"
            npx --no-install {{tools_bin}} review check --entries built --reviews reviews --reviewers reviewers.json --previous "$PREV"
            npx --no-install {{tools_bin}} site build --built built --reviews reviews --reviewers reviewers.json --signing-key-id "${{ vars.SIGNING_KEY_ID }}" --previous "$PREV" --out site
          else
            npx --no-install {{tools_bin}} gate run-all --entries entries --work work
            npx --no-install {{tools_bin}} entries prepare-all --entries entries --work work --out built
            npx --no-install {{tools_bin}} review check --entries built --reviews reviews --reviewers reviewers.json
            npx --no-install {{tools_bin}} site build --built built --reviews reviews --reviewers reviewers.json --signing-key-id "${{ vars.SIGNING_KEY_ID }}" --out site
          fi
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2 verified
        with:
          name: unsigned-site
          path: site
          if-no-files-found: error
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2 verified
        with:
          name: prepared-entries
          path: built
          if-no-files-found: error

  rebuild:
    needs: build
    runs-on: ubuntu-24.04
    timeout-minutes: 60
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1 verified
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0 verified
        with:
          node-version-file: .node-version
      - run: npm ci --ignore-scripts
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2 verified
        with:
          name: prepared-entries
          path: built
      - name: Fetch the tagged sources and their locked dependencies
        run: npx --no-install {{tools_bin}} rebuild fetch --entries entries --prepared built --out rebuild-work
      - name: Rebuild with no network
        run: |
          sudo unshare --net -- setpriv --reuid "$(id -u)" --regid "$(id -g)" --clear-groups -- \
            env -i PATH="$PATH" node node_modules/.bin/{{tools_bin}} rebuild run --plan rebuild-work/rebuild-plan.json --out rebuilt --require-os-isolation

  sign:
    needs: [build, rebuild]
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    environment: registry-signing
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1 verified
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0 verified
        with:
          node-version-file: .node-version
      - run: npm ci --ignore-scripts
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2 verified
        with:
          name: unsigned-site
          path: site
      - name: Sign the site
        env:
          SIGNING_KEY_PEM: ${{ secrets.SIGNING_KEY_PEM }}
        run: |
          KEY_FILE="$RUNNER_TEMP/signing-key.pem"
          printf '%s\n' "$SIGNING_KEY_PEM" > "$KEY_FILE"
          chmod 0600 "$KEY_FILE"
          npx --no-install {{tools_bin}} site sign --site site --signing-key "$KEY_FILE" --cert keys/signing-key.json --cert-sig keys/signing-key.json.sig --root-keys keys/root-keys.json
      - name: Remove the signing key
        if: always()
        run: rm -f "$RUNNER_TEMP/signing-key.pem"
      - uses: actions/configure-pages@45bfe0192ca1faeb007ade9deae92b16b8254a0d # v6.0.0 verified
      - uses: actions/upload-pages-artifact@fc324d3547104276b827a68afc52ff2a11cc49c9 # v5.0.0 verified
        with:
          path: site

  deploy:
    needs: sign
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    permissions:
      pages: write
      id-token: write
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346 # v5.0.1 verified
