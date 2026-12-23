// llm-trace-html: log LLM calls to JSONL, render the log as one self-contained HTML page. Zero dependencies.
import { appendFileSync } from 'node:fs';

const HOSTS = [
  [/api\.openai\.com|openrouter\.ai|api\.groq\.com|api\.together|api\.mistral\.ai|api\.deepseek\.com|api\.x\.ai|api\.fireworks\.ai|api\.perplexity\.ai|localhost:11434|:1234\/v1/i, 'openai'],
  [/api\.anthropic\.com/i, 'anthropic'],
  [/generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com/i, 'gemini'],
];

export function detectProvider(url, body) {
  for (const [re, name] of HOSTS) if (re.test(url)) return name;
  if (/\/v1\/messages\b/.test(url)) return 'anthropic';
  if (/\/chat\/completions|\/v1\/responses/.test(url)) return 'openai';
  if (/:generateContent|:streamGenerateContent/.test(url)) return 'gemini';
  if (body && typeof body === 'object') { if (body.contents) return 'gemini'; if (body.messages || body.input) return 'openai'; }
  return null;
}

export function redactUrl(url) {
  return String(url).replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&#]+/gi, '$1[redacted]');
}

function textOf(c) {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(textOf).filter(Boolean).join('\n');
  if (typeof c === 'object') {
    if (typeof c.text === 'string') return c.text;
    if (c.type === 'tool_use') return `[tool_use ${c.name}(${JSON.stringify(c.input)})]`;
    if (c.type === 'tool_result') return `[tool_result] ${textOf(c.content)}`;
    if (c.type === 'image' || c.type === 'image_url' || c.inline_data || c.inlineData) return '[image]';
    if (c.parts) return textOf(c.parts);
    if (c.content !== undefined) return textOf(c.content);
    return JSON.stringify(c);
  }
  return String(c);
}

/** Pull the useful parts out of a request body (any of the three common shapes). */
export function summarizeRequest(body, provider) {
  if (!body || typeof body !== 'object') return { messages: [] };
  const out = { model: body.model, messages: [], tools: [], params: {} };
  if (body.system) out.messages.push({ role: 'system', text: textOf(body.system) });
  if (body.systemInstruction || body.system_instruction) out.messages.push({ role: 'system', text: textOf((body.systemInstruction || body.system_instruction).parts || body.systemInstruction) });
  if (body.instructions) out.messages.push({ role: 'system', text: textOf(body.instructions) });
  const msgs = body.messages || body.contents || (typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : body.input) || [];
  for (const m of msgs) {
    let text = textOf(m.content ?? m.parts ?? m.text);
    if (m.tool_calls) text += (text ? '\n' : '') + m.tool_calls.map(t => `[tool_call ${t.function?.name}(${t.function?.arguments})]`).join('\n');
    out.messages.push({ role: m.role || 'user', text });
  }
  const tools = body.tools || [];
  for (const t of tools) {
    if (t.function) out.tools.push(t.function.name);
    else if (t.name) out.tools.push(t.name);
    else if (t.functionDeclarations) for (const f of t.functionDeclarations) out.tools.push(f.name);
  }
  for (const k of ['temperature', 'max_tokens', 'max_output_tokens', 'top_p', 'stream', 'tool_choice']) if (body[k] !== undefined) out.params[k] = body[k];
  if (body.generationConfig) Object.assign(out.params, body.generationConfig);
  if (!out.model) out.model = undefined;
  return out;
}

