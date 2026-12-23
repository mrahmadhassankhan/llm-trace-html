# llm-trace-html

**See every LLM call your app made, on one HTML page.**

Log your OpenAI, Anthropic, Gemini (and compatible: OpenRouter, Groq, Together, Mistral, DeepSeek, Ollama, LM Studio) calls with **one line**,
then turn the log into **one self-contained HTML file**: a timeline, tokens, latency, tool calls, errors and the full prompts and answers.
No account, no server, no SDK, no dependencies. Works with streaming.

```js
import { traceFetch } from 'llm-trace-html';

globalThis.fetch = traceFetch(globalThis.fetch, { file: 'trace.jsonl' });   // that's the whole setup

// ...run your app or agent as usual (any SDK that uses fetch, or plain fetch)...
```

```bash
npx llm-trace-html trace.jsonl -o trace.html     # then open trace.html in a browser
```

## What you see

- Cards: calls, input and output tokens, tool calls, errors, median and slowest-5% latency (and estimated cost if you pass prices)
- A timeline of all calls, so you can spot slow, sequential or failed calls at once
- Every call expandable: system prompt, messages, tools offered, the answer, each tool call with its arguments, the error, and for streams the time to first byte
- Search across all prompts and answers, filter by model, errors only, or calls with tool calls
- Cached-token counts when the provider reports them

## Safe by default

- **Request headers are never stored**, so `Authorization` and `x-api-key` never reach the log.
- `?key=...` style keys in the URL are replaced by `[redacted]`.
- Long texts are shortened (`maxText`, default 20,000 characters).
- The page is a single file with no network requests. Text from your logs is escaped, so a prompt containing `</script>` cannot break or run code in the page.
- Prompts are in the log. Treat `trace.jsonl` like any file that contains your users' text.

## API

```js
traceFetch(fetch?, { file, onRecord, maxText, filter })   // returns a fetch that records LLM calls; non-LLM URLs pass through untouched
parseJsonl(text)                                           // JSONL string -> records
renderHtml(records, { title, prices })                     // records -> HTML string
stats(records)                                             // { calls, input, output, errors, tools, p50, p95, totalMs }
```

- `file`: append each record to this JSONL file. `onRecord(record)`: get each record in code instead (or as well).
- `filter(url)`: return `false` to skip a URL.
- `prices`: `{ "model-name": [inputPerMillionTokens, outputPerMillionTokens] }` shows an estimated cost. You supply the prices, because they change.

The wrapper reads a **clone** of each response, so your code gets the normal response and streams as usual.

### Use with an SDK

Most SDKs accept a custom fetch:

```js
import OpenAI from 'openai';
const client = new OpenAI({ fetch: traceFetch(globalThis.fetch, { file: 'trace.jsonl' }) });
```

### CLI

```
llm-trace-html trace.jsonl [-o trace.html] [--title "My run"] [--prices prices.json]
```

## Record format

One JSON object per line: `t` (ISO time), `url`, `provider`, `ms`, `ttfb`, `status`, `stream`, `error`,
`request: { model, messages: [{role, text}], tools: [names], params }`,
`response: { text, toolCalls: [{name, args}], usage: {input, output, cached, total}, stop, model }`.
You can write the same shape from any other source and still use the viewer.

## License

MIT
