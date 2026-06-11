import OpenAI from "openai";
import type { ChatParams, ChatResult, LLMProvider } from "./provider.js";
import type { ToolDef, ToolCall } from "../types.js";

function openaiToolDef(t: ToolDef): OpenAI.Chat.Completions.ChatCompletionTool {
  return {
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: "object",
        properties: t.inputSchema.properties,
        required: t.inputSchema.required,
      } as Record<string, unknown>,
    },
  };
}

export class OpenAIProvider implements LLMProvider {
  private client: OpenAI;

  constructor(apiKey: string, baseURL?: string) {
    this.client = new OpenAI({
      apiKey,
      baseURL,
      maxRetries: 2,
    });
  }

  async chat(params: ChatParams): Promise<ChatResult> {
    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: params.system },
    ];

    for (const msg of params.messages) {
      if (msg.role === "tool") {
        if (msg.toolCallId) {
          messages.push({
            role: "tool",
            content: msg.content,
            tool_call_id: msg.toolCallId,
          });
        }
        // Skip tool messages without toolCallId
      } else if (msg.role === "assistant" && msg.toolCalls) {
        messages.push({
          role: "assistant",
          content: msg.content || null,
          tool_calls: msg.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function" as const,
            function: {
              name: tc.name,
              arguments: tc.arguments,
            },
          })),
        });
      } else if (msg.role === "user" || msg.role === "assistant") {
        messages.push({
          role: msg.role as "user" | "assistant",
          content: msg.content,
        });
      }
    }

    const tools = params.tools?.map(openaiToolDef);

    const response = await this.client.chat.completions.create({
      model: params.model,
      messages,
      max_tokens: params.maxTokens ?? 4096,
      temperature: params.temperature ?? 0.3,
      tools,
    });

    const choice = response.choices[0];
    const message = choice?.message;

    let content = message?.content ?? "";
    const toolCalls: ToolCall[] = [];

    if (message?.tool_calls) {
      for (const tc of message.tool_calls) {
        toolCalls.push({
          id: tc.id,
          name: tc.function.name,
          arguments: tc.function.arguments,
        });
      }
    }

    return {
      content: content.trim(),
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      usage: {
        input: response.usage?.prompt_tokens ?? 0,
        output: response.usage?.completion_tokens ?? 0,
      },
    };
  }
}

export function createOpenAIProvider(apiKeyEnv: string, baseURL?: string): OpenAIProvider {
  const key = process.env[apiKeyEnv];
  if (!key) {
    throw new Error(
      `OpenAI API key not found. Set the ${apiKeyEnv} environment variable.`
    );
  }
  return new OpenAIProvider(key, baseURL);
}
