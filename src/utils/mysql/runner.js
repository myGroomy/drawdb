import { splitStatements } from "./parse";
import { checkSupabaseHealth } from "../../api/supabase";

const SQL_API_BASE = import.meta.env.VITE_SQL_API_URL || "";

/**
 * Normalize MySQL-specific syntax quirks so AlaSQL can execute DDL/DML
 * cleanly inside the browser when no remote Postgres SQL API is configured.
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
      /\bCREATE\s+(?:DEFINER\s*=\s*\S+\s+)?(?:TRIGGER|PROCEDURE|FUNCTION|EVENT)\b[\s\S]*$/i,
      "",
    )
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
  return checkSupabaseHealth();
}

async function runViaAlaSQL(sql) {
  const mod = await import("alasql");
  const alasql =
    typeof mod?.default === "function"
      ? mod.default
      : typeof mod?.alasql === "function"
        ? mod.alasql
        : typeof window !== "undefined" && typeof window.alasql === "function"
          ? window.alasql
          : mod?.default ?? mod;

  const dbId = `drawdb_sandbox_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  let execFn;
  if (typeof alasql?.Database === "function") {
    const db = new alasql.Database(dbId);
    execFn = (query) => db.exec(query);
  } else if (typeof alasql?.exec === "function") {
    execFn = (query) => alasql.exec(query);
  } else if (typeof alasql === "function") {
    execFn = (query) => alasql(query);
  } else {
    throw new Error("AlaSQL engine failed to load in browser");
  }

  const statements = splitStatements(sql ?? "");
  const results = [];

  for (const raw of statements) {
    const cleaned = normalizeForSandbox(raw);
    if (!cleaned || cleaned === ";") {
      results.push({
        sql: raw,
        status: "skipped",
        message:
          "Metadata/trigger disimpan (butuh backend Postgres/MySQL untuk eksekusi runtime)",
      });
      continue;
    }

    const start = performance.now();
    try {
      const output = execFn(cleaned);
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
 * Execute SQL via optional production Postgres API bridge (VITE_SQL_API_URL)
 * or in-browser AlaSQL sandbox (zero Docker MySQL dependency).
 */
export async function runMySQLSandbox(sql) {
  if (SQL_API_BASE) {
    try {
      const res = await fetch(`${SQL_API_BASE}/api/sql/exec`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql }),
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Fall back to AlaSQL if remote bridge is unavailable
    }
  }

  return runViaAlaSQL(sql);
}
