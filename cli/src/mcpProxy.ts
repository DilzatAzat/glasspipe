import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ErrorCode,
} from '@modelcontextprotocol/sdk/types.js';
import { inspect, origin, version } from './control.js';
import { ensureDaemon } from './daemon.js';

export async function proxy(port?: number) {
  let daemon = await ensureDaemon(port);
  const server = new Server({ name: 'glasspipe', version }, { capabilities: { tools: {}, prompts: {} } });
  let closed = false;
  async function connect() {
    const current = await inspect(daemon.port);
    if (current.status !== 'running' || current.live.instance_id !== daemon.instance_id)
      daemon = await ensureDaemon(port ?? (current.status === 'running' ? current.live.port : daemon.port));
    const info = server.getClientVersion();
    if (!info || closed) throw new Error('MCP client not connected');
    const client = new Client(info);
    const transport = new StreamableHTTPClientTransport(new URL(origin(daemon.port) + '/mcp'), {
      fetch: (url, options) => fetch(url, { ...options, redirect: 'error' }),
    });
    try {
      await client.connect(transport, { timeout: 10000 });
      return { client, transport, reads: new Set<string>(), instance: daemon.instance_id };
    } catch (e) {
      await client.close();
      throw e;
    }
  }
  type Session = Awaited<ReturnType<typeof connect>>;
  let pending: Promise<Session> | undefined;
  server.oninitialized = () => {
    const connection = (pending ??= connect());
    connection.catch(() => {
      if (pending === connection) pending = undefined;
    });
  };
  async function disconnect(s: Session) {
    const timer = setTimeout(() => void s.client.close(), 1500);
    try {
      const current = await inspect();
      if (current.status === 'running' && current.live.instance_id === s.instance)
        await s.transport.terminateSession();
    } catch {
      /* session already gone */
    } finally {
      clearTimeout(timer);
      await s.client.close();
    }
  }
  async function forward<T>(
    signal: AbortSignal,
    call: (s: Session) => Promise<T>,
    tool?: string,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const connection = (pending ??= connect());
      let session: Session | undefined;
      try {
        session = await connection;
        signal.throwIfAborted();
        const current = await inspect(daemon.port);
        if (current.status !== 'running' || current.live.instance_id !== session.instance)
          throw new StreamableHTTPError(404, 'Daemon changed');
        signal.throwIfAborted();
        return await call(session);
      } catch (e) {
        const lost =
          e instanceof StreamableHTTPError ? e.code === 404 || e.code === 503 : e instanceof TypeError;
        if (!session || lost) {
          if (pending === connection) {
            pending = undefined;
            if (session) await disconnect(session);
          }
        }
        if (signal.aborted || !lost || attempt) throw e;
        // Only retry discovery, prompts and tools explicitly advertised as reads.
        if (tool !== undefined && !session?.reads.has(tool))
          throw new McpError(
            ErrorCode.InternalError,
            'Daemon session lost; write not replayed. Check its result before retrying.',
          );
      }
    }
  }
  server.setRequestHandler(ListToolsRequestSchema, ({ params }, { signal }) =>
    forward(signal, async (s) => {
      const result = await s.client.listTools(params, { signal });
      for (const tool of result.tools) {
        if (tool.annotations?.readOnlyHint === true) s.reads.add(tool.name);
        else s.reads.delete(tool.name);
      }
      return result;
    }),
  );
  server.setRequestHandler(CallToolRequestSchema, ({ params }, { signal }) =>
    forward(signal, (s) => s.client.callTool(params, CallToolResultSchema, { signal }), params.name),
  );
  server.setRequestHandler(ListPromptsRequestSchema, ({ params }, { signal }) =>
    forward(signal, (s) => s.client.listPrompts(params, { signal })),
  );
  server.setRequestHandler(GetPromptRequestSchema, ({ params }, { signal }) =>
    forward(signal, (s) => s.client.getPrompt(params, { signal })),
  );
  async function close() {
    if (closed) return;
    closed = true;
    const connection = pending;
    pending = undefined;
    await server.close();
    const session = await connection?.catch(() => undefined);
    if (session) await disconnect(session);
  }
  process.stdin.once('end', close);
  process.stdin.once('close', close);
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  await server.connect(new StdioServerTransport());
}
