const EVENT_NAME = "drawdb:table-activity";

/**
 * Emit a temporary visual glow event for a table on the diagram canvas.
 * @param {string} tableName
 * @param {"insert" | "trigger" | "error"} type
 * @param {number} durationMs
 */
export function emitTableActivity(
  tableName,
  type = "insert",
  durationMs = 2000,
) {
  if (!tableName || typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(EVENT_NAME, {
      detail: {
        tableName: String(tableName).replace(/`/g, "").toLowerCase(),
        type,
        durationMs,
      },
    }),
  );
}

/**
 * Play a staggered cascade of glow events so users can watch inserts and
 * downstream trigger updates flow across tables on the canvas.
 */
export function emitActivitySequence(steps, gapMs = 420) {
  if (!Array.isArray(steps) || !steps.length) return;
  steps.forEach((step, idx) => {
    setTimeout(() => {
      emitTableActivity(step.tableName, step.type, step.durationMs ?? 2000);
    }, idx * gapMs);
  });
}

export function subscribeTableActivity(handler) {
  if (typeof window === "undefined") return () => {};
  const listener = (event) => handler(event.detail);
  window.addEventListener(EVENT_NAME, listener);
  return () => window.removeEventListener(EVENT_NAME, listener);
}

function unquote(name) {
  return (
    name?.replace(/[`"']/g, "").split(".").pop()?.trim().toLowerCase() ?? ""
  );
}

/**
 * Extract trigger -> downstream tables map from a full SQL script.
 * Example: CREATE TRIGGER trg AFTER INSERT ON transaction_items ... UPDATE products ... INSERT INTO stock_logs ...
 * Returns Map<"transaction_items", Set<"products" | "stock_logs" | ...>>
 */
export function parseTriggerGraph(sql) {
  const graph = new Map();
  if (!sql) return graph;

  const triggerRegex =
    /CREATE\s+(?:DEFINER\s*=\s*\S+\s+)?TRIGGER\s+[`"]?\w+[`"]?\s+(?:BEFORE|AFTER)\s+(?:INSERT|UPDATE|DELETE)\s+ON\s+([`"\w.]+)([\s\S]*?)\bEND\b/gi;

  let match;
  while ((match = triggerRegex.exec(sql)) !== null) {
    const sourceTable = unquote(match[1]);
    const body = match[2] ?? "";
    if (!sourceTable) continue;

    if (!graph.has(sourceTable)) graph.set(sourceTable, new Set());
    const targets = graph.get(sourceTable);

    const writeRegex =
      /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+([`"\w.]+)/gi;
    let wm;
    while ((wm = writeRegex.exec(body)) !== null) {
      const target = unquote(wm[1]);
      if (target && target !== sourceTable) {
        targets.add(target);
      }
    }
  }

  return graph;
}

/**
 * Build an ordered glow sequence from executed SQL statements + optional trigger graph.
 */
export function buildActivitySteps(
  sql,
  triggerGraph = new Map(),
  hasError = false,
) {
  const steps = [];
  const seen = new Set();
  const push = (tableName, type) => {
    const clean = unquote(tableName);
    if (!clean) return;
    const key = `${clean}:${type}`;
    if (seen.has(key)) return;
    seen.add(key);
    steps.push({ tableName: clean, type });
  };

  const stmtRegex =
    /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE)\s+([`"\w.]+)/gi;
  let m;
  while ((m = stmtRegex.exec(sql ?? "")) !== null) {
    const tableName = unquote(m[1]);
    push(tableName, hasError ? "error" : "insert");

    if (!hasError && triggerGraph.has(tableName)) {
      triggerGraph.get(tableName).forEach((downstream) => {
        push(downstream, "trigger");
      });
    }
  }

  return steps;
}
