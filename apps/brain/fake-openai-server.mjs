/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// A stand-in OpenAI-compatible model server on loopback, for tests: no test ever calls a real provider.
// Answers GET /v1/models and POST /v1/chat/completions (plain or `stream: true`) with a fixed reply, and
// records every request so a test can assert what reached it (path, auth header, model, messages).
import http from 'node:http';

// `respond(body, index)`, when given, scripts a turn: it returns { content } or { toolCalls: [{ name, arguments }] }
// for the index-th chat completion (a tool call ends with finish_reason tool_calls). Without it every reply is `reply`.
export async function startFakeOpenAiServer({ models = ['fake-model'], reply = 'AB-OK', respond = null } = {}) {
  const requests = [];
  let completions = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch {}
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, body });
      if (req.method === 'GET' && req.url.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: models.map((id) => ({ id, object: 'model' })) }));
        return;
      }
      if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
        const model = body?.model || models[0];
        const usage = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 };
        const turn = respond ? respond(body, completions++) : { content: reply };
        const calls = (turn?.toolCalls || []).map((c, i) => ({ id: `call_${completions}_${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) } }));
        const content = calls.length ? null : String(turn?.content ?? reply);
        const finish = calls.length ? 'tool_calls' : 'stop';
        if (body?.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          const chunk = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
          const delta = calls.length ? { role: 'assistant', tool_calls: calls.map((c, index) => ({ index, ...c })) } : { role: 'assistant', content };
          chunk({ id: 'c1', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: null }] });
          chunk({ id: 'c1', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage });
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'c1', object: 'chat.completion', model, choices: [{ index: 0, message: { role: 'assistant', content, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: finish }], usage }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
