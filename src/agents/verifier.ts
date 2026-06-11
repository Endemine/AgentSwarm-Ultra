import type { VerificationResult, Issue } from "../types.js";
import type { LLMProvider } from "../llm/provider.js";
import { loadAgentTemplates, getAgentPrompt } from "../config.js";

function parseVerificationJSON(raw: string): VerificationResult {
  try {
    const cleaned = raw
      .replace(/```(?:json)?\s*/g, "")
      .replace(/```/g, "")
      .trim();
    const parsed = JSON.parse(cleaned);
    return {
      passed: !!parsed.passed,
      score: typeof parsed.score === "number" ? parsed.score : 50,
      issues: Array.isArray(parsed.issues)
        ? parsed.issues.map((i: Record<string, unknown>) => ({
            severity: (i.severity === "error" ? "error" : "warning") as "error" | "warning",
            description: String(i.description ?? ""),
            suggestion: i.suggestion ? String(i.suggestion) : undefined,
          }))
        : [],
    };
  } catch {
    return {
      passed: !raw.toLowerCase().includes("fail"),
      score: 50,
      issues: [
        {
          severity: "warning",
          description: "Could not parse verifier output as JSON. Manual review recommended.",
        },
      ],
    };
  }
}

export async function verifyOutput(opts: {
  output: string;
  task: string;
  provider: LLMProvider;
  model?: string;
}): Promise<VerificationResult> {
  const templates = loadAgentTemplates();
  const systemPrompt = getAgentPrompt("verifier", templates);

  const userContent = `Original Task:\n${opts.task}\n\nAgent Output to Verify:\n${opts.output}\n\nEvaluate the output. Return ONLY valid JSON.`;

  const result = await opts.provider.chat({
    model: opts.model ?? "claude-haiku-4-5-20251001",
    system: systemPrompt,
    messages: [{ role: "user", content: userContent }],
    maxTokens: 2048,
    temperature: 0.1,
  });

  return parseVerificationJSON(result.content);
}
