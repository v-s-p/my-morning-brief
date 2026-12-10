// Minimal MCP server over stdio (JSON-RPC 2.0, newline-delimited) exposing the read-only editorial tools.
// Any MCP-capable client (desktop assistants, agents, a voice client) can use it locally. No network listener.
import { createInterface } from 'node:readline';
import { editorialStore, TOOLS } from './editorial.mjs';

export function handler(store) {
  return (msg) => {
    const { id, method, params } = msg;
    const ok = (result) => ({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') return ok({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'my-morning-brief', version: '0.2.0' } });
    if (method === 'notifications/initialized') return null;
    if (method === 'ping') return ok({});
    if (method === 'tools/list') return ok({ tools: TOOLS });
    if (method === 'tools/call') {
      const fn = store[params?.name];
      if (!fn || !TOOLS.some((t) => t.name === params.name)) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown tool' } };
      const out = fn(params.arguments || {});
      return ok({ content: [{ type: 'text', text: JSON.stringify(out) }], isError: Boolean(out?.error) });
    }
    return id === undefined ? null : { jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } };
  };
}

export function serveStdio(dir) {
  const h = handler(editorialStore(dir));
  createInterface({ input: process.stdin }).on('line', (line) => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    const r = h(msg); if (r) process.stdout.write(JSON.stringify(r) + '\n');
  });
}
