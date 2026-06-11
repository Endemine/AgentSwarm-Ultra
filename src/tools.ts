import type { LLMProvider } from "./llm/provider.js";
import type { SwarmServerConfig } from "./config.js";
import type { SwarmConfig, SwarmResult, Checkpoint } from "./types.js";
import { MemoryStore } from "./memory/store.js";
import { SkillStore } from "./memory/skills.js";
import { CheckpointManager } from "./checkpoint.js";
import { runSwarm } from "./orchestrator.js";
import { runAgent } from "./agents/runner.js";
import { resolveModel, loadAgentTemplates } from "./config.js";

export interface ToolDeps {
  provider: LLMProvider;
  config: SwarmServerConfig;
  memoryStore: MemoryStore;
  skillStore: SkillStore;
  checkpointManager: CheckpointManager;
}

export const TOOL_DEFINITIONS = [
  {
    name: "run_swarm",
    description: "Runs a complete agent swarm with DAG planning, parallel execution, verification loops, and result synthesis. Supports checkpoints, budget limits, and persistent memory.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "The task to execute. Be specific." },
        project: { type: "string", description: "Project name for cross-session memory." },
        verification: {
          type: "object",
          description: "Verification settings.",
          properties: {
            enabled: { type: "boolean", description: "Enable verification (default: true)" },
            strict: { type: "boolean", description: "Fail on verification issues" },
            maxRetries: { type: "number", description: "Max repair retries per agent (default: 2)" },
          },
        },
        budget: {
          type: "object",
          description: "Token/cost budget limits.",
          properties: {
            maxTotalTokens: { type: "number" },
            maxCostEstimate: { type: "number" },
            warningThresholdPct: { type: "number" },
          },
        },
        checkpoints: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              afterNodeId: { type: "string" },
              beforeNodeId: { type: "string" },
            },
          },
        },
        agentFilter: {
          type: "array",
          items: { type: "string" },
          description: "Limit agent roles to use.",
        },
      },
      required: ["task"],
    },
  },
  {
    name: "run_agents",
    description: "Runs agents directly in parallel without planning. Provide explicit agent list.",
    inputSchema: {
      type: "object",
      properties: {
        agents: {
          type: "array",
          items: {
            type: "object",
            properties: {
              role: { type: "string", description: "Agent role (coder, reviewer, writer, etc.)" },
              task: { type: "string", description: "Specific task for this agent" },
              context: { type: "string", description: "Optional context/dependencies" },
            },
            required: ["role", "task"],
          },
        },
        project: { type: "string" },
        verification: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            strict: { type: "boolean" },
            maxRetries: { type: "number" },
          },
        },
      },
      required: ["agents"],
    },
  },
  {
    name: "approve_checkpoint",
    description: "Approve or reject a pending checkpoint from a running swarm.",
    inputSchema: {
      type: "object",
      properties: {
        checkpointId: { type: "string", description: "The checkpoint ID to approve/reject" },
        approved: { type: "boolean", description: "Approve (true) or reject (false)" },
        feedback: { type: "string", description: "Optional feedback when rejecting" },
      },
      required: ["checkpointId", "approved"],
    },
  },
  {
    name: "list_skills",
    description: "List all available skills/templates that agents can use.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "create_skill",
    description: "Create a new skill from reference content. The skill will be available to future swarms.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Unique skill name" },
        description: { type: "string" },
        agentRole: { type: "string", description: "Which agent role this skill applies to" },
        referenceContent: { type: "string", description: "Example content to learn patterns from" },
      },
      required: ["name", "description", "agentRole", "referenceContent"],
    },
  },
  {
    name: "swarm_status",
    description: "Check swarm status: pending checkpoints, recent runs, memory stats.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "Get details for a specific run" },
        listRuns: { type: "boolean", description: "List recent runs" },
        limit: { type: "number", description: "Max runs to list (default: 10)" },
      },
    },
  },
];

function normalizeSwarmConfig(args: Record<string, unknown>): SwarmConfig {
  const cfg: SwarmConfig = {};

  if (args.project && typeof args.project === "string") cfg.project = args.project;
  if (args.agentFilter && Array.isArray(args.agentFilter)) cfg.agentFilter = args.agentFilter as string[];

  if (args.verification && typeof args.verification === "object") {
    const v = args.verification as Record<string, unknown>;
    cfg.verification = {
      enabled: v.enabled !== false,
      strict: v.strict === true,
      maxRetries: typeof v.maxRetries === "number" ? v.maxRetries : 2,
    };
  }

  if (args.budget && typeof args.budget === "object") {
    const b = args.budget as Record<string, unknown>;
    cfg.budget = { warningThresholdPct: 80 };
    if (typeof b.maxTotalTokens === "number") cfg.budget.maxTotalTokens = b.maxTotalTokens;
    if (typeof b.maxCostEstimate === "number") cfg.budget.maxCostEstimate = b.maxCostEstimate;
    if (typeof b.warningThresholdPct === "number") cfg.budget.warningThresholdPct = b.warningThresholdPct;
  }

  if (args.checkpoints && Array.isArray(args.checkpoints)) {
    cfg.checkpoints = (args.checkpoints as Array<Record<string, unknown>>)
      .filter((cp) => typeof cp.id === "string" && typeof cp.label === "string")
      .map((cp) => ({
        id: String(cp.id),
        label: String(cp.label),
        afterNodeId: typeof cp.afterNodeId === "string" ? cp.afterNodeId : undefined,
        beforeNodeId: typeof cp.beforeNodeId === "string" ? cp.beforeNodeId : undefined,
      })) as Checkpoint[];
  }

  return cfg;
}

