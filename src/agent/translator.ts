import Anthropic from "@anthropic-ai/sdk";
import { MCPSchema, TranslationRequest, TranslationResult } from "../types.js";
import { MCPIntrospector } from "./introspector.js";

/**
 * Phase 1: Uses Claude to translate a call on the source MCP into a call
 * on the target MCP at runtime, without any pre-configured mapping.
 */
export class AgentTranslator {
  private anthropic: Anthropic;

  constructor(
    private sourceSchema: MCPSchema,
    private targetSchema: MCPSchema,
    private targetIntrospector: MCPIntrospector,
    apiKey: string
  ) {
    this.anthropic = new Anthropic({ apiKey });
  }

  async translate(req: TranslationRequest): Promise<TranslationResult> {
    const mapping = await this.figureOutMapping(req);
    const targetResponse = await this.targetIntrospector.callTool(
      mapping.targetTool,
      mapping.targetArgs
    );

    return {
      targetTool: mapping.targetTool,
      targetArgs: mapping.targetArgs,
      targetResponse,
      handledBy: "agent",
    };
  }

  private async figureOutMapping(
    req: TranslationRequest
  ): Promise<{ targetTool: string; targetArgs: Record<string, unknown> }> {
    const prompt = buildMappingPrompt(
      this.sourceSchema,
      this.targetSchema,
      req
    );

    const message = await this.anthropic.messages.create({
      model: "claude-opus-4-6",
      max_tokens: 1024,
      messages: [{ role: "user", content: prompt }],
    });

    const text = message.content
      .filter((b) => b.type === "text")
      .map((b) => (b as { type: "text"; text: string }).text)
      .join("");

    return parseMapping(text, this.targetSchema);
  }

  /** Returns a structured record of observed mappings for code generation */
  async observeMapping(
    req: TranslationRequest
  ): Promise<ObservedMapping> {
    const prompt = buildMappingPrompt(
      this.sourceSchema,
      this.targetSchema,
      req
    );

    const message = await this.anthropic.messages.create({
      model: "claude-opus-4-6",
      max_tokens: 1024,
      messages: [{ role: "user", content: prompt }],
    });

    const text = message.content
      .filter((b) => b.type === "text")
      .map((b) => (b as { type: "text"; text: string }).text)
      .join("");

    const mapping = parseMapping(text, this.targetSchema);
    return {
      sourceTool: req.sourceTool,
      targetTool: mapping.targetTool,
      argMapping: inferArgMapping(req.sourceArgs, mapping.targetArgs),
    };
  }
}

function buildMappingPrompt(
  source: MCPSchema,
  target: MCPSchema,
  req: TranslationRequest
): string {
  return `You are bridging two MCP servers. Your job is to map a call on the SOURCE server to the equivalent call on the TARGET server.

SOURCE SERVER: ${source.serverName}
Available tools:
${JSON.stringify(source.tools, null, 2)}

TARGET SERVER: ${target.serverName}
Available tools:
${JSON.stringify(target.tools, null, 2)}

INCOMING CALL:
Tool: ${req.sourceTool}
Args: ${JSON.stringify(req.sourceArgs, null, 2)}

Respond with ONLY a JSON object in this exact format (no markdown, no explanation):
{
  "targetTool": "<name of target tool to call>",
  "targetArgs": { <mapped arguments for the target tool> }
}`;
}

function parseMapping(
  text: string,
  targetSchema: MCPSchema
): { targetTool: string; targetArgs: Record<string, unknown> } {
  const cleaned = text.trim().replace(/^```json\n?/, "").replace(/\n?```$/, "");
  try {
    const parsed = JSON.parse(cleaned);
    if (
      typeof parsed.targetTool !== "string" ||
      typeof parsed.targetArgs !== "object"
    ) {
      throw new Error("Invalid mapping shape");
    }
    const validTools = targetSchema.tools.map((t) => t.name);
    if (!validTools.includes(parsed.targetTool)) {
      throw new Error(
        `Unknown target tool "${parsed.targetTool}". Valid: ${validTools.join(", ")}`
      );
    }
    return parsed;
  } catch (e) {
    throw new Error(`Failed to parse agent mapping response: ${e}\nRaw: ${text}`);
  }
}

function inferArgMapping(
  sourceArgs: Record<string, unknown>,
  targetArgs: Record<string, unknown>
): Record<string, string> {
  // Build a simple source-key → target-key map for args with identical values
  const mapping: Record<string, string> = {};
  for (const [sk, sv] of Object.entries(sourceArgs)) {
    for (const [tk, tv] of Object.entries(targetArgs)) {
      if (JSON.stringify(sv) === JSON.stringify(tv)) {
        mapping[sk] = tk;
      }
    }
  }
  return mapping;
}

export interface ObservedMapping {
  sourceTool: string;
  targetTool: string;
  /** source arg key → target arg key */
  argMapping: Record<string, string>;
}
