{
  "manifest_version": 0,
  "name": "__PLUGIN_NAME__",
  "version": "0.1.0",
  "license": "__LICENSE__",
  "type": "example",
  "sdk": "__SDK_RANGE__",
  "entry": "src/index.ts",
  "capabilities": ["events:emit"],
  "events": { "emits": ["example.greeted"] },
  "policies": [{ "resource": "example", "operations": ["read"] }],
  "routes": [{ "method": "GET", "path": "/hello", "handler": "hello", "policy": "example:read" }]
}
