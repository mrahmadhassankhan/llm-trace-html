(() => {
const D = JSON.parse(document.getElementById('trace-data').textContent);
const R = D.records, S = D.stats, P = D.prices;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (n) => n == null ? '-' : n >= 10000 ? (n / 1000).toFixed(0) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n));
const ms = (n) => n >= 10000 ? (n / 1000).toFixed(1) + ' s' : n >= 1000 ? (n / 1000).toFixed(2) + ' s' : Math.round(n) + ' ms';
const model = (r) => r.response?.model || r.request?.model || r.provider;
const T = R.map(r => Date.parse(r.t));
const t0 = Math.min(...T), t1 = Math.max(...R.map((r, i) => T[i] + (r.ms || 0)), t0 + 1);
function cost(r) { const p = P && (P[r.response?.model] || P[r.request?.model]); const u = r.response?.usage; return p && u ? ((u.input || 0) * p[0] + (u.output || 0) * p[1]) / 1e6 : null; }
function key(r) { return (r.request?.model || '') + '|' + JSON.stringify(r.request?.messages || []); }

// ---- derived facts per call: duplicates, retries, what is new since the previous call ----
const seen = new Map();
const info = R.map((r, i) => {
  const k = key(r), n = (seen.get(k) || 0) + 1; seen.set(k, n);
  const prev = i > 0 ? R[i - 1] : null;
  const retry = !!(prev && prev.error && key(prev) === k);
  let firstNew = 0; // index of first message not shared with the previous call
  if (prev && prev.request?.model === r.request?.model && !retry) {
    const a = prev.request.messages || [], b = r.request.messages || [];
    while (firstNew < b.length && firstNew < a.length && a[firstNew].text === b[firstNew].text && a[firstNew].role === b[firstNew].role) firstNew++;
  }
  return { n, retry, firstNew: prev ? firstNew : 0, hasPrev: !!prev };
});
const dups = info.filter(x => x.n > 1 && !x.retry).length;
const dupCost = R.reduce((a, r, i) => a + (info[i].n > 1 && !info[i].retry ? (cost(r) || 0) : 0), 0);
const totalCost = R.reduce((a, r) => a + (cost(r) || 0), 0);
const cachedIn = R.reduce((a, r) => a + (r.response?.usage?.cached || 0), 0);
const tps = R.map(r => { const u = r.response?.usage; return u?.output && r.ms ? u.output / ((r.ms - (r.ttfb || 0) * (r.stream ? 1 : 0)) / 1000) : null; }).filter(Number.isFinite);
const avgTps = tps.length ? tps.reduce((a, b) => a + b, 0) / tps.length : null;

$('title').textContent = D.title;
$('sub').textContent = `${R.length} calls · ${new Date(t0).toLocaleString()} → ${new Date(t1).toLocaleTimeString()} · ${ms(t1 - t0)} wall time`;
const cards = [['Calls', S.calls], ['Input tokens', fmt(S.input)], ['Output tokens', fmt(S.output)]];
if (cachedIn) cards.push(['Cached input', Math.round(cachedIn / Math.max(1, S.input) * 100) + '%']);
cards.push(['Tool calls', S.tools], ['Errors', S.errors, S.errors ? 'warn' : ''], ['Median latency', ms(S.p50)], ['Slowest 5%', ms(S.p95)]);
if (avgTps) cards.push(['Speed', Math.round(avgTps) + ' tok/s']);
if (P) cards.push(['Est. cost', '$' + totalCost.toFixed(4)]);
if (dups) cards.push(['Duplicate calls', dups + (P ? ' · $' + dupCost.toFixed(4) : ''), 'warn']);
$('cards').innerHTML = cards.map(([a, b, c]) => `<div class="card ${c || ''}"><b>${esc(b)}</b><span>${esc(a)}</span></div>`).join('');

// ---- charts (inline SVG) ----
function bars(vals, colors, label, unit) {
  const W = 620, H = 120, pad = 22, mx = Math.max(1, ...vals), bw = Math.max(2, Math.min(28, (W - pad) / vals.length - 2));
  const x = i => pad + i * ((W - pad) / vals.length);
  let s = `<svg viewBox="0 0 ${W} ${H + 18}" role="img" aria-label="${label}">`;
  vals.forEach((v, i) => { const h = Math.max(1, v / mx * H); s += `<rect x="${x(i)}" y="${H - h}" width="${bw}" height="${h}" rx="2" fill="${colors[i]}"><title>#${i + 1}: ${unit(v)}</title></rect>`; });
  s += `<text class="axis" x="0" y="10">${unit(mx)}</text><text class="axis" x="${pad}" y="${H + 14}">call 1</text><text class="axis" x="${W - 40}" y="${H + 14}">call ${vals.length}</text></svg>`;
  return s;
}
$('ctx').innerHTML = '<h3>Context size: input tokens per call</h3>' + bars(R.map(r => r.response?.usage?.input || 0), R.map(r => r.error ? 'var(--r)' : 'var(--b)'), 'input tokens per call', v => fmt(v) + ' tokens');
$('lat').innerHTML = '<h3>Latency per call</h3>' + bars(R.map(r => r.ms || 0), R.map(r => r.error ? 'var(--r)' : 'var(--o)'), 'latency per call', ms);

