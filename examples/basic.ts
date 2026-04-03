/**
 * Basic example: bridge a hypothetical "filesystem-mcp" (source) to
 * "s3-mcp" (target). Replace command/args with real MCP server commands.
 *
 * Run: ANTHROPIC_API_KEY=sk-... ts-node examples/basic.ts
 */

import { MCPConnector } from "../src/index.js";

async function main() {
  const connector = new MCPConnector({
    source: {
      name: "filesystem-mcp",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
    },
    target: {
      name: "everything-mcp",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-everything"],
    },
    confidenceThreshold: 0.9,
    minimumSamples: 5, // low for demo purposes
    connectorRepoPath: "./generated-connectors",
  });

  await connector.init();

  console.log("\n--- Translating request (Phase 1: agent) ---");
  const result = await connector.translate({
    sourceTool: "read_file",
    sourceArgs: { path: "/tmp/hello.txt" },
  });

  console.log("Result:", JSON.stringify(result, null, 2));
  console.log("\nConnector status:", connector.status());

  await connector.close();
}

main().catch(console.error);
