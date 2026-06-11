import type { AgentResult, Skill } from "../types.js";
import type { LLMProvider, ChatParams } from "../llm/provider.js";
import { getAgentPrompt, loadAgentTemplates, type SwarmServerConfig } from "../config.js";

export interface RunAgentOptions {
  nodeId: string;
  role: string;
  task: string;
  context?: string;
  provider: LLMProvider;
  config: SwarmServerConfig;
  model?: string;
  skills?: Skill[];
}

function injectSkills(prompt: string, skills?: Skill[]): string {
  if (!skills || skills.length === 0) return prompt;
  const additions = skills.map((s) => s.systemPromptAddition).join("\n\n");
  return `${prompt}\n\n## Additional Instructions from Learned Skills\n${additions}`;
}

export async function runAgent(opts: RunAgentOptions): Promise<AgentResult> {
  const startTime = Date.now();
  const templates = loadAgentTemplates();
  const basePrompt = getAgentPrompt(opts.role, templates);
  const systemPrompt = injectSkills(basePrompt, opts.skills);

  const template = templates[opts.role];
  const temperature = template?.temperature ?? 0.2;

  let userContent = `Task: ${opts.task}`;
  if (opts.context) {
    userContent = `Context:\n${opts.context}\n\n${userContent}`;
  }

  const chatParams: ChatParams = {
    model: opts.model ?? opts.config.modelMapping[opts.role] ?? opts.config.defaultModel,
    system: systemPrompt,
    messages: [{ role: "user", content: userContent }],
    maxTokens: template?.maxTokens ?? 8192,
    temperature,
  };

  const result = await withTimeout(
    opts.provider.chat(chatParams),
    opts.config.timeoutPerAgentMs,
    `Agent ${opts.role} (${opts.nodeId})`
  );

  const durationMs = Date.now() - startTime;

  return {
    nodeId: opts.nodeId,
    role: opts.role,
    task: opts.task,
    output: result.content,
    tokensUsed: result.usage,
    durationMs,
    attempts: 1,
  };
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  if (timeoutMs <= 0) return promise;

  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error(`Timeout: ${label} exceeded ${timeoutMs}ms`)), timeoutMs)
  );

  return Promise.race([promise, timeout]);
}
