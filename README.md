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

- **Cards:** calls, input and output tokens, cached share, tool calls, errors, median and slowest-5% latency, tokens per second, and estimated cost if you pass prices
- **Context size chart:** input tokens per call, so you see an agent's context grow (and the call where it explodes)
- **Latency chart** and a **timeline** of all calls, with the time to first byte marked for streams
- **By model** table: calls, tokens, average latency, errors, cost
- **What is new in each call:** for agents, every call repeats the whole conversation. The viewer folds the messages shared with the previous call and marks only the new ones with a green NEW label
- **Waste finder:** duplicate calls (the same request sent again) are flagged and costed, and retries after an error are labelled
- Every call expandable: system prompt, messages, tools offered, the answer, each tool call with its arguments pretty-printed, the error
- Search with highlighting, filters (model, errors, tool calls, duplicates, slowest 5%, streaming only)
- Keyboard: `/` search, `j` / `k` next and previous call, `Enter` open or close
- Light and dark theme, expand or collapse all, copy a call as JSON, export all calls as CSV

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
