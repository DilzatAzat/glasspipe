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
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ErrorCode,
} from '@modelcontextprotocol/sdk/types.js';
import { inspect, origin, version } from './control.js';
import { ensureDaemon } from './daemon.js';

const writeLost = 'Daemon session lost; write not replayed. Check its result before retrying.';

function sessionLost(error: unknown) {
  return (error instanceof StreamableHTTPError && (error.code === 404 || error.code === 503)) ||
    (error instanceof McpError && error.code === ErrorCode.ConnectionClosed);
}

export async function proxy(port?: number) {
  let daemon = await ensureDaemon(port);
  const server = new Server({ name: 'glasspipe', version }, { capabilities: { tools: {}, prompts: {}, resources: {} } });
  let closed = false;
  async function connect() {
    const current = await inspect(daemon.port);
    if (current.status !== 'running' || current.live.instance_id !== daemon.instance_id)
      daemon = await ensureDaemon(port ?? (current.status === 'running' ? current.live.port : daemon.port));
    const info = server.getClientVersion();
    if (!info || closed) throw new Error('MCP client not connected');
    const client = new Client(info, { capabilities: server.getClientCapabilities() });
    const transport = new StreamableHTTPClientTransport(new URL(origin(daemon.port) + '/mcp'), {
      fetch: async (url, options) => {
        try {
          return await fetch(url, { ...options, redirect: 'error' });
        } catch (e) {
          // Only a fetch failure, not a TypeError from tool handling, indicates transport loss.
          if (e instanceof TypeError && !options?.signal?.aborted) throw new StreamableHTTPError(503, e.message);
          throw e;
        }
      },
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
        const lost = sessionLost(e);
        if (!session || lost) {
          if (pending === connection) {
            pending = undefined;
            if (session) await disconnect(session);
          }
        }
        if (signal.aborted || !lost || attempt) throw e;
        // Only retry discovery, prompts and tools explicitly advertised as reads.
        if (tool === 'glasspipe_app_mutate') throw e;
        if (tool !== undefined && !session?.reads.has(tool)) {
          if (tool === 'glasspipe_app_read') throw e;
          throw new McpError(ErrorCode.InternalError, writeLost);
        }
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
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    try {
      return await forward(signal, (s) => s.client.callTool(params, CallToolResultSchema, { signal }), params.name);
    } catch (e) {
      const write = params.name === 'glasspipe_app_mutate';
      if (signal.aborted || !sessionLost(e) || (!write && params.name !== 'glasspipe_app_read')) throw e;
      const result = {
        ok: false, status: 503,
        error: {
          error: write ? writeLost : 'Daemon unavailable; could not read project.',
          code: 'DAEMON_UNAVAILABLE',
          project_id: params.arguments?.project_id,
          retryable: !write,
        },
      };
      return { isError: true, structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
    }
  });
  server.setRequestHandler(ListResourcesRequestSchema, ({ params }, { signal }) =>
    forward(signal, (s) => s.client.listResources(params, { signal })),
  );
  server.setRequestHandler(ReadResourceRequestSchema, ({ params }, { signal }) =>
    forward(signal, (s) => s.client.readResource(params, { signal })),
  );
  server.setRequestHandler(ListResourceTemplatesRequestSchema, ({ params }, { signal }) =>
    forward(signal, (s) => s.client.listResourceTemplates(params, { signal })),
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
