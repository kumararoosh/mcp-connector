import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MCPServerConfig, MCPSchema } from "../types.js";

/**
 * Connects to an MCP server and discovers its tool schemas.
 */
export class MCPIntrospector {
  private client: Client;
  private transport: StdioClientTransport;
  private connected = false;

  constructor(private config: MCPServerConfig) {
    this.transport = new StdioClientTransport({
      command: config.command,
      args: config.args ?? [],
      env: config.env,
    });
    this.client = new Client(
      { name: "mcp-connector-introspector", version: "0.1.0" },
      { capabilities: {} }
    );
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    await this.client.connect(this.transport);
    this.connected = true;
  }

  async introspect(): Promise<MCPSchema> {
    await this.connect();
    const { tools } = await this.client.listTools();
    return {
      serverName: this.config.name,
      tools: tools ?? [],
    };
  }

  async callTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    await this.connect();
    const result = await this.client.callTool({ name: toolName, arguments: args });
    return result;
  }

  async close(): Promise<void> {
    if (!this.connected) return;
    await this.client.close();
    this.connected = false;
  }
}
