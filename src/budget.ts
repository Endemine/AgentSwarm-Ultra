import type { BudgetConfig, BudgetReport } from "./types.js";

const PRICING: Record<string, { input: number; output: number }> = {
  "claude-sonnet-4-20250514": { input: 3.0, output: 15.0 },
  "claude-haiku-4-5-20251001": { input: 0.8, output: 4.0 },
  "claude-opus-4-20250514": { input: 15.0, output: 75.0 },
  "gpt-4o": { input: 2.5, output: 10.0 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4.1": { input: 2.0, output: 8.0 },
  "gpt-5": { input: 2.5, output: 15.0 },
  "gpt-5.4": { input: 2.5, output: 15.0 },
  "deepseek-chat": { input: 0.27, output: 1.10 },
  "deepseek-reasoner": { input: 0.55, output: 2.19 },
  default: { input: 0.5, output: 2.0 },
};

export class BudgetTracker {
  private config: BudgetConfig;
  private totalInputTokens = 0;
  private totalOutputTokens = 0;
  private totalCost = 0;

  constructor(config: BudgetConfig) {
    this.config = config;
  }

  trackUsage(inputTokens: number, outputTokens: number, model: string): void {
    this.totalInputTokens += inputTokens;
    this.totalOutputTokens += outputTokens;

    const pricing = PRICING[model] ?? PRICING.default ?? { input: 0.5, output: 2.0 };
    const costInput = (inputTokens / 1_000_000) * pricing.input;
    const costOutput = (outputTokens / 1_000_000) * pricing.output;
    this.totalCost += costInput + costOutput;
  }

  get totalTokens(): number {
    return this.totalInputTokens + this.totalOutputTokens;
  }

  isExhausted(): boolean {
    if (this.config.maxTotalTokens !== undefined && this.totalTokens >= this.config.maxTotalTokens) {
      return true;
    }
    if (this.config.maxCostEstimate !== undefined && this.totalCost >= this.config.maxCostEstimate) {
      return true;
    }
    return false;
  }

  isWarning(): boolean {
    if (this.config.maxTotalTokens !== undefined) {
      const pct = (this.totalTokens / this.config.maxTotalTokens) * 100;
      if (pct >= this.config.warningThresholdPct) return true;
    }
    if (this.config.maxCostEstimate !== undefined) {
      const pct = (this.totalCost / this.config.maxCostEstimate) * 100;
      if (pct >= this.config.warningThresholdPct) return true;
    }
    return false;
  }

  remainingTokens(): number {
    if (this.config.maxTotalTokens !== undefined) {
      return Math.max(0, this.config.maxTotalTokens - this.totalTokens);
    }
    return Number.POSITIVE_INFINITY;
  }

  getReport(): BudgetReport {
    return {
      usedTokens: this.totalTokens,
      estimatedCost: Math.round(this.totalCost * 10000) / 10000,
      isExhausted: this.isExhausted(),
      isWarning: this.isWarning(),
    };
  }
}
