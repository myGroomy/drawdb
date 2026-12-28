import { splitStatements } from "./parse";

/**
 * Normalize MySQL-specific syntax quirks so AlaSQL can execute DDL/DML
 * cleanly when the Docker MySQL bridge is offline.
 */
function normalizeForSandbox(stmt) {
  return stmt
    .replace(/\bCOMMENT\s+'(?:''|[^'])*'/gi, "")
    .replace(/\bCOMMENT\s+"(?:""|[^"])*"/gi, "")
    .replace(/\bENGINE\s*=\s*\w+/gi, "")
    .replace(/\bDEFAULT\s+CHARSET\s*=\s*\w+/gi, "")
    .replace(/\bCHARSET\s*=\s*\w+/gi, "")
    .replace(/\bCOLLATE\s*=\s*\w+/gi, "")
    .replace(/\bUNSIGNED\b/gi, "")
    .replace(/\bZEROFILL\b/gi, "")
    .replace(/\bON\s+UPDATE\s+CURRENT_TIMESTAMP(?:\(\d*\))?/gi, "")
    .replace(/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b[\s\S]*$/i, "")
    .replace(
      /\bALTER\s+TABLE\b[\s\S]*\bADD\s+(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\b[\s\S]*$/i,
      "",
    )
    .replace(
      /\bALTER\s+TABLE\b[\s\S]*\bADD\s+(?:UNIQUE\s+)?(?:INDEX|KEY)\b[\s\S]*$/i,
      "",
    )
    .replace(
      /\bON\s+DELETE\s+(?:CASCADE|SET\s+NULL|RESTRICT|NO\s+ACTION)\b/gi,
      "",
    )
    .replace(
      /\bON\s+UPDATE\s+(?:CASCADE|SET\s+NULL|RESTRICT|NO\s+ACTION)\b/gi,
      "",
    )
    .trim();
}

export async function checkMySQLBridge() {
  try {
    const res = await fetch("/api/mysql/health");
    if (!res.ok) return { ok: false };
    return await res.json();
  } catch {
    return { ok: false };
  }
}

async function runViaAlaSQL(sql) {
  const { default: alasql } = await import("alasql");
  const dbId = `drawdb_sandbox_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const db = new alasql.Database(dbId);

  const statements = splitStatements(sql ?? "");
  const results = [];

  for (const raw of statements) {
    const cleaned = normalizeForSandbox(raw);
    if (!cleaned || cleaned === ";") {
      results.push({
        sql: raw,
        status: "skipped",
        message: "Metadata/constraint handled by diagram parser",
      });
      continue;
    }

    const start = performance.now();
    try {
      const output = db.exec(cleaned);
      const durationMs = Math.round((performance.now() - start) * 100) / 100;

      if (Array.isArray(output)) {
        const columns =
          output.length > 0 &&
          typeof output[0] === "object" &&
          output[0] !== null
            ? Object.keys(output[0])
            : [];
        results.push({
          sql: raw,
          status: "rows",
          columns,
          rows: output,
          durationMs,
        });
      } else {
        results.push({
          sql: raw,
          status: "ok",
          affected: typeof output === "number" ? output : null,
          durationMs,
        });
      }
    } catch (error) {
      results.push({
        sql: raw,
        status: "error",
        message: error?.message ?? "Execution error",
      });
    }
  }

  return { engine: "alasql", results };
}

/**
 * Execute a MySQL script against the Docker MySQL 8 bridge (/api/mysql/exec)
 * when available, falling back to the in-browser AlaSQL sandbox if offline.
 */
export async function runMySQLSandbox(sql) {
  try {
    const res = await fetch("/api/mysql/exec", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sql }),
    });
    if (res.ok) {
      return await res.json();
    }
  } catch {
    // Bridge unavailable — fall through to AlaSQL
  }

  return runViaAlaSQL(sql);
}
