import type { DAGNode, DAGEdge } from "../types.js";

/**
 * Computes execution waves – groups of nodes that can run in parallel.
 * Wave 0 = nodes with no incoming edges (no dependencies).
 * Wave 1 = nodes whose dependencies are all in previous waves.
 */
export function computeExecutionWaves(
  nodes: DAGNode[],
  edges: DAGEdge[]
): DAGNode[][] {
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  const nodeMap = new Map<string, DAGNode>();

  for (const node of nodes) {
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
    nodeMap.set(node.id, node);
  }

  for (const edge of edges) {
    adjacency.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const waves: DAGNode[][] = [];
  const queue: string[] = [];

  for (const [id, deg] of inDegree) {
    if (deg === 0) queue.push(id);
  }

  while (queue.length > 0) {
    const waveIds: string[] = [...queue];
    queue.length = 0;
    const waveNodes = waveIds.map((id) => nodeMap.get(id)!);
    waves.push(waveNodes);

    for (const id of waveIds) {
      for (const neighbor of adjacency.get(id) ?? []) {
        const newDeg = (inDegree.get(neighbor) ?? 1) - 1;
        inDegree.set(neighbor, newDeg);
        if (newDeg === 0) queue.push(neighbor);
      }
    }
  }

  return waves;
}

/**
 * Returns the topological depth of each node (length of longest path from any source).
 */
export function computeCriticalPath(
  nodes: DAGNode[],
  edges: DAGEdge[]
): Map<string, number> {
  const depth = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  const revAdjacency = new Map<string, string[]>();

  for (const node of nodes) {
    depth.set(node.id, 0);
    adjacency.set(node.id, []);
    revAdjacency.set(node.id, []);
  }

  for (const edge of edges) {
    adjacency.get(edge.from)?.push(edge.to);
    revAdjacency.get(edge.to)?.push(edge.from);
  }

  const inDegree = new Map<string, number>();
  for (const node of nodes) {
    inDegree.set(node.id, revAdjacency.get(node.id)?.length ?? 0);
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree) {
    if (deg === 0) queue.push(id);
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    const currentDepth = depth.get(current) ?? 0;

    for (const neighbor of adjacency.get(current) ?? []) {
      const newDepth = Math.max(depth.get(neighbor) ?? 0, currentDepth + 1);
      depth.set(neighbor, newDepth);

      const newDeg = (inDegree.get(neighbor) ?? 1) - 1;
      inDegree.set(neighbor, newDeg);
      if (newDeg === 0) queue.push(neighbor);
    }
  }

  return depth;
}

/**
 * Detects cycles. Returns the cycles found, or null if the graph is acyclic.
 */
export function detectCycles(
  nodes: DAGNode[],
  edges: DAGEdge[]
): string[][] | null {
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node.id, []);
  for (const edge of edges) adjacency.get(edge.from)?.push(edge.to);

  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map<string, number>();
  for (const node of nodes) color.set(node.id, WHITE);

  const cycles: string[][] = [];

  function dfs(u: string, path: string[], pathSet: Set<string>): boolean {
    color.set(u, GRAY);
    path.push(u);
    pathSet.add(u);

    for (const v of adjacency.get(u) ?? []) {
      if (pathSet.has(v)) {
        // Found a back edge — extract the cycle from the current path
        const cycleStart = path.indexOf(v);
        const cycle = path.slice(cycleStart);
        cycle.push(v);
        cycles.push(cycle);
        return true;
      }
      if (color.get(v) === WHITE) {
        if (dfs(v, path, pathSet)) return true;
      }
    }

    path.pop();
    pathSet.delete(u);
    color.set(u, BLACK);
    return false;
  }

  for (const node of nodes) {
    if (color.get(node.id) === WHITE) {
      dfs(node.id, [], new Set());
    }
  }

  return cycles.length > 0 ? cycles : null;
}

/**
 * Returns the set of node IDs whose dependencies are all satisfied.
 */
export function getReadyNodes(
  allNodes: DAGNode[],
  edges: DAGEdge[],
  completedIds: Set<string>
): DAGNode[] {
  return allNodes.filter((node) => {
    if (completedIds.has(node.id)) return false;
    const deps = edges.filter((e) => e.to === node.id);
    return deps.every((e) => completedIds.has(e.from));
  });
}

/**
 * Gathers output from dependency nodes as context for a dependent node.
 */
export function gatherDependencyContext(
  nodeId: string,
  edges: DAGEdge[],
  nodeResults: Map<string, { output: string; role: string }>
): string {
  const deps = edges.filter((e) => e.to === nodeId);
  if (deps.length === 0) return "";

  const parts: string[] = [];
  for (const dep of deps) {
    const result = nodeResults.get(dep.from);
    if (result) {
      const label = dep.dataKey ?? dep.from;
      parts.push(`## Output from ${label} (${result.role})\n${result.output}`);
    }
  }

  return parts.join("\n\n---\n\n");
}
