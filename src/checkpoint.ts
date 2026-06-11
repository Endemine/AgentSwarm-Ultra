import type { Checkpoint, PendingCheckpoint } from "./types.js";

interface CheckpointEntry {
  pending: PendingCheckpoint;
  resolver: (value: { approved: boolean; feedback?: string }) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class CheckpointManager {
  private entries: Map<string, CheckpointEntry> = new Map();

  createCheckpoint(runId: string, cp: Checkpoint, stage: string): PendingCheckpoint {
    const pending: PendingCheckpoint = {
      id: cp.id,
      label: cp.label,
      stage,
      timestamp: new Date().toISOString(),
      runId,
    };

    return pending;
  }

  async waitForApproval(
    runId: string,
    checkpointId: string,
    timeoutMs: number,
    pending: PendingCheckpoint
  ): Promise<{ approved: boolean; feedback?: string }> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.entries.delete(checkpointId);
        console.error(`[CHECKPOINT] ${checkpointId}: timeout after ${timeoutMs}ms, auto-approving`);
        resolve({ approved: true, feedback: "Auto-approved due to timeout" });
      }, timeoutMs);

      this.entries.set(checkpointId, {
        pending,
        resolver: resolve,
        timer,
      });
    });
  }

  approve(checkpointId: string, approved: boolean, feedback?: string): boolean {
    const entry = this.entries.get(checkpointId);
    if (!entry) return false;

    clearTimeout(entry.timer);
    this.entries.delete(checkpointId);
    entry.resolver({ approved, feedback });
    return true;
  }

  getPending(runId?: string): PendingCheckpoint[] {
    const all = Array.from(this.entries.values()).map((e) => e.pending);
    if (runId) return all.filter((cp) => cp.runId === runId);
    return all;
  }

  clearRun(runId: string): void {
    for (const [id, entry] of this.entries) {
      if (entry.pending.runId === runId) {
        clearTimeout(entry.timer);
        this.entries.delete(id);
      }
    }
  }
}
