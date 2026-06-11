import type { Issue } from "../types.js";
import type { LLMProvider } from "../llm/provider.js";
import { loadAgentTemplates, getAgentPrompt } from "../config.js";

export async function repairWithFeedback(opts: {
  originalOutput: string;
  issues: Issue[];
  task: string;
  provider: LLMProvider;
  model?: string;
}): Promise<string> {
  const templates = loadAgentTemplates();
  const systemPrompt = getAgentPrompt("repairer", templates);

  const issuesText = opts.issues
    .map(
      (i, idx) =>
        `[${i.severity.toUpperCase()}] ${i.description}${i.suggestion ? `\n  Fix: ${i.suggestion}` : ""}`
    )
    .join("\n\n");

  const userContent = `Original Task:\n${opts.task}\n\nOriginal Output:\n${opts.originalOutput}\n\nIssues Found:\n${issuesText}\n\nProduce the complete, fixed output. Keep all correct parts unchanged.`;

  const result = await opts.provider.chat({
    model: opts.model ?? "claude-sonnet-4-20250514",
    system: systemPrompt,
    messages: [{ role: "user", content: userContent }],
    maxTokens: 8192,
    temperature: 0.2,
  });

  return result.content;
}
