// MCP 的 JSON-RPC 处理：只实现工具调用需要的那几个方法。
//
// 传输是 stdio，一行一个 JSON-RPC 消息。这里不读不写流，只把「一行消息」变成「一行回复」。

export function createRpc({ serverInfo, tools, callTool, log = () => {} }) {
  const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

  async function handle(message) {
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return null;
    const { id, method, params } = message;
    const notification = id === undefined || id === null;

    switch (method) {
      case 'initialize':
        if (notification) return null;
        return ok(id, {
          protocolVersion: (params && params.protocolVersion) || '2024-11-05',
          capabilities: { tools: { listChanged: false } },
          serverInfo,
        });

      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;

      case 'ping':
        return notification ? null : ok(id, {});

      case 'tools/list':
        return notification ? null : ok(id, { tools });

      case 'tools/call': {
        if (notification) return null;
        const name = params && params.name;
        const args = (params && params.arguments) || {};
        const tool = tools.find((item) => item.name === name);
        if (!tool) return fail(id, -32602, `Unknown tool: ${name}`);
        try {
          const result = await callTool(name, args);
          const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
          return ok(id, { content: [{ type: 'text', text }] });
        } catch (error) {
          const message = error && error.message ? error.message : String(error);
          log(`工具 ${name} 出错：${message}`);
          return ok(id, { content: [{ type: 'text', text: message }], isError: true });
        }
      }

      default:
        return notification ? null : fail(id, -32601, `Method not found: ${method}`);
    }
  }

  return { handle };
}

/** 把任意一块文本按行切开，处理跨块的半行。 */
export function createLineReader(onLine) {
  let buffer = '';
  return {
    push(chunk) {
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (line.trim()) onLine(line);
        index = buffer.indexOf('\n');
      }
    },
    flush() {
      const rest = buffer.trim();
      buffer = '';
      if (rest) onLine(rest);
    },
  };
}
