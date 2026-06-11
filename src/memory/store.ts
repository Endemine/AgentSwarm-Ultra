import Database from "better-sqlite3";
import type { Memory, AgentResult, RunRecord, SwarmConfig } from "../types.js";

export class MemoryStore {
  private db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.initialize();
  }

  private initialize(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_memory (
        id TEXT PRIMARY KEY,
        agent_role TEXT NOT NULL,
        project TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_memory_project_role
        ON agent_memory(project, agent_role);

      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        project TEXT NOT NULL DEFAULT 'default',
        task TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running',
        result_summary TEXT DEFAULT '',
        tokens_used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        completed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS agent_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        role TEXT NOT NULL,
        task TEXT NOT NULL,
        output TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 1,
        passed_verification INTEGER,
        score INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (run_id) REFERENCES runs(run_id)
      );
    `);
  }

  // ── Agent Memory ──

  remember(agentRole: string, project: string, key: string, value: string): void {
    const id = `${project}_${agentRole}_${key}`;
    const existing = this.db
      .prepare("SELECT id FROM agent_memory WHERE project = ? AND agent_role = ? AND key = ?")
      .get(project, agentRole, key);

    if (existing) {
      this.db
        .prepare("UPDATE agent_memory SET value = ?, updated_at = datetime('now') WHERE id = ?")
        .run(value, id);
    } else {
      this.db
        .prepare(
          "INSERT INTO agent_memory (id, agent_role, project, key, value) VALUES (?, ?, ?, ?, ?)"
        )
        .run(id, agentRole, project, key, value);
    }
  }

  recall(agentRole: string, project: string, key: string): string | undefined {
    const row = this.db
      .prepare("SELECT value FROM agent_memory WHERE project = ? AND agent_role = ? AND key = ? ORDER BY updated_at DESC LIMIT 1")
      .get(project, agentRole, key) as { value: string } | undefined;
    return row?.value;
  }

  recallAll(project: string): Memory[] {
    const rows = this.db
      .prepare("SELECT id, agent_role as agentRole, project, key, value, created_at as createdAt, updated_at as updatedAt FROM agent_memory WHERE project = ? ORDER BY agent_role, key")
      .all(project) as Memory[];
    return rows;
  }

  getMemoriesForRole(project: string, agentRole: string): Memory[] {
    const rows = this.db
      .prepare("SELECT id, agent_role as agentRole, project, key, value, created_at as createdAt, updated_at as updatedAt FROM agent_memory WHERE project = ? AND agent_role = ?")
      .all(project, agentRole) as Memory[];
    return rows;
  }

  // ── Runs ──

  createRun(task: string, project = "default"): string {
    const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.db
      .prepare("INSERT INTO runs (run_id, project, task) VALUES (?, ?, ?)")
      .run(runId, project, task);
    return runId;
  }

  completeRun(runId: string, status: string, resultSummary: string, tokensUsed: number): void {
    this.db
      .prepare(
        "UPDATE runs SET status = ?, result_summary = ?, tokens_used = ?, completed_at = datetime('now') WHERE run_id = ?"
      )
      .run(status, resultSummary, tokensUsed, runId);
  }

  getRun(runId: string): RunRecord | undefined {
    const row = this.db
      .prepare("SELECT run_id as runId, project, task, status, result_summary as resultSummary, tokens_used as tokensUsed, created_at as createdAt, completed_at as completedAt FROM runs WHERE run_id = ?")
      .get(runId) as RunRecord | undefined;
    return row;
  }

  listRuns(limit = 20): RunRecord[] {
    const rows = this.db
      .prepare("SELECT run_id as runId, project, task, status, result_summary as resultSummary, tokens_used as tokensUsed, created_at as createdAt, completed_at as completedAt FROM runs ORDER BY created_at DESC LIMIT ?")
      .all(limit) as RunRecord[];
    return rows;
  }

  // ── Agent Results ──

  saveAgentResult(runId: string, result: AgentResult): void {
    this.db
      .prepare(
        `INSERT INTO agent_results (run_id, node_id, role, task, output, input_tokens, output_tokens, duration_ms, attempts, passed_verification, score)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        runId,
        result.nodeId,
        result.role,
        result.task,
        result.output,
        result.tokensUsed.input,
        result.tokensUsed.output,
        result.durationMs,
        result.attempts,
        result.verification?.passed ? 1 : 0,
        result.verification?.score ?? null
      );
  }

  getAgentResults(runId: string): AgentResult[] {
    const rows = this.db
      .prepare("SELECT * FROM agent_results WHERE run_id = ? ORDER BY id")
      .all(runId) as Array<{
        node_id: string; role: string; task: string; output: string;
        input_tokens: number; output_tokens: number; duration_ms: number;
        attempts: number; passed_verification: number | null; score: number | null;
      }>;

    return rows.map((r) => ({
      nodeId: r.node_id,
      role: r.role,
      task: r.task,
      output: r.output,
      tokensUsed: { input: r.input_tokens, output: r.output_tokens },
      durationMs: r.duration_ms,
      attempts: r.attempts,
      verification: r.passed_verification !== null
        ? { passed: r.passed_verification === 1, score: r.score ?? 50, issues: [] }
        : undefined,
    }));
  }

  // ── Auto-Learn ──

  async learnFromRun(runId: string): Promise<void> {
    const results = this.getAgentResults(runId);
    const run = this.getRun(runId);
    if (!run) return;

    const project = (run as unknown as Record<string, unknown>).project as string ?? "default";

    for (const result of results) {
      if (result.verification?.passed && result.attempts > 1) {
        // The agent needed repair but eventually passed – learn the pattern
        const existing = this.recall(result.role, project, "common_mistakes");
        const newMistake = `Task: ${result.task.slice(0, 200)} – originally failed, fixed in ${result.attempts} attempts`;
        const value = existing ? `${existing}\n- ${newMistake}` : `- ${newMistake}`;
        this.remember(result.role, project, "common_mistakes", value);
      }

      if (result.verification?.passed && result.verification.score >= 90) {
        // High-quality output – remember the approach
        const key = `success_pattern_${result.role}`;
        const existing = this.recall(result.role, project, key);
        const snippet = result.output.slice(0, 300);
        const value = existing
          ? `${existing}\n\n## Another successful pattern\n${snippet}`
          : snippet;
        this.remember(result.role, project, key, value);
      }
    }
  }

  close(): void {
    this.db.close();
  }
}
