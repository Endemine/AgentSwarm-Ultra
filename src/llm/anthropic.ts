import Anthropic from "@anthropic-ai/sdk";
import type { ChatParams, ChatResult, LLMProvider } from "./provider.js";
import type { ToolDef, ToolCall, ChatMessage } from "../types.js";

function anthropicToolDef(t: ToolDef): Anthropic.Tool {
  return {
    name: t.name,
    description: t.description,
    input_schema: {
      type: "object" as const,
      properties: (t.inputSchema.properties as Record<string, unknown>) ?? {},
      required: t.inputSchema.required,
    },
  };
}

export class AnthropicProvider implements LLMProvider {
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({
      apiKey,
      maxRetries: 2,
    });
  }

  async chat(params: ChatParams): Promise<ChatResult> {
    const messages: Anthropic.MessageParam[] = [];
    const systemBlocks: Anthropic.TextBlockParam[] = [];

    if (params.system) {
      systemBlocks.push({ type: "text", text: params.system });
    }

    for (const msg of params.messages) {
      if (msg.role === "tool" && msg.toolCallId) {
        // Tool result message → append as tool_result block to last user message
        const toolResultBlock: Anthropic.ToolResultBlockParam = {
          type: "tool_result",
          tool_use_id: msg.toolCallId,
          content: msg.content,
        };
        // According to Anthropic API, tool results must be in a user message
        // If the last message is already a user message, add to it
        const last = messages[messages.length - 1];
        if (last && last.role === "user") {
          if (typeof last.content === "string") {
            messages[messages.length - 1] = {
              role: "user",
              content: [{ type: "text", text: last.content }, toolResultBlock],
            };
          } else if (Array.isArray(last.content)) {
            last.content.push(toolResultBlock);
          } else {
            messages.push({ role: "user", content: [toolResultBlock] });
          }
        } else {
          messages.push({ role: "user", content: [toolResultBlock] });
        }
      } else if (msg.role === "assistant" && msg.toolCalls) {
        // Assistant message with tool calls
        const contentBlocks: Anthropic.ContentBlockParam[] = [];
        if (msg.content) {
          contentBlocks.push({ type: "text", text: msg.content });
        }
        for (const tc of msg.toolCalls) {
          contentBlocks.push({
            type: "tool_use",
            id: tc.id,
            name: tc.name,
            input: JSON.parse(tc.arguments),
          });
        }
        messages.push({ role: "assistant", content: contentBlocks });
      } else if (msg.role === "user") {
        messages.push({ role: "user", content: msg.content });
      } else if (msg.role === "assistant") {
        messages.push({ role: "assistant", content: msg.content });
      }
      // system messages in history are ignored (only params.system is used)
    }

    const tools = params.tools?.map(anthropicToolDef);

    const response = await this.client.messages.create({
      model: params.model,
      max_tokens: params.maxTokens ?? 4096,
      temperature: params.temperature ?? 0.3,
      system: systemBlocks,
      messages,
      tools,
    });

    let content = "";
    const toolCalls: ToolCall[] = [];

    for (const block of response.content) {
      if (block.type === "text") {
        content += block.text;
      } else if (block.type === "tool_use") {
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: JSON.stringify(block.input),
        });
      }
    }

    return {
      content: content.trim(),
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      usage: {
        input: response.usage.input_tokens,
        output: response.usage.output_tokens,
      },
    };
  }
}

export function createAnthropicProvider(apiKeyEnv: string): AnthropicProvider {
  const key = process.env[apiKeyEnv];
  if (!key) {
    throw new Error(
      `Anthropic API key not found. Set the ${apiKeyEnv} environment variable.`
    );
  }
  return new AnthropicProvider(key);
}
