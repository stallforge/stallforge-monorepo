# Hot activation

Operators enable and disable plugins through `POST /api/plugins/:name/activate` and
`POST /api/plugins/:name/deactivate`. In the default `ACTIVATION=swap` mode the
kernel holds the write gate, drains in-flight work, builds and warms a new
application, swaps the stable fetch handler, awaits plugin disposal, then lifts
the gate. Reads keep serving on the old application for the whole window. Writes
answer `503` with `Retry-After` and a closed reason (`swap`, `maintenance`, or
`cutover`).

The drain timeout is `GATE_DRAIN_MS` (default 10 seconds). If the drain cannot
finish, the old application stays and the gate lifts. A build or warm-up failure
runs compensation (the plugin is switched off in the registry but stays enabled
in the plugin list) and keeps the old application.

After ten plugin versions have been loaded since start, the plugin list and
readiness details set `restart_recommended`. Modules are never evicted from the
process; a restart is the only way to reclaim that memory. Set `ACTIVATION=restart`
to skip the swap and only edit the plugin list, answering `restart_required`.
Unreviewed plugins that run in a child process upgrade in place (spawn, ready,
swap, kill) and do not increment that loaded-versions counter, so they do not
recommend a restart on their own.

Limits of this design: raw plugin timers outside jobs are not gated; a response
body still streaming after headers is not tracked as in flight; activating an
already active plugin is a conflict (disable, replace files, then activate);
when a build fails after load the plugin stays enabled so a restart retries it.
