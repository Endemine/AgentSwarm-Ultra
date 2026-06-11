export class SharedContext {
  private data: Map<string, string> = new Map();

  set(key: string, value: string): void {
    this.data.set(key, value);
  }

  get(key: string): string | undefined {
    return this.data.get(key);
  }

  getAll(): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [k, v] of this.data) {
      result[k] = v;
    }
    return result;
  }

  getAllAsString(): string {
    const entries = Array.from(this.data.entries());
    if (entries.length === 0) return "";
    return entries.map(([k, v]) => `[${k}]:\n${v}`).join("\n\n");
  }

  merge(other: Record<string, string>): void {
    for (const [k, v] of Object.entries(other)) {
      this.data.set(k, v);
    }
  }

  clear(): void {
    this.data.clear();
  }
}
