import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const toolboxSchema = z.object({
  readFile: z.boolean().default(false),
  writeFile: z.boolean().default(false),
  executeShell: z.boolean().default(false),
  webSearch: z.boolean().default(false),
});

const agentTemplateSchema = z.object({
  systemPrompt: z.string(),
  temperature: z.number().optional(),
  maxTokens: z.number().optional(),
  tools: toolboxSchema.optional(),
});

const serverConfigSchema = z.object({
  defaultModel: z.string(),
  modelMapping: z.record(z.string(), z.string()).default({}),
  maxParallelAgents: z.number().int().positive().default(5),
  defaultMaxRetries: z.number().int().nonnegative().default(2),
  timeoutPerAgentMs: z.number().int().positive().default(120000),
  providers: z.object({
    anthropic: z.object({ apiKeyEnv: z.string().default("ANTHROPIC_API_KEY") }).optional(),
    openai: z.object({
      apiKeyEnv: z.string().default("OPENAI_API_KEY"),
      baseURL: z.string().optional(),
    }).optional(),
    ollama: z.object({ baseURL: z.string().default("http://localhost:11434") }).optional(),
  }).default({}),
  memory: z.object({
    enabled: z.boolean().default(true),
    dbPath: z.string().default("./swarm-memory.db"),
  }).default({}),
  skillsDir: z.string().default("./skills"),
  budget: z.object({
    maxTotalTokens: z.number().int().positive().optional(),
    maxCostEstimate: z.number().positive().optional(),
    warningThresholdPct: z.number().min(0).max(100).default(80),
  }).default({}),
});

export type SwarmServerConfig = z.infer<typeof serverConfigSchema>;
export type AgentTemplate = z.infer<typeof agentTemplateSchema>;
export type AgentsTemplateMap = Record<string, AgentTemplate>;

function resolveDbPath(rawPath: string): string {
  const projectRoot = resolve(__dirname, "..");
  return resolve(projectRoot, rawPath);
}

let cachedConfig: SwarmServerConfig | null = null;
let cachedAgentTemplates: AgentsTemplateMap | null = null;

export function loadConfig(): SwarmServerConfig {
  if (cachedConfig) return cachedConfig;

  const projectRoot = resolve(__dirname, "..");
  const configPath = resolve(projectRoot, "swarm-config.json");

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(configPath, "utf-8"));
  } catch {
    throw new Error(
      `Failed to load swarm-config.json from ${configPath}. Ensure the file exists and is valid JSON.`
    );
  }

  const parsed = serverConfigSchema.parse(raw);
  parsed.memory.dbPath = resolveDbPath(parsed.memory.dbPath);
  cachedConfig = parsed;
  return parsed;
}

export function loadAgentTemplates(): AgentsTemplateMap {
  if (cachedAgentTemplates) return cachedAgentTemplates;

  const projectRoot = resolve(__dirname, "..");
  const templatesPath = resolve(projectRoot, "templates", "agents.json");

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(templatesPath, "utf-8"));
  } catch {
    throw new Error(
      `Failed to load templates/agents.json from ${templatesPath}.`
    );
  }

  const map = z.record(z.string(), agentTemplateSchema).parse(raw);
  cachedAgentTemplates = map;
  return map;
}

export function resolveModel(
  role: string,
  config: SwarmServerConfig,
  overrideModel?: string
): string {
  if (overrideModel) return overrideModel;
  return config.modelMapping[role] ?? config.defaultModel;
}

export function getModelForRole(
  role: string,
  config: SwarmServerConfig,
  templates: AgentsTemplateMap
): { model: string; temperature: number; maxTokens?: number } {
  const template = templates[role];
  const model = resolveModel(role, config);
  return {
    model,
    temperature: template?.temperature ?? 0.3,
    maxTokens: template?.maxTokens ?? 4096,
  };
}

export function getAgentPrompt(role: string, templates: AgentsTemplateMap): string {
  const template = templates[role];
  if (!template) {
    console.error(`[WARN] No agent template for role "${role}", using default prompt.`);
    return "You are a helpful assistant. Complete the task precisely and thoroughly.";
  }
  return template.systemPrompt;
}
