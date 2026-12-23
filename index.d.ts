export interface Usage { input: number | null; output: number | null; cached: number | null; total: number | null }
export interface ToolCall { name?: string; args?: string }
export interface TraceRecord {
  t: string; url: string; provider: 'openai' | 'anthropic' | 'gemini'; ms: number; ttfb?: number; status: number; stream?: boolean; error?: string;
  request: { model?: string; messages: { role: string; text: string }[]; tools: string[]; params: Record<string, unknown> };
  response?: { text: string; toolCalls: ToolCall[]; usage: Usage | null; stop: string | null; model?: string; error?: string };
}
export interface TraceFetchOptions { file?: string; onRecord?: (r: TraceRecord) => void; maxText?: number; filter?: (url: string) => boolean }
export function traceFetch(fetchFn?: typeof fetch, opts?: TraceFetchOptions): typeof fetch;
export function parseJsonl(text: string): TraceRecord[];
export function renderHtml(records: TraceRecord[], opts?: { title?: string; prices?: Record<string, [number, number]> | null }): string;
export function stats(records: TraceRecord[]): { calls: number; input: number; output: number; errors: number; tools: number; p50: number; p95: number; totalMs: number };
export function detectProvider(url: string, body?: unknown): 'openai' | 'anthropic' | 'gemini' | null;
export function redactUrl(url: string): string;
export function summarizeRequest(body: unknown, provider?: string | null): TraceRecord['request'];
export function summarizeResponse(json: unknown, provider?: string | null): NonNullable<TraceRecord['response']>;
export function summarizeStream(raw: string, provider?: string | null): NonNullable<TraceRecord['response']>;
export function normalizeUsage(u: unknown): Usage | null;