/** Pull text, tool calls, usage and stop reason out of a non-streaming response body. */
export function summarizeResponse(json, provider) {
  const r = { text: '', toolCalls: [], usage: null, stop: null, model: json?.model };
  if (!json || typeof json !== 'object') return r;
  if (json.error) { r.error = typeof json.error === 'string' ? json.error : (json.error.message || JSON.stringify(json.error)); }
  if (json.choices) {
    const ch = json.choices[0] || {};
    r.text = textOf(ch.message?.content ?? ch.text);
    for (const t of ch.message?.tool_calls || []) r.toolCalls.push({ name: t.function?.name, args: t.function?.arguments });
    r.stop = ch.finish_reason || null;
  } else if (json.content && json.type === 'message') {
    for (const b of json.content) { if (b.type === 'text') r.text += b.text; if (b.type === 'tool_use') r.toolCalls.push({ name: b.name, args: JSON.stringify(b.input) }); }
    r.stop = json.stop_reason || null;
  } else if (json.candidates) {
    const c = json.candidates[0] || {};
    for (const p of c.content?.parts || []) { if (p.text) r.text += p.text; if (p.functionCall) r.toolCalls.push({ name: p.functionCall.name, args: JSON.stringify(p.functionCall.args) }); }
    r.stop = c.finishReason || null;
  } else if (json.output) { // OpenAI responses API
    for (const o of json.output) {
      if (o.type === 'message') r.text += textOf(o.content);
      if (o.type === 'function_call') r.toolCalls.push({ name: o.name, args: o.arguments });
    }
    r.stop = json.status || null;
  }
  r.usage = normalizeUsage(json.usage || json.usageMetadata);
  return r;
}

export function normalizeUsage(u) {
  if (!u) return null;
  const input = u.prompt_tokens ?? u.input_tokens ?? u.promptTokenCount ?? null;
  const output = u.completion_tokens ?? u.output_tokens ?? u.candidatesTokenCount ?? null;
  const cached = u.prompt_tokens_details?.cached_tokens ?? u.cache_read_input_tokens ?? u.cachedContentTokenCount ?? null;
  const total = u.total_tokens ?? u.totalTokenCount ?? ((input ?? 0) + (output ?? 0) || null);
  return { input, output, cached, total };
}

/** Fold the events of a server-sent stream into one response summary. */
export function summarizeStream(raw, provider) {
  const r = { text: '', toolCalls: [], usage: null, stop: null, model: undefined };
  const calls = new Map();
  let usage = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    let j; try { j = JSON.parse(data); } catch { continue; }
    if (j.error) r.error = j.error.message || JSON.stringify(j.error);
    if (j.model) r.model = j.model;
    if (j.choices) { // OpenAI chat chunks
      const ch = j.choices[0];
      if (ch?.delta?.content) r.text += ch.delta.content;
      for (const t of ch?.delta?.tool_calls || []) {
        const c = calls.get(t.index ?? 0) || { name: '', args: '' };
        if (t.function?.name) c.name += t.function.name;
        if (t.function?.arguments) c.args += t.function.arguments;
        calls.set(t.index ?? 0, c);
      }
      if (ch?.finish_reason) r.stop = ch.finish_reason;
    }
    if (j.type === 'content_block_delta') { // Anthropic
      if (j.delta?.type === 'text_delta') r.text += j.delta.text;
      if (j.delta?.type === 'input_json_delta') { const c = calls.get(j.index) || { name: '', args: '' }; c.args += j.delta.partial_json; calls.set(j.index, c); }
    }
    if (j.type === 'content_block_start' && j.content_block?.type === 'tool_use') calls.set(j.index, { name: j.content_block.name, args: '' });
    if (j.type === 'message_start') { r.model = j.message?.model; usage = { ...(usage || {}), ...(j.message?.usage || {}) }; }
    if (j.type === 'message_delta') { if (j.delta?.stop_reason) r.stop = j.delta.stop_reason; usage = { ...(usage || {}), ...(j.usage || {}) }; }
    if (j.candidates) { // Gemini chunks
      const c = j.candidates[0] || {};
      for (const p of c.content?.parts || []) { if (p.text) r.text += p.text; if (p.functionCall) calls.set(calls.size, { name: p.functionCall.name, args: JSON.stringify(p.functionCall.args) }); }
      if (c.finishReason) r.stop = c.finishReason;
    }
    if (j.usage && !j.type) usage = j.usage;
    if (j.usageMetadata) usage = j.usageMetadata;
    if (j.type === 'response.output_text.delta') r.text += j.delta; // OpenAI responses stream
    if (j.type === 'response.completed' && j.response?.usage) usage = j.response.usage;
  }
  r.toolCalls = [...calls.values()].filter(c => c.name || c.args);
  r.usage = normalizeUsage(usage);
  return r;
}

