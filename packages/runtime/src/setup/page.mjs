// One self-contained setup document: administrator, sign-in, attach, connection and cutover.
import { brand } from '#contracts/brand';
import { ACK_TEXT } from '../database/tls-policy.mjs';

const PLUGIN = 'database-postgres';

function esc(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildCsp(nonce) {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function styles() {
  return `
:root { color-scheme: light; --ink:#1a1a1a; --muted:#5a5a5a; --line:#d0d0d0; --bg:#f7f5f1; --panel:#fff; --ok:#1b6b3a; --bad:#8b1e1e; --accent:#245b8a; }
* { box-sizing: border-box; }
body { margin:0; font:16px/1.45 "IBM Plex Sans", "Segoe UI", sans-serif; color:var(--ink); background:linear-gradient(160deg,#f7f5f1 0%,#e8eef4 55%,#f7f5f1 100%); min-height:100vh; }
main { max-width:42rem; margin:0 auto; padding:2rem 1.25rem 4rem; }
h1 { font:700 1.75rem/1.2 "IBM Plex Serif", Georgia, serif; margin:0 0 .35rem; }
.lead { color:var(--muted); margin:0 0 1.5rem; }
section { display:none; background:var(--panel); border:1px solid var(--line); padding:1.1rem 1.2rem 1.25rem; margin:0 0 1rem; }
section.active { display:block; }
h2 { font-size:1.05rem; margin:0 0 .75rem; }
label { display:block; font-size:.85rem; margin:.65rem 0 .25rem; color:var(--muted); }
input, select, textarea, button { font:inherit; }
input, select, textarea { width:100%; padding:.55rem .65rem; border:1px solid var(--line); background:#fff; }
textarea { min-height:5rem; font-family:ui-monospace, monospace; font-size:.85rem; }
.row { display:flex; flex-wrap:wrap; gap:.5rem; margin-top:1rem; }
button { cursor:pointer; border:1px solid var(--accent); background:var(--accent); color:#fff; padding:.55rem .9rem; }
button.secondary { background:#fff; color:var(--accent); }
button:disabled { opacity:.55; cursor:not-allowed; }
#ack-wrap { display:none; }
table { width:100%; border-collapse:collapse; margin-top:.75rem; font-size:.9rem; }
th, td { text-align:left; padding:.35rem .4rem; border-bottom:1px solid var(--line); vertical-align:top; }
.ok { color:var(--ok); } .bad { color:var(--bad); }
#findings, #progress, #final, #msg { margin-top:.75rem; font-size:.9rem; }
#progress li { margin:.2rem 0; }
.hidden { display:none !important; }
`.trim();
}

function scriptSource(stage) {
  // Plain function body compiled into a script element. Dynamic text uses textContent only.
  return `
(function () {
  var stage = ${JSON.stringify(stage)};
  var plugin = ${JSON.stringify(PLUGIN)};
  var ackExact = ${JSON.stringify(ACK_TEXT)};
  var bearer = null;
  function $(id) { return document.getElementById(id); }
  function el(tag) { return document.createElement(tag); }
  function show(id) {
    document.querySelectorAll('section[data-step]').forEach(function (node) {
      node.classList.toggle('active', node.getAttribute('data-step') === id);
    });
  }
  function msg(text, bad) {
    var node = $('msg');
    node.textContent = text || '';
    node.className = bad ? 'bad' : '';
  }
  function val(id) { return ($(id).value || '').trim(); }
  function errMsg(data, fallback) {
    if (data && data.error && data.error.message) return data.error.message;
    if (data && data.message) return data.message;
    return fallback;
  }
  function headers(extra) {
    var out = { accept: 'application/json' };
    if (extra) Object.keys(extra).forEach(function (k) { out[k] = extra[k]; });
    if (bearer) out.authorization = 'Bearer ' + bearer;
    return out;
  }
  async function post(path, body) {
    var init = {
      method: 'POST',
      credentials: 'same-origin',
      headers: headers(body === undefined ? null : { 'content-type': 'application/json' }),
    };
    // Activate/deactivate and some setup POSTs refuse any body, including {}.
    if (body !== undefined) init.body = JSON.stringify(body);
    var res = await fetch(path, init);
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { res: res, data: data };
  }
  async function get(path) {
    var res = await fetch(path, { credentials: 'same-origin', headers: headers() });
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { res: res, data: data };
  }
  function connectionBody(extra) {
    var body = {
      owner_url: val('owner_url'),
      runtime_url: val('runtime_url'),
      pooled: $('pooled').value === 'pooled',
      tls_mode: $('tls_mode').value,
    };
    var ca = val('ca_pem');
    if (ca) body.ca_pem = ca;
    if (body.tls_mode === 'encrypted-unverified') {
      body.acknowledge_unverified = true;
      body.acknowledgement = val('acknowledgement');
    }
    if (body.tls_mode === 'plain-local') body.local = true;
    if (extra) Object.keys(extra).forEach(function (k) { body[k] = extra[k]; });
    return body;
  }
  function renderChecks(checks) {
    var table = $('checks');
    while (table.firstChild) table.removeChild(table.firstChild);
    var head = el('tr');
    ['check', 'result', 'message'].forEach(function (label) {
      var th = el('th'); th.textContent = label; head.appendChild(th);
    });
    table.appendChild(head);
    (checks || []).forEach(function (check) {
      var tr = el('tr');
      var a = el('td'); a.textContent = check.id || '';
      var b = el('td'); b.textContent = check.ok ? 'pass' : 'fail'; b.className = check.ok ? 'ok' : 'bad';
      var c = el('td'); c.textContent = check.message || check.detail || '';
      tr.appendChild(a); tr.appendChild(b); tr.appendChild(c);
      table.appendChild(tr);
    });
  }
  function renderFindings(findings) {
    var box = $('findings');
    while (box.firstChild) box.removeChild(box.firstChild);
    if (!findings) return;
    var p = el('p'); p.textContent = findings.summary || findings.code || '';
    box.appendChild(p);
    (findings.choices || []).forEach(function (choice) {
      var btn = el('button');
      btn.type = 'button';
      btn.className = 'secondary';
      btn.textContent = choice.label || choice.id;
      btn.addEventListener('click', function () {
        if (choice.id === 'pin_ca') { $('ca_pem').focus(); }
        if (choice.id === 'unverified') {
          $('tls_mode').value = 'encrypted-unverified';
          syncAck();
        }
      });
      box.appendChild(btn);
    });
  }
  function syncAck() {
    var on = $('tls_mode').value === 'encrypted-unverified';
    $('ack-wrap').style.display = on ? 'block' : 'none';
    $('ack-label').textContent = 'Type exactly: ' + ackExact;
  }
  function setFinal(text) { $('final').textContent = text; }
  async function pollStatus() {
    var list = $('progress');
    while (list.firstChild) list.removeChild(list.firstChild);
    for (;;) {
      var out = await get('/api/setup/database/status');
      var data = out.data || {};
      while (list.firstChild) list.removeChild(list.firstChild);
      var step = el('li'); step.textContent = 'step: ' + (data.step || data.state || 'unknown');
      list.appendChild(step);
      (data.tables || data.progress || []).forEach(function (row) {
        var li = el('li');
        var name = row.table || row.name || '';
        var copied = row.copied != null ? row.copied : row.done;
        var total = row.total != null ? row.total : row.count;
        li.textContent = name + ': ' + copied + ' of ' + total;
        list.appendChild(li);
      });
      if (data.state === 'done') {
        setFinal('Migration finished. The instance is on PostgreSQL.');
        show('done');
        return;
      }
      if (data.state === 'failed') {
        setFinal('Migration failed: ' + (data.error_code || data.error || 'unknown'));
        msg(data.error_code || 'migration failed', true);
        return;
      }
      await new Promise(function (resolve) { setTimeout(resolve, 1000); });
    }
  }
  $('tls_mode').addEventListener('change', syncAck);
  syncAck();
  if (stage === 'setup') show('admin');
  else show('sign-in');

  $('admin-submit').addEventListener('click', async function () {
    msg('');
    var out = await post('/api/setup/admin', {
      token: val('token'),
      email: val('email'),
      password: val('password'),
      display_name: val('display_name'),
    });
    if (!out.res.ok) { msg(errMsg(out.data, 'administrator step failed'), true); return; }
    show('sign-in');
    $('signin-email').value = val('email');
    $('signin-password').value = val('password');
  });
  $('signin-submit').addEventListener('click', async function () {
    msg('');
    // Bearer: cookie mode needs a configured https/localhost public URL; setup often runs without one.
    var out = await post('/api/auth/sign-in', {
      email: val('signin-email'),
      password: val('signin-password'),
      mode: 'bearer',
    });
    if (!out.res.ok) { msg(errMsg(out.data, 'sign-in failed'), true); return; }
    bearer = out.data && out.data.token;
    if (!bearer) { msg('sign-in failed: no token', true); return; }
    show('attach');
  });
  $('attach-submit').addEventListener('click', async function () {
    msg('');
    var out = await post('/api/plugins/' + plugin + '/activate');
    // Already active is success for this step (re-entry / prior smoke activate).
    var code = out.data && out.data.error && out.data.error.code;
    var already = out.res.status === 409 && code === 'conflict';
    if (!out.res.ok && !already) { msg(errMsg(out.data, 'attach failed'), true); return; }
    show('connection');
  });
  $('test-submit').addEventListener('click', async function () {
    msg('');
    var out = await post('/api/setup/database/test', connectionBody());
    if (!out.res.ok) { msg(errMsg(out.data, 'test failed'), true); return; }
    renderChecks(out.data.checks || []);
    renderFindings(out.data.findings);
    msg(out.data.ready_for_migration ? 'Ready for migration.' : 'Not ready yet.');
  });
  $('dry-submit').addEventListener('click', async function () {
    msg('');
    var out = await post('/api/setup/database/migrate', connectionBody({ dry_run: true }));
    if (!out.res.ok) { msg(errMsg(out.data, 'dry run failed'), true); return; }
    show('progress');
    await pollStatus();
    show('connection');
  });
  $('migrate-submit').addEventListener('click', async function () {
    msg('');
    var out = await post('/api/setup/database/migrate', connectionBody());
    if (!out.res.ok) { msg(errMsg(out.data, 'migrate failed'), true); return; }
    show('progress');
    await pollStatus();
  });
})();
`.trim();
}

/**
 * @param {{ nonce: string, stage: string }} input
 * @returns {{ html: string, csp: string }}
 */
export function renderSetupPage({ nonce, stage }) {
  if (typeof nonce !== 'string' || nonce.length < 8) throw new TypeError('nonce is required');
  const current = stage === 'setup' ? 'setup' : 'system';
  const title = `${esc(brand.displayName)} setup`;
  const css = styles();
  const js = scriptSource(current);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style nonce="${esc(nonce)}">${css}</style>
</head>
<body>
<main>
  <h1>${title}</h1>
  <p class="lead">Create the first administrator, sign in, attach PostgreSQL, then test and migrate. Connection URLs stay in this page only.</p>
  <p id="msg" role="status"></p>

  <section data-step="admin" id="step-admin">
    <h2>Administrator</h2>
    <label for="token">Setup token</label>
    <input id="token" name="token" type="password" autocomplete="off">
    <label for="email">Email</label>
    <input id="email" name="email" type="email" autocomplete="username">
    <label for="display_name">Display name</label>
    <input id="display_name" name="display_name" type="text" autocomplete="nickname">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="new-password">
    <div class="row"><button type="button" id="admin-submit">Create administrator</button></div>
  </section>

  <section data-step="sign-in" id="step-sign-in">
    <h2>Sign in</h2>
    <label for="signin-email">Email</label>
    <input id="signin-email" name="signin-email" type="email" autocomplete="username">
    <label for="signin-password">Password</label>
    <input id="signin-password" name="signin-password" type="password" autocomplete="current-password">
    <div class="row"><button type="button" id="signin-submit">Sign in</button></div>
  </section>

  <section data-step="attach" id="step-attach">
    <h2>Attach database plugin</h2>
    <p>Activates the bundled PostgreSQL plugin so connection checks can run.</p>
    <div class="row"><button type="button" id="attach-submit">Attach database plugin</button></div>
  </section>

  <section data-step="connection" id="step-connection">
    <h2>PostgreSQL connection</h2>
    <label for="owner_url">Owner URL</label>
    <input id="owner_url" name="owner_url" type="password" autocomplete="off">
    <label for="runtime_url">Runtime URL</label>
    <input id="runtime_url" name="runtime_url" type="password" autocomplete="off">
    <label for="pooled">Connection mode</label>
    <select id="pooled" name="pooled">
      <option value="direct" selected>Direct</option>
      <option value="pooled">Pooled</option>
    </select>
    <label for="tls_mode">TLS mode</label>
    <select id="tls_mode" name="tls_mode">
      <option value="verify-full" selected>verify-full</option>
      <option value="verify-ca-pinned">verify-ca-pinned</option>
      <option value="encrypted-unverified">encrypted-unverified</option>
      <option value="plain-local">plain-local</option>
    </select>
    <label for="ca_pem">CA certificate (PEM)</label>
    <textarea id="ca_pem" name="ca_pem" spellcheck="false"></textarea>
    <div id="ack-wrap">
      <label id="ack-label" for="acknowledgement">Acknowledgement</label>
      <input id="acknowledgement" name="acknowledgement" type="text" autocomplete="off">
    </div>
    <div class="row">
      <button type="button" id="test-submit">Test</button>
      <button type="button" id="dry-submit" class="secondary">Dry run</button>
      <button type="button" id="migrate-submit">Migrate</button>
    </div>
    <table id="checks" aria-label="Connection checks"></table>
    <div id="findings"></div>
  </section>

  <section data-step="progress" id="step-progress">
    <h2>Migration progress</h2>
    <ul id="progress"></ul>
    <p id="final"></p>
  </section>

  <section data-step="done" id="step-done">
    <h2>Done</h2>
    <p>PostgreSQL is active. Commerce stage is ready on this process.</p>
  </section>
</main>
<script nonce="${esc(nonce)}">${js}</script>
</body>
</html>`;
  return { html, csp: buildCsp(nonce) };
}
