# Swarm MCP

Multi-agent swarm orchestration as an MCP server. Plan tasks into DAGs, execute agents in parallel with automatic verification loops, self-healing recovery, and persistent memory.

## Quick Start

```powershell
# 1. Clone & enter
git clone <repo-url> swarm-mcp
cd swarm-mcp

# 2. Run setup
./setup.ps1 -ApiKey "sk-ant-..."

# 3. Add to your MCP client config (snippet printed by setup)
```

## Manual Setup

```powershell
npm install
npm run build
# Set ANTHROPIC_API_KEY
$env:ANTHROPIC_API_KEY = "sk-ant-..."
```

Add to `opencode.json` or `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "swarm": {
      "command": "node",
      "args": ["<path>/swarm-mcp/dist/index.js"],
      "env": {
        "ANTHROPIC_API_KEY": "sk-ant-..."
      }
    }
  }
}
```

## Providers

| Provider | Env Variable | Auto-detected |
|---|---|---|
| Anthropic (Claude) | `ANTHROPIC_API_KEY` | Models starting with `claude-` |
| OpenAI (GPT) | `OPENAI_API_KEY` | Models starting with `gpt-`, `o1-`, `o3-`, `o4-` |
| Ollama (local) | — | Everything else (default fallback) |

Default Ollama URL: `http://localhost:11434` (edit in `swarm-config.json`).

## Tools

### `run_swarm` — Main tool

Runs full pipeline: plan → DAG execution → verify/repair → synthesize.

```
run_swarm({
  task: "Build a REST API with Express + TypeScript + tests",
  project: "my-api",
  verification: { enabled: true, strict: false, maxRetries: 2 },
  budget: { maxTotalTokens: 500000 },
  checkpoints: [{ id: "review", label: "Review API design", afterNodeId: "design" }]
})
```

### `run_agents` — Direct execution (no planning)

```
run_agents({
  agents: [
    { role: "coder", task: "Implement auth middleware" },
    { role: "writer", task: "Document the API" }
  ]
})
```

### Other tools

| Tool | Purpose |
|---|---|
| `swarm_status` | Check pending checkpoints, recent runs, token usage |
| `approve_checkpoint` | Approve/reject a human-in-the-loop gate |
| `list_skills` | List learned agent skills |
| `create_skill` | Extract reusable skill from reference content |

## Agent Roles

| Role | Purpose | Model (default) |
|---|---|---|
| `planner` | Task decomposition into DAG | sonnet |
| `architect` | System design, API contracts | sonnet |
| `coder` | Write implementation code | sonnet |
| `reviewer` | Code review, bug detection | sonnet |
| `verifier` | Quality verification | sonnet |
| `repairer` | Auto-fix on verification failure | sonnet |
| `synthesizer` | Merge results into final output | haiku |
| `researcher` | Information gathering | haiku |
| `writer` | Documentation, reports | haiku |

Customize models in `swarm-config.json` → `modelMapping`.

## Configuration

Edit `swarm-config.json`:

```jsonc
{
  "defaultModel": "claude-haiku-4-5-20251001",
  "modelMapping": {
    "coder": "claude-sonnet-4-20250514",
    "planner": "claude-sonnet-4-20250514"
  },
  "maxParallelAgents": 5,
  "timeoutPerAgentMs": 120000,
  "budget": {
    "maxTotalTokens": 1000000,
    "warningThresholdPct": 80
  }
}
```

## Architecture

```
Host LLM → MCP Tool call → run_swarm(task)
  ├─ Planner Agent → DAG { nodes, edges }
  ├─ Wave 1: [architect:design]
  ├─ Wave 2: [coder:impl, coder:tests, writer:docs]  ← parallel
  │   └─ Verify → ❌ → Repair → Re-verify → ✅
  ├─ Wave 3: [reviewer:review]
  └─ Synthesizer → final output
```

Features:
- **DAG execution** with dependency resolution and cascading failure
- **Verify-repair loop** — auto-detects issues, fixes, re-verifies
- **Self-healing** — timeout → different model → task decomposition → escalation
- **Human-in-the-loop** — checkpoint gates for approval mid-swarm
- **Persistent memory** — SQLite-backed, agents learn across sessions
- **Skills** — extract reusable patterns from reference content
- **Budget tracking** — token counting with cost estimates and warning thresholds
- **Multi-provider** — Anthropic, OpenAI, Ollama with auto-routing

## Project Structure

```
swarm-mcp/
├── src/
│   ├── index.ts              MCP server entry (stdio transport)
│   ├── tools.ts              6 MCP tools + handlers
│   ├── orchestrator.ts       Core swarm logic
│   ├── dag/                  DAG planner, scheduler, executor
│   ├── agents/               Agent runner, verifier, repairer
│   ├── llm/                  Anthropic, OpenAI, Ollama providers
│   ├── memory/               SQLite store, skill manager
│   ├── budget.ts             Token/cost tracker
│   ├── recovery.ts           Self-healing strategies
│   ├── checkpoint.ts         Human-in-the-loop gates
│   └── context.ts            Shared context per run
├── templates/agents.json     Agent role definitions
├── swarm-config.json         User configuration
├── setup.ps1                 One-command setup script
└── README.md
```

## Requirements

- Node.js >= 18
- At least one LLM provider (Anthropic, OpenAI, or Ollama)
