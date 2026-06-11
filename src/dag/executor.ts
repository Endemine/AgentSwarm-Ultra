import type { DAGPlan, AgentResult, SwarmConfig, Checkpoint } from "../types.js";
import type { LLMProvider } from "../llm/provider.js";
import type { SwarmServerConfig } from "../config.js";
import { resolveModel } from "../config.js";
import { runAgent } from "../agents/runner.js";
import { verifyOutput } from "../agents/verifier.js";
import { repairWithFeedback } from "../agents/repairer.js";
import { computeExecutionWaves, gatherDependencyContext } from "./scheduler.js";
import { SharedContext } from "../context.js";
import { BudgetTracker } from "../budget.js";
import type { Skill } from "../types.js";

export interface ExecuteDAGOptions {
  plan: DAGPlan;
  swarmConfig: SwarmConfig;
  provider: LLMProvider;
  serverConfig: SwarmServerConfig;
  sharedContext: SharedContext;
  budgetTracker: BudgetTracker;
  roleSkills: Map<string, Skill[]>;
  onCheckpoint?: (cp: Checkpoint, stage: string) => Promise<void>;
}

export interface DAGExecutionResult {
  agentResults: AgentResult[];
  status: "completed" | "partial" | "failed";
}

function log(msg: string): void {
  console.error(`[DAG] ${msg}`);
}

