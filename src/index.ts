import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { loadConfig } from "./config.js";
import { getProvider } from "./llm/factory.js";
import { MemoryStore } from "./memory/store.js";
import { SkillStore } from "./memory/skills.js";
import { CheckpointManager } from "./checkpoint.js";
import { TOOL_DEFINITIONS, createToolHandlers, type ToolDeps } from "./tools.js";

function log(msg: string): void {
  console.error(`[MCP] ${msg}`);
}

async function main(): Promise<void> {
  const config = loadConfig();
  const provider = getProvider(config.defaultModel, config);

  const memoryStore = config.memory.enabled
    ? new MemoryStore(config.memory.dbPath)
    : new MemoryStore(":memory:");

  const skillStore = new SkillStore(config.skillsDir, config.defaultModel);
  const checkpointManager = new CheckpointManager();

  const deps: ToolDeps = {
    provider,
    config,
    memoryStore,
    skillStore,
    checkpointManager,
  };

  const handlers = createToolHandlers(deps);

  const server = new Server(
    {
      name: "swarm-mcp",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOL_DEFINITIONS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const handler = handlers[name];
    if (!handler) {
      throw new Error(`Unknown tool: ${name}`);
    }
    return handler((args ?? {}) as Record<string, unknown>);
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  log(`Swarm MCP Server started`);
  log(`  Default model: ${config.defaultModel}`);
  log(`  Memory: ${config.memory.enabled ? config.memory.dbPath : "disabled"}`);
  log(`  Skills dir: ${config.skillsDir}`);
  log(`  Max parallel agents: ${config.maxParallelAgents}`);

  process.on("SIGINT", () => {
    log("Shutting down...");
    memoryStore.close();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    log("Shutting down...");
    memoryStore.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(`[MCP] Fatal error: ${err}`);
  process.exit(1);
});