/**
 * Wrap a fetch function so every LLM call is appended to a JSONL file (or handed to onRecord).
 * Headers are never stored. Query-string keys are redacted. The response is read from a clone, so your code is unaffected.
 */
export function traceFetch(fetchFn = globalThis.fetch, opts = {}) {
  const { file, onRecord, maxText = 20000, filter } = opts;
  const emit = (rec) => { if (file) appendFileSync(file, JSON.stringify(rec) + '\n'); if (onRecord) onRecord(rec); };
  return async function tracedFetch(input, init = {}) {
    const url = typeof input === 'string' ? input : input.url || String(input);
    let body = init.body;
    if (body === undefined && typeof input === 'object' && input.clone) { try { body = await input.clone().text(); } catch {} }
    let parsed = null;
    if (typeof body === 'string') { try { parsed = JSON.parse(body); } catch {} }
    const provider = detectProvider(url, parsed);
    if (!provider || (filter && !filter(url))) return fetchFn(input, init);
    const t0 = Date.now(), p0 = performance.now();
    const base = { t: new Date(t0).toISOString(), url: redactUrl(url), provider, request: summarizeRequest(parsed, provider) };
    if (/:streamGenerateContent/.test(url)) base.request.params.stream = true;
    let res;
    try { res = await fetchFn(input, init); }
    catch (e) { emit({ ...base, ms: Math.round(performance.now() - p0), error: String(e?.message || e), status: 0 }); throw e; }
    const ttfb = Math.round(performance.now() - p0);
    const isStream = /text\/event-stream/.test(res.headers?.get?.('content-type') || '');
    const clone = res.clone();
    (async () => {
      try {
        const raw = await clone.text();
        const ms = Math.round(performance.now() - p0);
        let r;
        if (isStream) r = summarizeStream(raw, provider);
        else { let j = null; try { j = JSON.parse(raw); } catch {} r = j ? summarizeResponse(j, provider) : { text: raw.slice(0, 500), toolCalls: [], usage: null }; }
        if (r.text.length > maxText) r.text = r.text.slice(0, maxText) + `… [+${r.text.length - maxText} chars]`;
        for (const m of base.request.messages) if (m.text.length > maxText) m.text = m.text.slice(0, maxText) + `… [+${m.text.length - maxText} chars]`;
        const rec = { ...base, ms, ttfb, status: res.status, stream: isStream, response: r };
        if (res.status >= 400 && !r.error) rec.error = `HTTP ${res.status}`;
        if (r.error) rec.error = r.error;
        emit(rec);
      } catch (e) { emit({ ...base, ms: Math.round(performance.now() - p0), status: res.status, error: 'could not read response: ' + e.message }); }
    })();
    return res;
  };
}

/** Read a JSONL string into records (bad lines are skipped). */
export function parseJsonl(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch {} }
  return out;
}

export function stats(records) {
  const ms = records.map(r => r.ms).filter(Number.isFinite).sort((a, b) => a - b);
  const q = (p) => ms.length ? ms[Math.min(ms.length - 1, Math.floor(p * ms.length))] : 0;
  let input = 0, output = 0, errors = 0, tools = 0;
  for (const r of records) { input += r.response?.usage?.input || 0; output += r.response?.usage?.output || 0; if (r.error) errors++; tools += r.response?.toolCalls?.length || 0; }
  return { calls: records.length, input, output, errors, tools, p50: q(0.5), p95: q(0.95), totalMs: ms.reduce((a, b) => a + b, 0) };
}