export function createToolHandlers(deps: ToolDeps): Record<string, (args: Record<string, unknown>) => Promise<{ content: Array<{ type: "text"; text: string }> }>> {
  const { provider, config, memoryStore, skillStore, checkpointManager } = deps;

  return {
    async run_swarm(args: Record<string, unknown>) {
      const task = String(args.task ?? "");
      if (!task) throw new Error("Task is required");

      const swarmConfig = normalizeSwarmConfig(args);
      const result: SwarmResult = await runSwarm({
        task,
        swarmConfig,
        provider,
        serverConfig: config,
        memoryStore,
        skillStore,
        checkpointManager,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              runId: result.runId,
              status: result.status,
              output: result.output,
              budget: result.budgetReport,
              checkpoints: result.checkpoints,
              agentCount: result.agentResults.length,
            }, null, 2),
          },
        ],
      };
    },

    async run_agents(args: Record<string, unknown>) {
      const agents = args.agents as Array<{ role: string; task: string; context?: string }> | undefined;
      if (!agents || agents.length === 0) throw new Error("Agents list is required");

      const project = typeof args.project === "string" ? args.project : "default";
      const runId = memoryStore.createRun(JSON.stringify(agents), project);

      const results = await Promise.all(
        agents.map(async (a, i) => {
          return runAgent({
            nodeId: `agent_${i}`,
            role: a.role,
            task: a.task,
            context: a.context,
            provider,
            config,
            model: resolveModel(a.role, config),
          });
        })
      );

      for (const r of results) {
        memoryStore.saveAgentResult(runId, r);
      }

      memoryStore.completeRun(runId, "completed", results.map((r) => r.output).join("\n").slice(0, 1000), 0);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(results.map((r) => ({
              nodeId: r.nodeId,
              role: r.role,
              output: r.output,
              tokens: r.tokensUsed,
              durationMs: r.durationMs,
            })), null, 2),
          },
        ],
      };
    },

    async approve_checkpoint(args: Record<string, unknown>) {
      const checkpointId = String(args.checkpointId ?? "");
      if (typeof args.approved !== "boolean") {
        throw new Error("approved must be a boolean value");
      }
      const approved = args.approved;
      const feedback = typeof args.feedback === "string" ? args.feedback : undefined;

      const ok = checkpointManager.approve(checkpointId, approved, feedback);
      if (!ok) throw new Error(`Checkpoint "${checkpointId}" not found or already resolved`);

      return {
        content: [{ type: "text", text: `Checkpoint "${checkpointId}" ${approved ? "approved" : "rejected"}.` }],
      };
    },

    async list_skills() {
      const skills = skillStore.list();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(skills.map((s) => ({
              name: s.name,
              description: s.description,
              agentRole: s.agentRole,
            })), null, 2),
          },
        ],
      };
    },

    async create_skill(args: Record<string, unknown>) {
      const name = String(args.name ?? "");
      const description = String(args.description ?? "");
      const agentRole = String(args.agentRole ?? "");
      const referenceContent = String(args.referenceContent ?? "");

      if (!name || !description || !agentRole || !referenceContent) {
        throw new Error("name, description, agentRole, and referenceContent are required");
      }

      const skill = await skillStore.create(name, description, agentRole, referenceContent, provider);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ name: skill.name, description: skill.description, agentRole: skill.agentRole }, null, 2),
          },
        ],
      };
    },

    async swarm_status(args: Record<string, unknown>) {
      const runId = args.runId ? String(args.runId) : undefined;
      const listRuns = Boolean(args.listRuns);
      const limit = typeof args.limit === "number" ? args.limit : 10;

      const pending = checkpointManager.getPending();
      const runs = listRuns ? memoryStore.listRuns(limit) : [];
      const runDetail = runId ? memoryStore.getRun(runId) : undefined;

      const data: Record<string, unknown> = {
        pendingCheckpoints: pending.length,
      };

      if (pending.length > 0) data.checkpoints = pending;
      if (runs.length > 0) data.recentRuns = runs.map((r) => ({
        runId: r.runId,
        task: r.task.slice(0, 100),
        status: r.status,
        tokensUsed: r.tokensUsed,
        createdAt: r.createdAt,
      }));
      if (runDetail) data.runDetail = runDetail;

      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    },
  };
}
