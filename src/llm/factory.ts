import type { LLMProvider } from "./provider.js";
import type { SwarmServerConfig } from "../config.js";
import { createAnthropicProvider } from "./anthropic.js";
import { createOpenAIProvider } from "./openai.js";
import { OllamaProvider } from "./ollama.js";

const DEFAULT_PROVIDER = "ollama";

let cachedProviders: Map<string, LLMProvider> = new Map();

export function getProvider(
  model: string,
  config: SwarmServerConfig
): LLMProvider {
  const providerKey = resolveProviderKey(model, config);
  const cached = cachedProviders.get(providerKey);
  if (cached) return cached;

  const provider = createProvider(providerKey, config);
  cachedProviders.set(providerKey, provider);
  return provider;
}

export function clearProviderCache(): void {
  cachedProviders.clear();
}

function resolveProviderKey(model: string, config: SwarmServerConfig): string {
  if (model.startsWith("claude-") && config.providers.anthropic) {
    return "anthropic";
  }
  if (
    (model.startsWith("gpt-") ||
      model.startsWith("o1-") ||
      model.startsWith("o3-") ||
      model.startsWith("o4-") ||
      model.startsWith("deepseek-")) &&
    config.providers.openai
  ) {
    return "openai";
  }
  if (config.providers.openai) return "openai"; // fallback to OpenAI for unknown remote models
  if (config.providers.anthropic) return "anthropic";
  return "ollama";
}

function createProvider(
  providerKey: string,
  config: SwarmServerConfig
): LLMProvider {
  switch (providerKey) {
    case "anthropic": {
      const env = config.providers.anthropic?.apiKeyEnv ?? "ANTHROPIC_API_KEY";
      return createAnthropicProvider(env);
    }
    case "openai": {
      const env = config.providers.openai?.apiKeyEnv ?? "OPENAI_API_KEY";
      const baseURL = config.providers.openai?.baseURL;
      return createOpenAIProvider(env, baseURL);
    }
    case "ollama": {
      const baseURL = config.providers.ollama?.baseURL ?? "http://localhost:11434";
      return new OllamaProvider(baseURL);
    }
    default:
      throw new Error(`Unknown provider: ${providerKey}`);
  }
}

export { AnthropicProvider, createAnthropicProvider } from "./anthropic.js";
export { OpenAIProvider, createOpenAIProvider } from "./openai.js";
export { OllamaProvider } from "./ollama.js";
