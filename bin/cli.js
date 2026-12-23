#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { parseJsonl, renderHtml } from '../index.js';

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
if (!args.length || args.includes('-h') || args.includes('--help')) {
  console.log(`llm-trace-html: turn a JSONL log of LLM calls into one HTML page

Usage:  llm-trace-html trace.jsonl [-o trace.html] [--title "My run"] [--prices prices.json]

  -o, --out      output file (default: trace.html next to the input)
  --title        page title
  --prices       JSON file {"model-name": [inputPerMillionTokens, outputPerMillionTokens]} to show estimated cost`);
  process.exit(args.length ? 0 : 1);
}
const input = args.find(a => !a.startsWith('-') && a !== flag('-o') && a !== flag('--out') && a !== flag('--title') && a !== flag('--prices'));
let text;
try { text = readFileSync(input, 'utf8'); } catch (e) { console.error(`Cannot read ${input}: ${e.message}`); process.exit(1); }
const records = parseJsonl(text);
if (!records.length) { console.error('No records found. Is this a JSONL file written by traceFetch()?'); process.exit(1); }
let prices = null;
if (flag('--prices')) { try { prices = JSON.parse(readFileSync(flag('--prices'), 'utf8')); } catch (e) { console.error('Cannot read prices file: ' + e.message); process.exit(1); } }
const out = flag('-o') || flag('--out') || input.replace(/\.jsonl?$/i, '') + '.html';
writeFileSync(out, renderHtml(records, { title: flag('--title') || 'LLM trace', prices }));
console.log(`Wrote ${out} (${records.length} calls). Open it in a browser.`);
