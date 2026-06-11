import type { ChatMessage, ToolDef, ToolCall } from "../types.js";

export interface ChatParams {
  model: string;
  system: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  tools?: ToolDef[];
}

export interface ChatResult {
  content: string;
  toolCalls?: ToolCall[];
  usage: { input: number; output: number };
}

export interface LLMProvider {
  chat(params: ChatParams): Promise<ChatResult>;
}
