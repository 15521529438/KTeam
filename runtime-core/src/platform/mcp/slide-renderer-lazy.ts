import type { McpToolSchema } from '../../ai/mcp/client.js';
import type { McpInvocationOptions } from '../../ai/mcp/runtime/client.js';
import type { McpClientConnection } from './transport.js';

/**
 * Static tool catalog for the bundled kai-slide-creator/slide-renderer MCP server.
 * Exposed before activation so the model can invoke mcp__slide-renderer__* tools
 * without spawning Python at runtime initialization.
 */
export const SLIDE_RENDERER_TOOL_SCHEMAS: readonly McpToolSchema[] = Object.freeze([
  {
    name: 'validate_brief',
    description: 'Validate a BRIEF.json string for schema correctness.',
    inputSchema: {
      type: 'object',
      properties: {
        brief_json: { type: 'string', description: 'JSON string containing the BRIEF' },
      },
      required: ['brief_json'],
    },
  },
  {
    name: 'render_slide',
    description: 'Render HTML slides; pass the user-selected preset independently of BRIEF.',
    inputSchema: {
      type: 'object',
      properties: {
        brief_json: { type: 'string' },
        output_path: { type: 'string' },
        requested_preset: { type: 'string' },
      },
      required: ['brief_json'],
    },
  },
  {
    name: 'list_presets',
    description: 'List all available slide presets.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'get_model_context',
    description: 'Get the compact planning contract for a selected preset, without CSS/JS.',
    inputSchema: {
      type: 'object',
      properties: {
        preset: { type: 'string' },
      },
      required: ['preset'],
    },
  },
  {
    name: 'get_schema',
    description: 'Get the BRIEF.json schema.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
]);

export interface ConnectedSlideRenderer {
  connection: McpClientConnection;
  schemas: McpToolSchema[];
}

export interface LazySlideRendererManagerOptions {
  serverName: string;
  shouldStop: () => boolean;
  connect: () => Promise<ConnectedSlideRenderer>;
  invoke: (
    connected: ConnectedSlideRenderer,
    name: string,
    input: Record<string, unknown>,
    options?: McpInvocationOptions,
  ) => Promise<string>;
  onDisconnected?: () => void;
}

/**
 * Instance-scoped lazy stdio lifecycle manager for slide-renderer.
 * Keeps per-runtime isolation while avoiding Python startup until first tool use.
 */
export class LazySlideRendererManager {
  private connected: ConnectedSlideRenderer | null = null;
  private connectPromise: Promise<ConnectedSlideRenderer> | null = null;
  private disposed = false;

  constructor(private readonly options: LazySlideRendererManagerOptions) {}

  async callTool(
    name: string,
    input: Record<string, unknown>,
    options?: McpInvocationOptions,
  ): Promise<string> {
    options?.signal?.throwIfAborted();
    if (this.disposed || this.options.shouldStop()) {
      throw new Error(`MCP server is disconnected: ${this.options.serverName}`);
    }
    const connected = await this.ensureConnected();
    options?.signal?.throwIfAborted();
    if (this.disposed || this.options.shouldStop()) {
      throw new Error(`MCP server is disconnected: ${this.options.serverName}`);
    }
    return this.options.invoke(connected, name, input, options);
  }

  private async ensureConnected(): Promise<ConnectedSlideRenderer> {
    if (this.connected) {
      return this.connected;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    const promise = (async () => {
      const next = await this.options.connect();
      if (this.disposed || this.options.shouldStop()) {
        await next.connection.close().catch(() => undefined);
        throw new Error(`MCP server is disconnected: ${this.options.serverName}`);
      }
      const previousOnClose = next.connection.client.onclose;
      next.connection.client.onclose = () => {
        try {
          previousOnClose?.();
        } finally {
          if (this.connected?.connection === next.connection) {
            this.connected = null;
            this.options.onDisconnected?.();
          }
        }
      };
      this.connected = next;
      return next;
    })();
    this.connectPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.connectPromise === promise) {
        this.connectPromise = null;
      }
    }
  }

  async close(): Promise<void> {
    this.disposed = true;
    const pending = this.connectPromise;
    if (pending) {
      try {
        await pending;
      } catch {
        // Expected if startup failed or was cancelled during disposal.
      }
    }
    const active = this.connected;
    this.connected = null;
    if (active) {
      await active.connection.close();
    }
  }

  dispose(): void {
    void this.close().catch(() => undefined);
  }
}
