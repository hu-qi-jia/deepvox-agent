// MCP 的 JSON-RPC 层：初始化、工具列表、工具调用、错误处理、按行切分。

const test = require('node:test');
const assert = require('node:assert/strict');

const { createRpc, createLineReader } = require('../tools/lib/mcp-rpc.mjs');

const TOOLS = [{ name: 'huru_status', description: 'x', inputSchema: { type: 'object', properties: {} } }];

function makeRpc(callTool) {
  return createRpc({
    serverInfo: { name: 'huru-agent', version: '1.0.0' },
    tools: TOOLS,
    callTool: callTool || (async () => ({ ok: true })),
  });
}

test('initialize：回显协议版本并声明 tools 能力', async () => {
  const rpc = makeRpc();
  const reply = await rpc.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(reply.jsonrpc, '2.0');
  assert.equal(reply.id, 1);
  assert.equal(reply.result.protocolVersion, '2025-06-18');
  assert.deepEqual(reply.result.capabilities, { tools: { listChanged: false } });
  assert.equal(reply.result.serverInfo.name, 'huru-agent');
});

test('notifications/initialized 不回复', async () => {
  const rpc = makeRpc();
  assert.equal(await rpc.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});

test('tools/list 返回工具清单', async () => {
  const rpc = makeRpc();
  const reply = await rpc.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(reply.result.tools.length, 1);
  assert.equal(reply.result.tools[0].name, 'huru_status');
});

test('tools/call：结果包成 content[].text', async () => {
  const rpc = makeRpc(async (name, args) => ({ ok: true, name, args }));
  const reply = await rpc.handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'huru_status', arguments: { a: 1 } },
  });
  assert.equal(reply.result.content[0].type, 'text');
  const parsed = JSON.parse(reply.result.content[0].text);
  assert.equal(parsed.name, 'huru_status');
  assert.deepEqual(parsed.args, { a: 1 });
  assert.equal(reply.result.isError, undefined);
});

test('tools/call：工具抛错时回 isError 文本，不让服务崩', async () => {
  const rpc = makeRpc(async () => {
    throw new Error('扩展没连上');
  });
  const reply = await rpc.handle({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'huru_status', arguments: {} },
  });
  assert.equal(reply.result.isError, true);
  assert.match(reply.result.content[0].text, /扩展没连上/);
});

test('未知工具和未知方法', async () => {
  const rpc = makeRpc();
  const unknownTool = await rpc.handle({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'nope', arguments: {} },
  });
  assert.equal(unknownTool.error.code, -32602);

  const unknownMethod = await rpc.handle({ jsonrpc: '2.0', id: 6, method: 'resources/list' });
  assert.equal(unknownMethod.error.code, -32601);
});

test('ping', async () => {
  const rpc = makeRpc();
  const reply = await rpc.handle({ jsonrpc: '2.0', id: 7, method: 'ping' });
  assert.deepEqual(reply.result, {});
});

test('createLineReader：跨块拼行，忽略空行', () => {
  const lines = [];
  const reader = createLineReader((line) => lines.push(line));
  reader.push('{"a":1}\n{"b"');
  reader.push(':2}\n\n');
  reader.push('{"c":3}');
  reader.flush();
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}', '{"c":3}']);
});