/** Safe for embedding inside a <script> tag. */
function safeJson(v) { return JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'); }

export function renderHtml(records, opts = {}) {
  const title = (opts.title || 'LLM trace').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const prices = opts.prices || null; // { "model-name": [inputPerMillion, outputPerMillion] }
  const data = { records, stats: stats(records), prices };
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
:root{--bg:#0f0f0e;--p:#171715;--l:#2a2926;--t:#f3f1ea;--m:#8f8b82;--o:#f08a5d;--g:#6fcf97;--r:#ff7b7b;--b:#7cc4f0}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--t);font:14px/1.45 system-ui,sans-serif;padding:22px 28px 60px}
h1{font:600 22px system-ui;margin:0 0 4px}.sub{color:var(--m);margin-bottom:18px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:18px}.card{background:var(--p);border:1px solid var(--l);border-radius:12px;padding:12px 14px}.card b{display:block;font-size:22px}.card span{color:var(--m);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.bar{display:flex;gap:10px;margin-bottom:12px;flex-wrap:wrap}input,select{background:var(--p);color:var(--t);border:1px solid var(--l);border-radius:8px;padding:7px 10px;font:inherit}input{flex:1;min-width:220px}
.tl{background:var(--p);border:1px solid var(--l);border-radius:12px;padding:12px 14px;margin-bottom:14px;overflow-x:auto}.tl .row{display:flex;align-items:center;height:20px;font-size:11px;color:var(--m)}.tl .lab{width:150px;flex:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tl .trk{position:relative;flex:1;height:10px;min-width:500px}.tl .seg{position:absolute;height:10px;border-radius:3px;background:var(--o);min-width:2px;cursor:pointer}.tl .seg.err{background:var(--r)}
.call{background:var(--p);border:1px solid var(--l);border-radius:12px;margin-bottom:8px}.call>summary{list-style:none;cursor:pointer;padding:10px 14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}.call>summary::-webkit-details-marker{display:none}
.pill{font-size:11px;padding:2px 8px;border-radius:20px;border:1px solid var(--l);color:var(--m)}.ok{color:var(--g)}.err{color:var(--r);border-color:#5a2b2b}.mono{font-family:ui-monospace,monospace}
.body{padding:4px 14px 14px;border-top:1px solid var(--l)}.msg{margin-top:10px}.role{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--o);font-weight:600}pre{white-space:pre-wrap;word-break:break-word;margin:4px 0 0;font:12.5px/1.5 ui-monospace,monospace;color:#d8d5cc;max-height:360px;overflow:auto}
.tool{color:var(--b)}
</style>
<h1>${title}</h1><div class="sub" id="sub"></div><div class="cards" id="cards"></div>
<div class="bar"><input id="q" placeholder="Search prompts, answers, tools, errors…"><select id="fm"><option value="">All models</option></select><select id="fs"><option value="">All calls</option><option value="err">Errors only</option><option value="tool">With tool calls</option></select></div>
<div class="tl" id="tl"></div><div id="list"></div>
<script>
const D=${safeJson(data)};
const R=D.records,esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const t0=Math.min(...R.map(r=>Date.parse(r.t))),t1=Math.max(...R.map(r=>Date.parse(r.t)+(r.ms||0)),t0+1);
const fmt=n=>n==null?'-':n>=1000?(n/1000).toFixed(1)+'k':String(n);
function cost(r){const p=D.prices&&D.prices[r.response?.model||r.request?.model];const u=r.response?.usage;return p&&u?((u.input||0)*p[0]+(u.output||0)*p[1])/1e6:null}
const total=R.reduce((a,r)=>a+(cost(r)||0),0);
document.getElementById('sub').textContent=R.length+' calls · '+new Date(t0).toLocaleString()+' to '+new Date(t1).toLocaleTimeString();
const S=D.stats;document.getElementById('cards').innerHTML=[['Calls',S.calls],['Input tokens',fmt(S.input)],['Output tokens',fmt(S.output)],['Tool calls',S.tools],['Errors',S.errors],['Median latency',S.p50+' ms'],['Slowest 5%',S.p95+' ms']].concat(D.prices?[['Est. cost','$'+total.toFixed(4)]]:[]).map(([a,b])=>'<div class="card"><b>'+esc(b)+'</b><span>'+esc(a)+'</span></div>').join('');
const models=[...new Set(R.map(r=>r.response?.model||r.request?.model).filter(Boolean))];document.getElementById('fm').innerHTML+=models.map(m=>'<option>'+esc(m)+'</option>').join('');
function view(){const q=document.getElementById('q').value.toLowerCase(),fm=document.getElementById('fm').value,fs=document.getElementById('fs').value;
 const rows=R.map((r,i)=>[r,i]).filter(([r])=>{const m=r.response?.model||r.request?.model;if(fm&&m!==fm)return false;if(fs==='err'&&!r.error)return false;if(fs==='tool'&&!(r.response?.toolCalls?.length))return false;
  if(q){const h=JSON.stringify([r.request,r.response,r.error]).toLowerCase();if(!h.includes(q))return false}return true});
 document.getElementById('tl').innerHTML=rows.map(([r,i])=>{const a=(Date.parse(r.t)-t0)/(t1-t0)*100,w=Math.max(.3,(r.ms||0)/(t1-t0)*100);return '<div class="row"><div class="lab">#'+(i+1)+' '+esc(r.response?.model||r.request?.model||r.provider)+'</div><div class="trk"><div class="seg'+(r.error?' err':'')+'" style="left:'+a+'%;width:'+w+'%" title="'+r.ms+' ms" onclick="document.getElementById(\\'c'+i+'\\').open=true;document.getElementById(\\'c'+i+'\\').scrollIntoView()"></div></div></div>'}).join('')||'<div class="sub">No calls match.</div>';
 document.getElementById('list').innerHTML=rows.map(([r,i])=>{const u=r.response?.usage,tc=r.response?.toolCalls||[];const c=cost(r);
  return '<details class="call" id="c'+i+'"><summary><b>#'+(i+1)+'</b><span class="pill">'+esc(r.provider)+'</span><span>'+esc(r.response?.model||r.request?.model||'')+'</span><span class="pill '+(r.error?'err':'ok')+'">'+esc(r.error?r.error.slice(0,60):r.status)+'</span><span class="pill">'+r.ms+' ms'+(r.stream?' · stream, first byte '+r.ttfb+' ms':'')+'</span>'+(u?'<span class="pill">'+fmt(u.input)+' in / '+fmt(u.output)+' out'+(u.cached?' ('+fmt(u.cached)+' cached)':'')+'</span>':'')+(c!=null?'<span class="pill">$'+c.toFixed(5)+'</span>':'')+(tc.length?'<span class="pill tool">'+tc.length+' tool call'+(tc.length>1?'s':'')+'</span>':'')+'</summary><div class="body">'
  +(r.request?.tools?.length?'<div class="msg"><div class="role">tools offered</div><pre>'+esc(r.request.tools.join(', '))+'</pre></div>':'')
  +(r.request?.messages||[]).map(m=>'<div class="msg"><div class="role">'+esc(m.role)+'</div><pre>'+esc(m.text)+'</pre></div>').join('')
  +(r.response?.text?'<div class="msg"><div class="role" style="color:var(--g)">answer'+(r.response.stop?' · '+esc(r.response.stop):'')+'</div><pre>'+esc(r.response.text)+'</pre></div>':'')
  +tc.map(t=>'<div class="msg"><div class="role tool">tool call: '+esc(t.name)+'</div><pre>'+esc(t.args)+'</pre></div>').join('')
  +(r.error?'<div class="msg"><div class="role" style="color:var(--r)">error</div><pre>'+esc(r.error)+'</pre></div>':'')
  +'<div class="msg"><div class="role">request</div><pre>'+esc(r.url+'  '+JSON.stringify(r.request?.params||{}))+'</pre></div></div></details>'}).join('')}
['q','fm','fs'].forEach(id=>document.getElementById(id).addEventListener('input',view));view();
</script></html>`;
}
