import type { DAGPlan } from "../types.js";
import type { LLMProvider } from "../llm/provider.js";
import { loadAgentTemplates, getAgentPrompt, type SwarmServerConfig } from "../config.js";
import { detectCycles } from "./scheduler.js";

function parsePlanJSON(raw: string): DAGPlan {
  const cleaned = raw
    .replace(/```(?:json)?\s*/gi, "")
    .replace(/```/g, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`Planner returned invalid JSON: ${raw.slice(0, 500)}`);
  }

  const obj = parsed as Record<string, unknown>;
  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const rawEdges = Array.isArray(obj.edges) ? obj.edges : [];

  const nodes = rawNodes.map((n: Record<string, unknown>, i: number) => ({
    id: String(n.id ?? `node_${i}`),
    role: String(n.role ?? "coder"),
    task: String(n.task ?? ""),
    context: n.context ? String(n.context) : undefined,
  }));

  const edges = rawEdges.map((e: Record<string, unknown>) => ({
    from: String(e.from),
    to: String(e.to),
    dataKey: e.dataKey ? String(e.dataKey) : undefined,
  }));

  return { nodes, edges };
}

export async function planTask(
  task: string,
  agentFilter: string[] | undefined,
  sharedContext: Record<string, string>,
  provider: LLMProvider,
  config: SwarmServerConfig
): Promise<DAGPlan> {
  const templates = loadAgentTemplates();
  const systemPrompt = getAgentPrompt("planner", templates);

  const availableRoles = agentFilter && agentFilter.length > 0
    ? agentFilter.join(", ")
    : Object.keys(templates).join(", ");

  let userContent = `Available agent roles: ${availableRoles}\n\nTask to decompose: ${task}`;

  if (Object.keys(sharedContext).length > 0) {
    userContent += `\n\nAdditional context:\n${JSON.stringify(sharedContext, null, 2)}`;
  }

  const result = await provider.chat({
    model: config.modelMapping.planner ?? config.defaultModel,
    system: systemPrompt,
    messages: [{ role: "user", content: userContent }],
    maxTokens: 4096,
    temperature: 0.2,
  });

  let plan: DAGPlan;
  try {
    plan = parsePlanJSON(result.content);
  } catch (err) {
    console.error(`[PLANNER] Parse error: ${err}. Raw output: ${result.content.slice(0, 500)}`);
    // Fallback: single-node plan with the original task
    plan = {
      nodes: [{ id: "fallback", role: "coder", task }],
      edges: [],
    };
  }

  // Validate nodes
  if (plan.nodes.length === 0) {
    plan.nodes = [{ id: "fallback", role: "coder", task }];
  }

  // Validate edges – remove edges referencing non-existent nodes
  const nodeIds = new Set(plan.nodes.map((n) => n.id));
  plan.edges = plan.edges.filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to));

  // Detect cycles – if found, flatten edges to break cycles
  const cycles = detectCycles(plan.nodes, plan.edges);
  if (cycles) {
    console.error(`[PLANNER] Cycles detected: ${JSON.stringify(cycles)}. Removing all edges to break cycles.`);
    plan.edges = [];
  }

  return plan;
}
