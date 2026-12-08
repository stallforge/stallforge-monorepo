# Trust and containment

This document states what the runtime trusts, what the in-process guard can and cannot do, and how operators approve plugins. The runtime is a guardrail, not a sandbox. Operators who run their own container orchestration may add isolation outside the project.

## Trust levels

Plugins declare a trust level in the plugin list.

- **official or reviewed** plugins run in-process with the kernel.
- **unreviewed** plugins load only when the instance setting `plugins.allow_unreviewed` is on and the process runs on Node 25 or later. When either condition fails the loader refuses with `unreviewed_setting_off` or `unreviewed_node_too_old`. When both pass, the plugin runs in a supervised child process (see below). This is a guardrail, not a sandbox.
- The **database provider** is always official and in-process (tier 0). A database plugin with any other trust level is refused before its bundle is imported. The official database plugin that ships in the image is hash-pinned by the image build (`image-plugins.json`); there is no signature check until a registry exists. A mismatched pin refuses the load before the bundle is imported.

## Bundle scan

Before a plugin module is imported, the loader scans the bundle source. Imports of runtime internals, bare packages outside the allow-list, and forbidden Node modules are refused with a closed API code. The scan is a heuristic and is stricter than the stated requirement: a plugin that reaches for internals never runs, and a probe in the refused module stays unset. The scan is not a substitute for review.

## Bundle hash and load key

The loader reads the bundle bytes only after the recorded SHA-256 matches, and imports the file named by that hash (or the manifest entry) with a `sha` and a fresh `load` query so each load is a new module instance. That guarantees a substituted file is refused before import and that two loads of the same plugin do not share module state. It does not verify a signature (there is no registry signature yet), it never evicts earlier module instances from memory, and tier 0 (official database) plugins still run in-process with the kernel.

## Guard (in-process)

Each plugin call runs under the kernel guard:

- a timeout cuts a slow call;
- five consecutive failures open the circuit breaker and deactivate the plugin;
- a synchronous stretch over the block limit opens the breaker;
- a loop sampler watches for blocks that continue after an await, and attributes the block when one candidate is clear;
- domain answers from the closed error list never count as failures;
- there is no half-open state: an open breaker stays open until an operator reactivates the plugin or the process restarts;
- kernel health stays green while a plugin is deactivated.

What the guard cannot do:

- a first block is detected only after it ends;
- an infinite synchronous loop cannot be interrupted in-process; the container shows unhealthy and the operator or the platform restarts it;
- timers made through promise-based helpers are not tracked.

## Approval

An operator with the install permission must confirm the exact capability list (and network domains) a plugin asks for, by route or by the `plugin approve` command. A wrong confirmation is refused and audited. A plugin that replaces a required plugin in an exclusive slot must also pass that slot's contract suite against its own bundle. Approval is recorded; the plugin starts at the next boot (or after a restart when the process is already running).

## Child-process path

An unreviewed plugin that passes the gate runs as one child process of the runtime. Host and child speak JSON over the Node IPC channel. The child builds the same SDK facade the in-process path uses; every SDK call is checked in the host under the plugin name the supervisor owns.

What the child may read: exactly five files (the child host, three SDK modules, and its own bundle). No folder is granted. The child environment is empty. Spawn flags turn the Node permission model on, disallow code generation from strings, and cap the heap (128 MB by default). Without network permission, DNS, sockets, workers, child processes and native addons are denied inside the child.

Network for a child goes only through the host fetch path: declared and approved domains, blocked-address checks, pinned connect for dynamic egress, no redirects, and header-only secret substitution with redaction of answers. An unreviewed plugin that declares `network:fetch_dynamic` is refused at inspect time.

The supervisor pings about every half block limit and kills a silent child after two block limits. Three consecutive call timeouts, a message flood, malformed messages, or a heap kill also stop the process. Pending calls are rejected as soon as the process exits. Respawn uses capped exponential backoff and gives up after five restarts in one minute; the plugin is then deactivated with an audit entry. Host registrations are dropped before a respawn and re-attached after it.

Upgrade spawns the new process, waits until it has loaded and listed handlers, swaps, then kills the old process. Removal and shutdown kill the process. Child loads do not increment the loaded-versions counter, so they never trigger a restart recommendation by themselves.

What this path cannot do: the child runs as the same OS user and can still signal the host; a host killed with SIGKILL can leave a child until the container stops; the permission model is experimental and changes between Node versions; `process.send` is reachable by plugin code and gives it nothing it lacks through the host. The sentence stays: guardrail, not a sandbox.

## Outside the project

Because containment here is a guardrail, not a sandbox, operators may place further isolation around the process (separate containers, network policy, file mounts) using their own orchestration. That isolation is outside this repository's responsibility.
