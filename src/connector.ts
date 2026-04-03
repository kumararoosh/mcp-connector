import * as path from "path";
import {
  ConnectorConfig,
  TranslationRequest,
  TranslationResult,
  MCPSchema,
} from "./types.js";
import { MCPIntrospector } from "./agent/introspector.js";
import { AgentTranslator, ObservedMapping } from "./agent/translator.js";
import { ConnectorGenerator } from "./generated/generator.js";
import { GitManager } from "./git/manager.js";
import { ConfidenceTracker } from "./phases/confidence.js";

const DEFAULT_CONFIDENCE_THRESHOLD = 0.95;
const DEFAULT_MINIMUM_SAMPLES = 20;
const DEFAULT_CONNECTOR_REPO = "./generated-connectors";

/**
 * Main SDK class. Instantiate with two MCP server configs, then call
 * `translate()` for each incoming request. The connector self-manages
 * phase transitions internally.
 *
 * @example
 * const conn = new MCPConnector({
 *   source: { name: "weather-mcp", command: "npx", args: ["-y", "weather-mcp"] },
 *   target: { name: "openmeteo-mcp", command: "npx", args: ["-y", "openmeteo-mcp"] },
 * });
 * await conn.init();
 * const result = await conn.translate({ sourceTool: "get_forecast", sourceArgs: { city: "Seattle" } });
 */
export class MCPConnector {
  private sourceIntrospector: MCPIntrospector;
  private targetIntrospector: MCPIntrospector;
  private sourceSchema: MCPSchema | null = null;
  private targetSchema: MCPSchema | null = null;
  private agentTranslator: AgentTranslator | null = null;
  private generator: ConnectorGenerator;
  private gitManager: GitManager;
  private confidence: ConfidenceTracker;
  private observations: ObservedMapping[] = [];
  private generationInProgress = false;
  private apiKey: string;
  private repoPath: string;

  constructor(private config: ConnectorConfig) {
    this.apiKey =
      config.anthropicApiKey ?? process.env.ANTHROPIC_API_KEY ?? "";
    if (!this.apiKey) {
      throw new Error(
        "Anthropic API key required: set ANTHROPIC_API_KEY env var or pass anthropicApiKey in config"
      );
    }

    this.repoPath = path.resolve(
      config.connectorRepoPath ?? DEFAULT_CONNECTOR_REPO
    );

    this.sourceIntrospector = new MCPIntrospector(config.source);
    this.targetIntrospector = new MCPIntrospector(config.target);
    this.generator = new ConnectorGenerator();
    this.gitManager = new GitManager(this.repoPath);
    this.confidence = new ConfidenceTracker(
      config.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD,
      config.minimumSamples ?? DEFAULT_MINIMUM_SAMPLES
    );
  }

  /**
   * Connect to both MCP servers and introspect their schemas.
   * Must be called before `translate()`.
   */
  async init(): Promise<void> {
    console.log("[mcp-connector] Introspecting source and target MCP servers…");
    const [source, target] = await Promise.all([
      this.sourceIntrospector.introspect(),
      this.targetIntrospector.introspect(),
    ]);
    this.sourceSchema = source;
    this.targetSchema = target;

    console.log(
      `[mcp-connector] Source "${source.serverName}": ${source.tools.length} tools`
    );
    console.log(
      `[mcp-connector] Target "${target.serverName}": ${target.tools.length} tools`
    );

    this.agentTranslator = new AgentTranslator(
      source,
      target,
      this.targetIntrospector,
      this.apiKey
    );

    await this.gitManager.init();
    console.log(
      `[mcp-connector] Ready (phase=agent, repo=${this.repoPath})`
    );
  }

  /**
   * Translate and execute a source-tool call on the target MCP.
   * Internally manages phase transitions.
   */
  async translate(req: TranslationRequest): Promise<TranslationResult> {
    this.assertReady();
    const phase = this.confidence.phase;

    if (phase === "agent" || phase === "fallback") {
      return this.handleWithAgent(req);
    }

    // Generated phase: run connector, mirror against agent async
    return this.handleWithGenerated(req);
  }

  /** Returns a snapshot of the current phase state for observability. */
  status() {
    return this.confidence.snapshot;
  }

  async close(): Promise<void> {
    await Promise.all([
      this.sourceIntrospector.close(),
      this.targetIntrospector.close(),
    ]);
  }

  // ── Private ──────────────────────────────────────────────────────────────

  private async handleWithAgent(
    req: TranslationRequest
  ): Promise<TranslationResult> {
    const result = await this.agentTranslator!.translate(req);

    // Record observation for code generation
    const obs = await this.agentTranslator!.observeMapping(req);
    this.observations.push(obs);

    // Kick off connector generation in the background once we have enough data
    if (!this.generationInProgress && this.observations.length >= 5) {
      this.kickoffGeneration();
    }

    return result;
  }

  private async handleWithGenerated(
    req: TranslationRequest
  ): Promise<TranslationResult> {
    // Dynamically load the generated connector module
    const connPath = this.confidence.snapshot.generatedConnectorPath!;
    let generatedResult: TranslationResult;

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require(connPath);
      const connector = mod.default ?? mod;
      const mapping: TranslationResult = await connector.translate(req);

      // The generated connector returns the mapping but not the response —
      // we still need to call the target MCP with the resolved args.
      const targetResponse = await this.targetIntrospector.callTool(
        mapping.targetTool,
        mapping.targetArgs
      );
      generatedResult = { ...mapping, targetResponse, handledBy: "generated" };
    } catch (err) {
      // Self-healing: fall back to agent, re-learn
      this.confidence.fallback(String(err));
      this.observations = [];
      this.generationInProgress = false;
      setTimeout(() => this.confidence.resumeAgent(), 0);
      return this.handleWithAgent(req);
    }

    // Mirror against agent asynchronously (don't block the caller)
    this.mirrorAsync(req, generatedResult);

    return generatedResult;
  }

  private mirrorAsync(
    req: TranslationRequest,
    generatedResult: TranslationResult
  ): void {
    this.agentTranslator!.translate(req)
      .then((agentResult) => {
        const matched =
          JSON.stringify(agentResult.targetResponse) ===
          JSON.stringify(generatedResult.targetResponse);
        const shouldCutover = this.confidence.recordMirror(matched);
        if (!shouldCutover && !matched) {
          // Too many mismatches — regenerate
          this.kickoffGeneration();
        }
      })
      .catch((err) => {
        console.warn("[mcp-connector] Mirror agent call failed:", err);
      });
  }

  private kickoffGeneration(): void {
    if (this.generationInProgress) return;
    this.generationInProgress = true;

    const source = this.sourceSchema!;
    const target = this.targetSchema!;
    const observations = [...this.observations];

    Promise.resolve()
      .then(async () => {
        const code = this.generator.generate(source, target, observations);
        const filePath = await this.gitManager.commitConnector(
          code,
          source.serverName,
          target.serverName
        );
        this.confidence.setGeneratedConnector(filePath);
        console.log(
          "[mcp-connector] Generated connector committed, beginning mirroring phase"
        );

        if (this.confidence.snapshot.totalMirrors === 0) {
          // Transition to generated phase immediately to start mirroring
          this.confidence.cutover();
        }
      })
      .catch((err) => {
        console.error("[mcp-connector] Connector generation failed:", err);
      })
      .finally(() => {
        this.generationInProgress = false;
      });
  }

  private assertReady(): void {
    if (!this.agentTranslator || !this.sourceSchema || !this.targetSchema) {
      throw new Error("MCPConnector not initialized — call init() first");
    }
  }
}
