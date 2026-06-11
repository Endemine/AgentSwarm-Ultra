// ── DAG Types ──

export interface DAGNode {
  id: string;
  role: string;
  task: string;
  context?: string;
}

export interface DAGEdge {
  from: string;
  to: string;
  dataKey?: string;
}

export interface DAGPlan {
  nodes: DAGNode[];
  edges: DAGEdge[];
}

// ── Agent Types ──

export interface ToolAccess {
  readFile: boolean;
  writeFile: boolean;
  executeShell: boolean;
  webSearch: boolean;
}

export interface AgentConfig {
  role: string;
  model?: string;
  systemPrompt: string;
  tools?: ToolAccess;
  maxTokens?: number;
  temperature?: number;
}

export interface AgentResult {
  nodeId: string;
  role: string;
  task: string;
  output: string;
  tokensUsed: { input: number; output: number };
  durationMs: number;
  attempts: number;
  verification?: VerificationResult;
}

// ── Verification Types ──

export interface Issue {
  severity: "error" | "warning";
  description: string;
  suggestion?: string;
}

export interface VerificationResult {
  passed: boolean;
  score: number;
  issues: Issue[];
}

// ── Checkpoint Types ──

export interface Checkpoint {
  id: string;
  label: string;
  afterNodeId?: string;
  beforeNodeId?: string;
}

export interface PendingCheckpoint {
  id: string;
  label: string;
  stage: string;
  timestamp: string;
  runId: string;
}

// ── Budget Types ──

export interface BudgetConfig {
  maxTotalTokens?: number;
  maxCostEstimate?: number;
  warningThresholdPct: number;
}

export interface BudgetReport {
  usedTokens: number;
  estimatedCost: number;
  isExhausted: boolean;
  isWarning: boolean;
}

// ── Memory Types ──

export interface Memory {
  id: string;
  agentRole: string;
  project: string;
  key: string;
  value: string;
  createdAt: string;
  updatedAt: string;
}

export interface RunRecord {
  runId: string;
  task: string;
  status: string;
  resultSummary: string;
  tokensUsed: number;
  createdAt: string;
  completedAt: string | null;
}

// ── Skill Types ──

export interface Skill {
  name: string;
  description: string;
  agentRole: string;
  systemPromptAddition: string;
  formatSpec?: object;
}

// ── Swarm Types ──

export interface SwarmConfig {
  budget?: BudgetConfig;
  verification?: {
    enabled: boolean;
    strict: boolean;
    maxRetries: number;
  };
  checkpoints?: Checkpoint[];
  agentFilter?: string[];
  project?: string;
  model?: string;
}

export interface SwarmResult {
  runId: string;
  status: "completed" | "partial" | "failed";
  output: string;
  agentResults: AgentResult[];
  budgetReport: BudgetReport;
  checkpoints?: PendingCheckpoint[];
}

// ── LLM Types ──

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolCalls?: ToolCall[];
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}