// ---- by model ----
const byModel = {};
R.forEach(r => { const m = model(r), b = byModel[m] ||= { calls: 0, input: 0, output: 0, ms: 0, errors: 0, cost: 0 }; b.calls++; b.input += r.response?.usage?.input || 0; b.output += r.response?.usage?.output || 0; b.ms += r.ms || 0; if (r.error) b.errors++; b.cost += cost(r) || 0; });
$('models').innerHTML = '<h3>By model</h3><table><tr><th>Model</th><th class="n">Calls</th><th class="n">In</th><th class="n">Out</th><th class="n">Avg latency</th><th class="n">Errors</th>' + (P ? '<th class="n">Cost</th>' : '') + '</tr>' +
  Object.entries(byModel).sort((a, b) => b[1].calls - a[1].calls).map(([m, b]) => `<tr><td>${esc(m)}</td><td class="n">${b.calls}</td><td class="n">${fmt(b.input)}</td><td class="n">${fmt(b.output)}</td><td class="n">${ms(b.ms / b.calls)}</td><td class="n">${b.errors}</td>${P ? `<td class="n">$${b.cost.toFixed(4)}</td>` : ''}</tr>`).join('') + '</table>';
$('fm').innerHTML += Object.keys(byModel).map(m => `<option>${esc(m)}</option>`).join('');

// ---- list + timeline ----
let sel = -1, shown = [];
const hi = (text, q) => { const e = esc(text); if (!q) return e; const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), 'gi'); return e.replace(re, m => `<mark>${m}</mark>`); };
const pretty = (s) => { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } };
function callHtml(r, i, q) {
  const u = r.response?.usage, tc = r.response?.toolCalls || [], c = cost(r), f = info[i], msgs = r.request?.messages || [];
  const slow = r.ms > Math.max(S.p95, 1) && R.length >= 10;
  const pills = `<span class="pill">${esc(r.provider)}</span><span>${esc(model(r))}</span><span class="pill ${r.error ? 'bad' : 'ok'}">${esc(r.error ? r.error.slice(0, 70) : r.status)}</span><span class="pill">${ms(r.ms)}${r.stream ? ' · first byte ' + ms(r.ttfb) : ''}</span>` +
    (u ? `<span class="pill">${fmt(u.input)} in / ${fmt(u.output)} out${u.cached ? ' (' + fmt(u.cached) + ' cached)' : ''}</span>` : '') + (c != null ? `<span class="pill">$${c.toFixed(5)}</span>` : '') +
    (tc.length ? `<span class="pill tool">${tc.length} tool call${tc.length > 1 ? 's' : ''}: ${esc(tc.map(t => t.name).join(', '))}</span>` : '') +
    (f.retry ? '<span class="pill dup">retry</span>' : f.n > 1 ? `<span class="pill dup">duplicate #${f.n}</span>` : '') + (slow ? '<span class="pill dup">slow</span>' : '');
  const older = f.hasPrev ? f.firstNew : 0;
  let m = '';
  if (older > 0) m += `<div class="fold" data-fold="${i}">▸ ${older} earlier message${older > 1 ? 's' : ''} (same as the previous call)</div><div class="olds" id="olds${i}" hidden>${msgs.slice(0, older).map(x => `<div class="msg old"><div class="role">${esc(x.role)}</div><pre>${hi(x.text, q)}</pre></div>`).join('')}</div>`;
  m += msgs.slice(older).map(x => `<div class="msg ${f.hasPrev ? 'isnew' : ''}"><div class="role">${esc(x.role)}${f.hasPrev ? '<span class="newtag">NEW</span>' : ''}</div><pre>${hi(x.text, q)}</pre></div>`).join('');
  return `<details class="call" id="c${i}" data-i="${i}"><summary><b>#${i + 1}</b>${pills}</summary><div class="body">` +
    (r.request?.tools?.length ? `<div class="msg"><div class="role">tools offered</div><pre>${esc(r.request.tools.join(', '))}</pre></div>` : '') + m +
    (r.response?.text ? `<div class="msg"><div class="role" style="color:var(--g)">answer${r.response.stop ? ' · ' + esc(r.response.stop) : ''}</div><pre>${hi(r.response.text, q)}</pre></div>` : '') +
    tc.map(t => `<div class="msg"><div class="role" style="color:var(--b)">tool call: ${esc(t.name)}</div><pre>${hi(pretty(t.args), q)}</pre></div>`).join('') +
    (r.error ? `<div class="msg"><div class="role" style="color:var(--r)">error</div><pre>${esc(r.error)}</pre></div>` : '') +
    `<div class="msg"><div class="role">request</div><pre>${esc(r.url + '   ' + JSON.stringify(r.request?.params || {}))}</pre></div>` +
    `<div class="acts"><button data-copy="${i}">Copy this call as JSON</button></div></div></details>`;
}
function view() {
  const q = $('q').value.trim(), fm = $('fm').value, fs = $('fs').value, ql = q.toLowerCase();
  shown = R.map((r, i) => i).filter(i => {
    const r = R[i];
    if (fm && model(r) !== fm) return false;
    if (fs === 'err' && !r.error) return false;
    if (fs === 'tool' && !(r.response?.toolCalls?.length)) return false;
    if (fs === 'dup' && !(info[i].n > 1)) return false;
    if (fs === 'stream' && !r.stream) return false;
    if (fs === 'slow' && !(r.ms >= S.p95)) return false;
    if (ql && !JSON.stringify([r.request, r.response, r.error]).toLowerCase().includes(ql)) return false;
    return true;
  });
  $('count').textContent = shown.length === R.length ? '' : `${shown.length} of ${R.length} calls`;
  $('tl').innerHTML = shown.map(i => { const r = R[i], a = (T[i] - t0) / (t1 - t0) * 100, w = Math.max(.3, (r.ms || 0) / (t1 - t0) * 100), ft = r.stream && r.ms ? Math.min(100, r.ttfb / r.ms * 100) : 0;
    return `<div class="row" data-go="${i}"><div class="lab">#${i + 1} ${esc(model(r))}</div><div class="trk"><div class="seg ${r.error ? 'err' : ''}" style="left:${a}%;width:${w}%" title="${ms(r.ms)}"><div class="ft" style="width:${ft}%"></div></div></div></div>`; }).join('') || '<div class="sub">No calls match.</div>';
  $('list').innerHTML = shown.map(i => callHtml(R[i], i, q)).join('');
  if (ql) document.querySelectorAll('.call').forEach(d => { if (d.querySelector('mark')) d.open = true; });
}
function select(i) { sel = i; document.querySelectorAll('.call.sel').forEach(e => e.classList.remove('sel')); const e = $('c' + shown[i]); if (e) { e.classList.add('sel'); e.scrollIntoView({ block: 'nearest' }); } }

