import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { traceFetch, parseJsonl, renderHtml, stats, detectProvider, redactUrl, summarizeStream, summarizeResponse, summarizeRequest, normalizeUsage } from '../index.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function server(handler) {
  return new Promise(res => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => res({ s, base: `http://127.0.0.1:${s.address().port}` })); });
}
const sse = (events) => events.map(e => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');

test('detectProvider by host, path and body', () => {
  assert.equal(detectProvider('https://api.openai.com/v1/chat/completions'), 'openai');
  assert.equal(detectProvider('https://api.anthropic.com/v1/messages'), 'anthropic');
  assert.equal(detectProvider('https://generativelanguage.googleapis.com/v1beta/models/g:generateContent?key=abc'), 'gemini');
  assert.equal(detectProvider('http://x/v1/chat/completions'), 'openai');
  assert.equal(detectProvider('https://example.com/api', { contents: [] }), 'gemini');
  assert.equal(detectProvider('https://example.com/other'), null);
});

test('redactUrl hides keys in the query string', () => {
  assert.equal(redactUrl('https://g.com/x?key=SECRET&alt=sse'), 'https://g.com/x?key=[redacted]&alt=sse');
  assert.equal(redactUrl('https://g.com/x?a=1&api_key=SECRET'), 'https://g.com/x?a=1&api_key=[redacted]');
});

test('summarizeRequest handles the three shapes', () => {
  const o = summarizeRequest({ model: 'gpt-x', messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: [{ type: 'function', function: { name: 'get_weather' } }], temperature: 0.2 });
  assert.deepEqual(o.messages.map(m => m.text), ['be brief', 'hi']);
  assert.deepEqual(o.tools, ['get_weather']);
  assert.equal(o.params.temperature, 0.2);
  const a = summarizeRequest({ model: 'c', system: 'sys', messages: [{ role: 'user', content: 'q' }], max_tokens: 5 });
  assert.equal(a.messages[0].role, 'system');
  const g = summarizeRequest({ contents: [{ role: 'user', parts: [{ text: 'hello' }] }], systemInstruction: { parts: [{ text: 'rules' }] }, generationConfig: { temperature: 0.5 } });
  assert.deepEqual(g.messages.map(m => m.text), ['rules', 'hello']);
  assert.equal(g.params.temperature, 0.5);
});

test('summarizeResponse for openai, anthropic and gemini', () => {
  const o = summarizeResponse({ model: 'm', choices: [{ message: { content: 'yo', tool_calls: [{ function: { name: 'f', arguments: '{"a":1}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } } });
  assert.equal(o.text, 'yo'); assert.equal(o.toolCalls[0].name, 'f'); assert.deepEqual(o.usage, { input: 10, output: 3, cached: 4, total: 13 });
  const a = summarizeResponse({ type: 'message', model: 'c', content: [{ type: 'text', text: 'hey' }, { type: 'tool_use', name: 't', input: { x: 1 } }], stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 2 } });
  assert.equal(a.text, 'hey'); assert.equal(a.toolCalls[0].args, '{"x":1}'); assert.equal(a.usage.input, 5);
  const g = summarizeResponse({ candidates: [{ content: { parts: [{ text: 'hi' }, { functionCall: { name: 'g', args: { q: 1 } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, totalTokenCount: 9 } });
  assert.equal(g.text, 'hi'); assert.equal(g.toolCalls[0].name, 'g'); assert.equal(g.usage.total, 9);
  assert.equal(summarizeResponse({ error: { message: 'bad key' } }).error, 'bad key');
});

test('summarizeStream folds OpenAI chunks, tool calls and usage', () => {
  const raw = sse([
    { model: 'gpt-s', choices: [{ delta: { content: 'Hel' } }] },
    { choices: [{ delta: { content: 'lo' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'lookup', arguments: '{"q"' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"x"}' } }] }, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 12, completion_tokens: 4 } }, '[DONE]']);
  const r = summarizeStream(raw);
  assert.equal(r.text, 'Hello'); assert.equal(r.toolCalls[0].name, 'lookup'); assert.equal(r.toolCalls[0].args, '{"q":"x"}');
  assert.equal(r.stop, 'tool_calls'); assert.equal(r.usage.input, 12); assert.equal(r.model, 'gpt-s');
});

test('summarizeStream folds Anthropic and Gemini streams', () => {
  const a = summarizeStream(sse([
    { type: 'message_start', message: { model: 'claude-s', usage: { input_tokens: 20, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi ' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'there' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', name: 'search' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"a":' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '1}' } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } }]));
  assert.equal(a.text, 'Hi there'); assert.equal(a.toolCalls[0].args, '{"a":1}'); assert.equal(a.usage.input, 20); assert.equal(a.usage.output, 9); assert.equal(a.stop, 'tool_use');
  const g = summarizeStream(sse([{ candidates: [{ content: { parts: [{ text: 'A' }] } }] }, { candidates: [{ content: { parts: [{ text: 'B' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 } }]));
  assert.equal(g.text, 'AB'); assert.equal(g.usage.output, 2);
});

test('traceFetch logs a normal call, never headers, redacts the key', async () => {
  const { s, base } = await server((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ model: 'm1', choices: [{ message: { content: 'pong' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } })); });
  const recs = [];
  const f = traceFetch(fetch, { onRecord: r => recs.push(r) });
  const res = await f(`${base}/v1/chat/completions?key=TOPSECRET`, { method: 'POST', headers: { authorization: 'Bearer sk-SECRET' }, body: JSON.stringify({ model: 'm1', messages: [{ role: 'user', content: 'ping' }] }) });
  assert.equal((await res.json()).choices[0].message.content, 'pong'); // caller still can read the body
  await sleep(50); s.close();
  assert.equal(recs.length, 1);
  const r = recs[0];
  assert.equal(r.response.text, 'pong'); assert.equal(r.response.usage.input, 3); assert.equal(r.status, 200);
  const dump = JSON.stringify(r);
  assert.ok(!dump.includes('TOPSECRET') && !dump.includes('sk-SECRET'));
  assert.ok(r.url.includes('key=[redacted]'));
});

test('traceFetch logs a streaming call and the caller can still stream it', async () => {
  const { s, base } = await server((req, res) => { res.setHeader('content-type', 'text/event-stream'); res.write(sse([{ choices: [{ delta: { content: 'a' } }] }])); setTimeout(() => { res.end(sse([{ choices: [{ delta: { content: 'b' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 2, completion_tokens: 2 } }, '[DONE]'])); }, 30); });
  const recs = [];
  const f = traceFetch(fetch, { onRecord: r => recs.push(r) });
  const res = await f(`${base}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'x', stream: true, messages: [{ role: 'user', content: 'q' }] }) });
  const seen = await res.text();
  assert.ok(seen.includes('"b"'));
  await sleep(80); s.close();
  assert.equal(recs[0].stream, true); assert.equal(recs[0].response.text, 'ab'); assert.equal(recs[0].response.usage.output, 2);
  assert.ok(recs[0].ttfb <= recs[0].ms);
});

test('traceFetch records HTTP errors and network failures, and ignores other URLs', async () => {
  const { s, base } = await server((req, res) => { if (req.url.startsWith('/other')) { res.end('plain'); return; } res.statusCode = 429; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ error: { message: 'rate limited' } })); });
  const recs = [];
  const f = traceFetch(fetch, { onRecord: r => recs.push(r) });
  const r1 = await f(`${base}/v1/chat/completions`, { method: 'POST', body: '{"messages":[]}' });
  assert.equal(r1.status, 429);
  await sleep(50);
  assert.equal(recs[0].error, 'rate limited');
  assert.equal(await (await f(`${base}/other`)).text(), 'plain'); // not an LLM URL, not logged
  await sleep(30); assert.equal(recs.length, 1);
  s.close();
  await assert.rejects(() => f('http://127.0.0.1:1/v1/chat/completions', { method: 'POST', body: '{"messages":[]}' }));
  assert.equal(recs.length, 2); assert.equal(recs[1].status, 0);
});

test('traceFetch writes JSONL that parseJsonl reads back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lth-')); const file = join(dir, 't.jsonl');
  const { s, base } = await server((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })); });
  const f = traceFetch(fetch, { file });
  for (let i = 0; i < 3; i++) await (await f(`${base}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'q' + i }] }) })).text();
  await sleep(80); s.close();
  const recs = parseJsonl(readFileSync(file, 'utf8') + '\nnot json\n');
  assert.equal(recs.length, 3); assert.equal(recs[2].request.messages[0].text, 'q2');
});

test('long texts are shortened', async () => {
  const { s, base } = await server((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: 'x'.repeat(500) } }] })); });
  const recs = []; const f = traceFetch(fetch, { maxText: 100, onRecord: r => recs.push(r) });
  await (await f(`${base}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'y'.repeat(300) }] }) })).text();
  await sleep(50); s.close();
  assert.ok(recs[0].response.text.length < 150 && recs[0].response.text.includes('+400 chars'));
  assert.ok(recs[0].request.messages[0].text.includes('+200 chars'));
});

test('stats computes percentiles and totals', () => {
  const s = stats([{ ms: 100, response: { usage: { input: 10, output: 5 }, toolCalls: [1] } }, { ms: 300, error: 'x' }, { ms: 200 }]);
  assert.equal(s.calls, 3); assert.equal(s.input, 10); assert.equal(s.errors, 1); assert.equal(s.tools, 1); assert.equal(s.p50, 200); assert.equal(s.totalMs, 600);
});

test('renderHtml is self-contained and cannot be broken by hostile text', () => {
  const evil = '</script><script>window.pwned=1</script><img src=x onerror=alert(1)>';
  const html = renderHtml([{ t: new Date().toISOString(), url: 'u', provider: 'openai', ms: 5, status: 200, request: { messages: [{ role: 'user', text: evil }], tools: [], params: {} }, response: { text: evil, toolCalls: [], usage: null } }], { title: '<b>x</b>' });
  assert.ok(!html.includes('</script><script>window.pwned'));
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;'));
  assert.ok(!/<script[^>]+src=|<link[^>]+href=|https?:\/\/cdn/i.test(html));
  assert.equal((html.match(/<script/g) || []).length, 2); // the data block and the viewer, nothing else
  assert.ok(html.includes('\\u003c/script\\u003e'));
});

test('CLI writes an html file from a jsonl file, and fails clearly on bad input', async () => {
  const { writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'lth-')); const file = join(dir, 'run.jsonl'); const out = join(dir, 'out.html');
  const rec = { t: new Date().toISOString(), url: 'u', provider: 'anthropic', ms: 12, status: 200, request: { messages: [{ role: 'user', text: 'marker-question' }], tools: [], params: {} }, response: { text: 'marker-answer', toolCalls: [], usage: { input: 1, output: 1 } } };
  writeFileSync(file, JSON.stringify(rec) + '\n');
  const cli = new URL('../bin/cli.js', import.meta.url).pathname;
  const ok = spawnSync(process.execPath, [cli, file, '-o', out, '--title', 'My run']);
  assert.equal(ok.status, 0, ok.stderr.toString());
  assert.ok(existsSync(out));
  const html = readFileSync(out, 'utf8');
  assert.ok(html.includes('marker-answer') && html.includes('<title>My run</title>'));
  const bad = spawnSync(process.execPath, [cli, join(dir, 'missing.jsonl')]);
  assert.equal(bad.status, 1); assert.ok(bad.stderr.toString().includes('Cannot read'));
  const empty = join(dir, 'empty.jsonl'); writeFileSync(empty, 'nonsense\n');
  assert.equal(spawnSync(process.execPath, [cli, empty]).status, 1);
});
