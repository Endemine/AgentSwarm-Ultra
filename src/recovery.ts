import type { AgentResult, DAGNode } from "./types.js";
import type { LLMProvider } from "./llm/provider.js";
import type { SwarmServerConfig } from "./config.js";
import { runAgent } from "./agents/runner.js";

export interface RecoveryAttempt {
  result?: AgentResult;
  escalated: boolean;
}

function selectStrategy(attempt: number): string {
  if (attempt >= 3) return "escalate";
  switch (attempt) {
    case 1: return "retry_lower_temp";
    case 2: return "retry_different_model";
    default: return "escalate";
  }
}

export async function attemptRecovery(opts: {
  failedResult: AgentResult;
  node: DAGNode;
  attempt: number;
  provider: LLMProvider;
  config: SwarmServerConfig;
}): Promise<RecoveryAttempt> {
  const { failedResult, node, attempt, provider, config } = opts;
  const strategy = selectStrategy(attempt);

  console.error(`[RECOVERY] Node ${node.id}: attempt ${attempt}, strategy: ${strategy}`);

  if (strategy === "escalate") {
    return { escalated: true };
  }

  try {
    let model = config.modelMapping[node.role] ?? config.defaultModel;

    if (strategy === "retry_different_model") {
      model = config.modelMapping.synthesizer ?? config.defaultModel;
    }

    let task = node.task;
    if (strategy === "decompose") {
      task = `Previous attempt failed. Break this into smaller steps and solve step by step: ${node.task}`;
    }

    const result = await runAgent({
      nodeId: node.id,
      role: node.role,
      task,
      context: node.context,
      provider,
      config,
      model,
    });

    return {
      result: {
        ...result,
        attempts: failedResult.attempts + 1,
      },
      escalated: false,
    };
  } catch (err) {
    console.error(`[RECOVERY] Node ${node.id}: recovery attempt ${attempt} failed: ${err}`);
    return attemptRecovery({ ...opts, attempt: attempt + 1 });
  }
}