document.addEventListener('click', ev => {
  const g = ev.target.closest('[data-go]'); if (g) { const e = $('c' + g.dataset.go); if (e) { e.open = true; e.scrollIntoView({ block: 'start' }); } return; }
  const f = ev.target.closest('[data-fold]'); if (f) { const o = $('olds' + f.dataset.fold); o.hidden = !o.hidden; f.textContent = (o.hidden ? '▸ ' : '▾ ') + f.textContent.slice(2); return; }
  const c = ev.target.closest('[data-copy]'); if (c) { navigator.clipboard?.writeText(JSON.stringify(R[+c.dataset.copy], null, 2)); c.textContent = 'Copied'; setTimeout(() => c.textContent = 'Copy this call as JSON', 1200); }
});
['q', 'fm', 'fs'].forEach(id => $(id).addEventListener('input', view));
$('expand').onclick = () => document.querySelectorAll('.call').forEach(d => d.open = true);
$('collapse').onclick = () => document.querySelectorAll('.call').forEach(d => d.open = false);
$('csv').onclick = () => {
  const head = ['call', 'time', 'provider', 'model', 'status', 'ms', 'ttfb_ms', 'input_tokens', 'output_tokens', 'cached_tokens', 'tool_calls', 'error', 'cost'];
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const rows = R.map((r, i) => [i + 1, r.t, r.provider, model(r), r.status, r.ms, r.ttfb ?? '', r.response?.usage?.input ?? '', r.response?.usage?.output ?? '', r.response?.usage?.cached ?? '', (r.response?.toolCalls || []).map(t => t.name).join(' '), r.error || '', cost(r) ?? ''].map(q).join(','));
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([head.join(',') + '\n' + rows.join('\n')], { type: 'text/csv' })); a.download = 'llm-calls.csv'; a.click();
};
const root = document.documentElement; root.dataset.theme = localStorage.getItem('llm-trace-theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
$('theme').onclick = () => { root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light'; try { localStorage.setItem('llm-trace-theme', root.dataset.theme); } catch {} };
document.addEventListener('keydown', e => {
  if (e.target.matches('input,select')) { if (e.key === 'Escape') e.target.blur(); return; }
  if (e.key === '/') { e.preventDefault(); $('q').focus(); }
  else if (e.key === 'j') { select(Math.min(shown.length - 1, sel + 1)); }
  else if (e.key === 'k') { select(Math.max(0, sel - 1)); }
  else if ((e.key === 'Enter' || e.key === 'o') && sel >= 0) { const d = $('c' + shown[sel]); if (d) d.open = !d.open; }
});
view();
})();
