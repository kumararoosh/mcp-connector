import { Tool } from "@modelcontextprotocol/sdk/types.js";

// ── MCP Server config ──────────────────────────────────────────────────────

export interface MCPServerConfig {
  /** Human-readable name for this server */
  name: string;
  /** stdio transport: command + args */
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

// ── Introspection ──────────────────────────────────────────────────────────

export interface MCPSchema {
  serverName: string;
  tools: Tool[];
}

// ── Connector phases ───────────────────────────────────────────────────────

export type ConnectorPhase = "agent" | "generated" | "fallback";

export interface PhaseState {
  current: ConnectorPhase;
  successfulMirrors: number;
  totalMirrors: number;
  generatedConnectorPath: string | null;
  lastFailureReason: string | null;
}

// ── Request / Response ─────────────────────────────────────────────────────

export interface TranslationRequest {
  /** Tool name as called on the SOURCE MCP */
  sourceTool: string;
  /** Arguments passed to the source tool */
  sourceArgs: Record<string, unknown>;
}

export interface TranslationResult {
  /** Tool name called on the TARGET MCP */
  targetTool: string;
  /** Mapped arguments for the target tool */
  targetArgs: Record<string, unknown>;
  /** Raw response from the target MCP */
  targetResponse: unknown;
  /** Which phase handled this request */
  handledBy: ConnectorPhase;
}

// ── Connector config ───────────────────────────────────────────────────────

export interface ConnectorConfig {
  source: MCPServerConfig;
  target: MCPServerConfig;
  /** Anthropic API key — defaults to ANTHROPIC_API_KEY env var */
  anthropicApiKey?: string;
  /** 0–1: fraction of mirrored requests that must match before cutover (default 0.95) */
  confidenceThreshold?: number;
  /** Minimum mirrored requests before cutover is considered (default 20) */
  minimumSamples?: number;
  /** Directory where generated connectors are committed (default ./generated-connectors) */
  connectorRepoPath?: string;
}

// ── Generated connector interface ─────────────────────────────────────────

/** Every generated connector module must export a default satisfying this interface */
export interface GeneratedConnector {
  translate(req: TranslationRequest): Promise<TranslationResult>;
}
