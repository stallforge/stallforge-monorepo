# Keys

Commit only certificate files here: `signing-key.json`, `signing-key.json.sig`, and the public root key list (`root-keys.json`). Never commit a private key or a PEM file.

The offline root private key stays offline. The CI signing private key lives only as the `SIGNING_KEY_PEM` secret of the protected `registry-signing` environment. See the key ceremony guide in the tools documentation for the full checklist.