export async function executeDAG(opts: ExecuteDAGOptions): Promise<DAGExecutionResult> {
  const { plan, swarmConfig, provider, serverConfig, sharedContext, budgetTracker, roleSkills } = opts;

  log(`Starting DAG execution: ${plan.nodes.length} nodes, ${plan.edges.length} edges`);
  const waves = computeExecutionWaves(plan.nodes, plan.edges);
  log(`Computed ${waves.length} execution waves`);

  const nodeResults = new Map<string, AgentResult>();
  const completed = new Set<string>();
  const failed = new Set<string>();
  const allResults: AgentResult[] = [];

  const verificationEnabled = swarmConfig.verification?.enabled ?? true;
  const maxRetries = swarmConfig.verification?.maxRetries ?? serverConfig.defaultMaxRetries;
  const strict = swarmConfig.verification?.strict ?? false;

  // Build dependency lookup
  const depsOf = new Map<string, string[]>();
  for (const edge of plan.edges) {
    if (!depsOf.has(edge.to)) depsOf.set(edge.to, []);
    depsOf.get(edge.to)!.push(edge.from);
  }

  for (let waveIndex = 0; waveIndex < waves.length; waveIndex++) {
    const wave = waves[waveIndex];

    // Before executing this wave, check cascading failures:
    // If a node's dependency failed in strict mode, skip it
    const effectiveWave = wave.filter((node) => {
      const deps = depsOf.get(node.id) ?? [];
      const depFailed = deps.some((depId) => failed.has(depId));
      if (depFailed) {
        log(`  ${node.id}: dependency failed in strict mode, skipping`);
        failed.add(node.id);
        return false;
      }
      return true;
    });

    if (effectiveWave.length === 0) {
      log(`Wave ${waveIndex + 1}/${waves.length}: all nodes skipped due to dependency failures`);
      continue;
    }

    log(`Wave ${waveIndex + 1}/${waves.length}: executing ${effectiveWave.length} nodes in parallel`);

    const waveResults = await Promise.allSettled(
      effectiveWave.map(async (node) => {
        if (budgetTracker.isExhausted()) {
          log(`Budget exhausted, skipping node ${node.id}`);
          failed.add(node.id);
          return null;
        }

        const depContext = gatherDependencyContext(node.id, plan.edges, nodeResults);
        const mergedContext = [node.context, depContext, sharedContext.getAllAsString()]
          .filter(Boolean)
          .join("\n\n");

        const skills = roleSkills.get(node.role) ?? [];
        const model = resolveModel(node.role, serverConfig, swarmConfig.model);

        let result = await runAgent({
          nodeId: node.id,
          role: node.role,
          task: node.task,
          context: mergedContext || undefined,
          provider,
          config: serverConfig,
          model,
          skills,
        });

        budgetTracker.trackUsage(result.tokensUsed.input, result.tokensUsed.output, model);
        log(`  ${node.id} (${node.role}): done in ${result.durationMs}ms, ${result.tokensUsed.input + result.tokensUsed.output} tokens`);

        if (verificationEnabled) {
          let verified = await verifyOutput({
            output: result.output,
            task: node.task,
            provider,
            model: serverConfig.modelMapping.verifier ?? serverConfig.defaultModel,
          });
          result.verification = verified;

          // Track verification tokens
          budgetTracker.trackUsage(0, 0, serverConfig.modelMapping.verifier ?? serverConfig.defaultModel);

          let retryCount = 0;

          while (!verified.passed && retryCount < maxRetries) {
            if (budgetTracker.isExhausted()) {
              log(`  ${node.id}: budget exhausted during repair, keeping last result`);
              break;
            }

            retryCount++;
            log(`  ${node.id}: verification failed (score ${verified.score}), repair attempt ${retryCount}/${maxRetries}`);

            try {
              const repaired = await repairWithFeedback({
                originalOutput: result.output,
                issues: verified.issues,
                task: node.task,
                provider,
                model: serverConfig.modelMapping.repairer ?? serverConfig.defaultModel,
              });
              budgetTracker.trackUsage(0, 0, serverConfig.modelMapping.repairer ?? serverConfig.defaultModel);

              result = {
                ...result,
                output: repaired,
                attempts: result.attempts + 1,
              };

              verified = await verifyOutput({
                output: repaired,
                task: node.task,
                provider,
                model: serverConfig.modelMapping.verifier ?? serverConfig.defaultModel,
              });
              budgetTracker.trackUsage(0, 0, serverConfig.modelMapping.verifier ?? serverConfig.defaultModel);

              result.verification = verified;
            } catch (err) {
              log(`  ${node.id}: repair error: ${err}`);
              break;
            }
          }

          if (verified.passed) {
            log(`  ${node.id}: verified ✓ (score ${verified.score})`);
          } else if (strict) {
            log(`  ${node.id}: strict mode - marking as failed`);
            failed.add(node.id);
            return null;
          } else {
            log(`  ${node.id}: verification failed but non-strict mode - keeping result`);
          }
        }

        if (opts.onCheckpoint && swarmConfig.checkpoints) {
          for (const cp of swarmConfig.checkpoints) {
            if (cp.afterNodeId === node.id) {
              await opts.onCheckpoint(cp, `after_${node.id}`);
            }
          }
        }

        return result;
      })
    );

    for (const settled of waveResults) {
      if (settled.status === "fulfilled" && settled.value) {
        const result = settled.value;
        nodeResults.set(result.nodeId, result);
        completed.add(result.nodeId);
        allResults.push(result);
        sharedContext.set(result.nodeId, result.output);
      } else if (settled.status === "rejected") {
        log(`  Wave ${waveIndex + 1}: an agent threw: ${settled.reason}`);
      }
    }

    // After each wave, propagate strict-mode failures:
    // Update the waves for the next iteration based on current failed set
    if (strict) {
      for (let nextWave = waveIndex + 1; nextWave < waves.length; nextWave++) {
        const nextWaveNodes = waves[nextWave];
        const toRemove: string[] = [];
        for (const node of nextWaveNodes) {
          const deps = depsOf.get(node.id) ?? [];
          if (deps.some((depId) => failed.has(depId))) {
            log(`  ${node.id}: cascading failure (dependency failed in strict mode)`);
            failed.add(node.id);
            toRemove.push(node.id);
          }
        }
        // Remove cascaded failures from the next wave
        if (toRemove.length > 0) {
          waves[nextWave] = nextWaveNodes.filter((n) => !toRemove.includes(n.id));
        }
      }
    }
  }

  const totalExpected = plan.nodes.length;
  const totalFinished = completed.size + failed.size;
  const anyFailed = failed.size > 0;

  let status: "completed" | "partial" | "failed" = "completed";
  if (totalFinished < totalExpected) {
    status = "partial";
  } else if (anyFailed && completed.size === 0) {
    status = "failed";
  } else if (anyFailed) {
    status = "partial";
  } else if (budgetTracker.isExhausted()) {
    status = "partial";
  }

  log(`DAG execution finished: ${status} (${completed.size} completed, ${failed.size} failed)`);
  return { agentResults: allResults, status };
}
