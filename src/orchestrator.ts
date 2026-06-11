import type { SwarmResult, SwarmConfig, Skill, DAGPlan } from "./types.js";
import type { LLMProvider } from "./llm/provider.js";
import type { SwarmServerConfig } from "./config.js";
import { loadAgentTemplates, getAgentPrompt } from "./config.js";
import { SharedContext } from "./context.js";
import { BudgetTracker } from "./budget.js";
import { CheckpointManager } from "./checkpoint.js";
import type { MemoryStore } from "./memory/store.js";
import type { SkillStore } from "./memory/skills.js";
import { planTask } from "./dag/planner.js";
import { executeDAG } from "./dag/executor.js";
import { computeExecutionWaves } from "./dag/scheduler.js";

function log(msg: string): void {
  console.error(`[SWARM] ${msg}`);
}

function formatResultsSummary(results: { nodeId: string; role: string; task: string; output: string; verification?: { passed: boolean; score: number } }[]): string {
  const parts: string[] = [];
  for (const r of results) {
    const verified = r.verification
      ? r.verification.passed
        ? ` ✓ (score ${r.verification.score})`
        : ` ✗ (score ${r.verification.score})`
      : "";

    parts.push(`## Agent: ${r.role} (${r.nodeId})${verified}\n**Task:** ${r.task}\n\n${r.output}`);
  }
  return parts.join("\n\n---\n\n");
}

async function synthesizeResults(
  agentResults: { nodeId: string; role: string; task: string; output: string; verification?: { passed: boolean; score: number } }[],
  originalTask: string,
  provider: LLMProvider,
  config: SwarmServerConfig
): Promise<string> {
  if (agentResults.length === 0) {
    return "No agent results were produced.";
  }

  if (agentResults.length === 1) {
    return agentResults[0].output;
  }

  const templates = loadAgentTemplates();
  const systemPrompt = getAgentPrompt("synthesizer", templates);

  const input = formatResultsSummary(agentResults);
  const userContent = `Original task:\n${originalTask}\n\nIndividual agent outputs:\n\n${input}\n\nSynthesize all outputs into one coherent, well-structured final result.`;

  const result = await provider.chat({
    model: config.modelMapping.synthesizer ?? config.defaultModel,
    system: systemPrompt,
    messages: [{ role: "user", content: userContent }],
    maxTokens: 8192,
    temperature: 0.4,
  });

  return result.content;
}

export async function runSwarm(opts: {
  task: string;
  swarmConfig: SwarmConfig;
  provider: LLMProvider;
  serverConfig: SwarmServerConfig;
  memoryStore: MemoryStore;
  skillStore: SkillStore;
  checkpointManager: CheckpointManager;
}): Promise<SwarmResult> {
  const { task, swarmConfig, provider, serverConfig, memoryStore, skillStore, checkpointManager } = opts;
  const startTime = Date.now();

  const budgetTracker = new BudgetTracker(swarmConfig.budget ?? serverConfig.budget);
  const sharedContext = new SharedContext();

  // 1. Load project memories and inject into shared context
  const project = swarmConfig.project ?? "default";
  const runId = memoryStore.createRun(task, project);
  log(`Starting run ${runId}: "${task.slice(0, 100)}"`);
  const memories = memoryStore.recallAll(project);
  if (memories.length > 0) {
    const memStr = memories
      .map((m: { agentRole: string; key: string; value: string }) => `[Memory: ${m.agentRole}/${m.key}]: ${m.value}`)
      .join("\n");
    sharedContext.set("_project_memories", memStr);
    log(`Loaded ${memories.length} memories for project "${project}"`);
  }

  // 2. Plan the DAG
  let plan: DAGPlan;
  try {
    plan = await planTask(
      task,
      swarmConfig.agentFilter,
      sharedContext.getAll(),
      provider,
      serverConfig
    );
    const waves = computeExecutionWaves(plan.nodes, plan.edges);
    log(`Plan: ${plan.nodes.length} nodes, ${plan.edges.length} edges, ${waves.length} waves`);
  } catch (err) {
    log(`Planning failed: ${err}`);
    memoryStore.completeRun(runId, "failed", String(err).slice(0, 1000), budgetTracker.totalTokens);
    return {
      runId,
      status: "failed",
      output: `Planning failed: ${err}`,
      agentResults: [],
      budgetReport: budgetTracker.getReport(),
    };
  }

  // 3. Resolve skills per role
  const roleSkills = new Map<string, Skill[]>();
  for (const node of plan.nodes) {
    if (!roleSkills.has(node.role)) {
      roleSkills.set(node.role, skillStore.getSkillsForRole(node.role));
    }
  }

  // 4. Execute the DAG
  let dagResult: { agentResults: import("./types.js").AgentResult[]; status: "completed" | "partial" | "failed" };
  try {
    const pendingCheckpoints: { cp: typeof swarmConfig.checkpoints extends (infer T)[] | undefined ? T : never; stage: string }[] = [];

    dagResult = await executeDAG({
      plan,
      swarmConfig,
      provider,
      serverConfig,
      sharedContext,
      budgetTracker,
      roleSkills,
      onCheckpoint: async (cp: import("./types.js").Checkpoint, stage: string) => {
        if (swarmConfig.checkpoints) {
          const pending = checkpointManager.createCheckpoint(runId, cp, stage);
          const approved = await checkpointManager.waitForApproval(runId, cp.id, 600_000, pending);
          if (!approved.approved) {
            throw new Error(`Checkpoint "${cp.label}" was rejected${approved.feedback ? `: ${approved.feedback}` : ""}`);
          }
        }
      },
    });
  } catch (err) {
    log(`DAG execution failed: ${err}`);
    memoryStore.completeRun(runId, "failed", String(err).slice(0, 1000), budgetTracker.totalTokens);
    return {
      runId,
      status: "failed",
      output: `Swarm execution failed: ${err}`,
      agentResults: [],
      budgetReport: budgetTracker.getReport(),
    };
  }

  // 5. Synthesize final result
  log(`Synthesizing ${dagResult.agentResults.length} agent results...`);
  const synthesis = await synthesizeResults(
    dagResult.agentResults.map((r) => ({
      nodeId: r.nodeId,
      role: r.role,
      task: r.task,
      output: r.output,
      verification: r.verification,
    })),
    task,
    provider,
    serverConfig
  );

  // 6. Save results
  for (const result of dagResult.agentResults) {
    memoryStore.saveAgentResult(runId, result);
  }

  const budgetReport = budgetTracker.getReport();
  memoryStore.completeRun(runId, dagResult.status, synthesis.slice(0, 1000), budgetReport.usedTokens);

  // 7. Learn from successful runs
  if (dagResult.status === "completed") {
    memoryStore.learnFromRun(runId).catch((err: unknown) => {
      console.error(`[SWARM] Auto-learn failed: ${err}`);
    });
  }

  const totalMs = Date.now() - startTime;
  log(`Run ${runId} completed in ${(totalMs / 1000).toFixed(1)}s, status: ${dagResult.status}, tokens: ${budgetReport.usedTokens}`);

  return {
    runId,
    status: dagResult.status,
    output: synthesis,
    agentResults: dagResult.agentResults,
    budgetReport,
    checkpoints: checkpointManager.getPending(runId),
  };
}
