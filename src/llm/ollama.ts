import type { ChatParams, ChatResult, LLMProvider } from "./provider.js";
import type { ToolCall } from "../types.js";

const DEFAULT_TIMEOUT_MS = 120000;
const MAX_RETRIES = 2;

let toolCallCounter = 0;

export class OllamaProvider implements LLMProvider {
  private baseURL: string;
  private timeoutMs: number;

  constructor(baseURL: string, timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.baseURL = baseURL.replace(/\/$/, "");
    this.timeoutMs = timeoutMs;
  }

  async chat(params: ChatParams): Promise<ChatResult> {
    const messages = params.messages.map((m) => {
      if (m.role === "tool" && m.toolCallId) {
        return { role: "tool", content: m.content, tool_call_id: m.toolCallId };
      }
      if (m.role === "assistant" && m.toolCalls) {
        return {
          role: "assistant",
          content: m.content || "",
          tool_calls: m.toolCalls.map((tc) => ({
            function: { name: tc.name, arguments: JSON.parse(tc.arguments) },
          })),
        };
      }
      return { role: m.role, content: m.content };
    });

    const body: Record<string, unknown> = {
      model: params.model,
      messages: [{ role: "system", content: params.system }, ...messages],
      stream: false,
      options: {
        temperature: params.temperature ?? 0.3,
        num_predict: params.maxTokens ?? 4096,
      },
    };

    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: {
            type: "object",
            properties: t.inputSchema.properties,
            required: t.inputSchema.required,
          },
        },
      }));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await fetch(`${this.baseURL}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`Ollama API error ${response.status}: ${errText}`);
        }

        const data = (await response.json()) as {
          message?: {
            content?: string;
            tool_calls?: Array<{ function: { name: string; arguments: Record<string, unknown> } }>;
          };
          prompt_eval_count?: number;
          eval_count?: number;
        };

        clearTimeout(timer);

        const msg = data.message;
        const content = msg?.content ?? "";

        const toolCalls: ToolCall[] = [];
        if (msg?.tool_calls) {
          for (const tc of msg.tool_calls) {
            toolCallCounter++;
            toolCalls.push({
              id: `tc_${Date.now()}_${toolCallCounter}`,
              name: tc.function.name,
              arguments: JSON.stringify(tc.function.arguments),
            });
          }
        }

        return {
          content: content.trim(),
          toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
          usage: {
            input: data.prompt_eval_count ?? 0,
            output: data.eval_count ?? 0,
          },
        };
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < MAX_RETRIES && !(err instanceof Error && err.name === "AbortError")) {
          console.error(`[OLLAMA] Attempt ${attempt + 1} failed, retrying: ${lastError.message}`);
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
        clearTimeout(timer);
        throw lastError;
      }
    }

    clearTimeout(timer);
    throw lastError ?? new Error("Ollama request failed after all retries");
  }
}
