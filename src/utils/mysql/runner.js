import { splitStatements } from "./parse";
import { checkSupabaseHealth } from "../../api/supabase";

const SQL_API_BASE = import.meta.env.VITE_SQL_API_URL || "";
const ALASQL_SCRIPT_URL = "/vendor/alasql.min.js";

let alaSqlLoadPromise = null;

/**
 * Lazy-load AlaSQL from /vendor/alasql.min.js as a classic browser script
 * so window.alasql works identically in dev and Vite/Rolldown production builds.
 */
function loadAlaSQL() {
  if (typeof window !== "undefined" && typeof window.alasql === "function") {
    return Promise.resolve(window.alasql);
  }
  if (alaSqlLoadPromise) return alaSqlLoadPromise;

  alaSqlLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(
      `script[src="${ALASQL_SCRIPT_URL}"]`,
    );
    if (existing) {
      existing.addEventListener("load", () => {
        if (typeof window.alasql === "function") resolve(window.alasql);
        else reject(new Error("AlaSQL script loaded without window.alasql"));
      });
      existing.addEventListener("error", () =>
        reject(new Error("Failed to load AlaSQL script")),
      );
      return;
    }

    const script = document.createElement("script");
    script.src = ALASQL_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (typeof window.alasql === "function") {
        resolve(window.alasql);
      } else {
        alaSqlLoadPromise = null;
        reject(new Error("AlaSQL script loaded without window.alasql"));
      }
    };
    script.onerror = () => {
      alaSqlLoadPromise = null;
      reject(new Error("Failed to load AlaSQL script"));
    };
    document.head.appendChild(script);
  });

  return alaSqlLoadPromise;
}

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
  const alasql = await loadAlaSQL();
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
        message:
          "Metadata/trigger disimpan (butuh backend Postgres/MySQL untuk eksekusi runtime)",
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
