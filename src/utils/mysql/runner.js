import { splitStatements } from "./parse";
import { checkSupabaseHealth } from "../../api/supabase";

const SQL_API_BASE = import.meta.env.VITE_SQL_API_URL || "";
const ALASQL_SCRIPT_URL = "/vendor/alasql.min.js";
const SANDBOX_DB_ID = "drawdb_sandbox";

let alaSqlLoadPromise = null;

/**
 * Load AlaSQL with shadowed define/exports/module so Monaco's AMD loader
 * (window.define.amd) cannot intercept AlaSQL's UMD wrapper.
 */
function loadAlaSQL() {
  if (typeof window !== "undefined" && typeof window.alasql === "function") {
    return Promise.resolve(window.alasql);
  }
  if (alaSqlLoadPromise) return alaSqlLoadPromise;

  alaSqlLoadPromise = fetch(ALASQL_SCRIPT_URL)
    .then((res) => {
      if (!res.ok) throw new Error(`Failed to fetch AlaSQL (${res.status})`);
      return res.text();
    })
    .then((code) => {
      const exec = new Function("define", "exports", "module", code);
      exec.call(window, undefined, undefined, undefined);
      if (typeof window.alasql !== "function") {
        throw new Error("AlaSQL loaded without window.alasql");
      }
      return window.alasql;
    })
    .catch((err) => {
      alaSqlLoadPromise = null;
      throw err;
    });

  return alaSqlLoadPromise;
}

/**
 * Normalize MySQL-specific syntax quirks so AlaSQL can execute DDL/DML
 * cleanly inside the browser when no remote Postgres SQL API is configured.
 */
function normalizeForSandbox(stmt) {
  let s = stmt
    .replace(/--.*$/gm, "")
    .replace(/#.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim();

  if (!s || /^DELIMITER\b/i.test(s)) return "";
  if (
    /\bCREATE\s+(?:DEFINER\s*=\s*\S+\s+)?(?:TRIGGER|PROCEDURE|FUNCTION|EVENT)\b/i.test(
      s,
    )
  ) {
    return "";
  }
  if (/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(s)) return "";
  if (
    /\bALTER\s+TABLE\b[\s\S]*\bADD\s+(?:CONSTRAINT\s+\S+\s+)?(?:FOREIGN\s+KEY|UNIQUE|INDEX|KEY)\b/i.test(
      s,
    )
  ) {
    return "";
  }

  s = s
    .replace(/\bCOMMENT\s*=?\s*'(?:''|[^'])*'/gi, "")
    .replace(/\bCOMMENT\s*=?\s*"(?:""|[^"])*"/gi, "")
    .replace(/\bENGINE\s*=\s*\w+/gi, "")
    .replace(/\bDEFAULT\s+CHARSET\s*=\s*\w+/gi, "")
    .replace(/\bCHARSET\s*=\s*\w+/gi, "")
    .replace(/\bCOLLATE\s*=\s*\w+/gi, "")
    .replace(/\bUNSIGNED\b/gi, "")
    .replace(/\bZEROFILL\b/gi, "")
    .replace(/\bENUM\s*\([^)]*\)/gi, "VARCHAR(255)")
    .replace(/\bSET\s*\([^)]*\)/gi, "VARCHAR(255)")
    .replace(/\bON\s+UPDATE\s+CURRENT_TIMESTAMP(?:\(\d*\))?/gi, "")
    .replace(
      /\bON\s+DELETE\s+(?:CASCADE|SET\s+NULL|RESTRICT|NO\s+ACTION)\b/gi,
      "",
    )
    .replace(
      /\bON\s+UPDATE\s+(?:CASCADE|SET\s+NULL|RESTRICT|NO\s+ACTION)\b/gi,
      "",
    );

  if (/^\s*CREATE\s+TABLE\b/i.test(s)) {
    const lines = s.split("\n").filter((line) => {
      const t = line.trim();
      if (!t || t === ",") return false;
      if (/^(?:UNIQUE\s+)?(?:INDEX|KEY)\s+[`"]?\w+[`"]?\s*\(/i.test(t)) {
        return false;
      }
      if (/^(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\b/i.test(t)) return false;
      if (/^REFERENCES\b/i.test(t)) return false;
      if (/^ON\s+(?:UPDATE|DELETE)\b/i.test(t)) return false;
      return true;
    });
    s = lines.join("\n").replace(/,(\s*\))/g, "$1");
  }

  return s.trim();
}

export async function checkMySQLBridge() {
  return checkSupabaseHealth();
}

async function runViaAlaSQL(sql) {
  const alasql = await loadAlaSQL();
  const db =
    alasql.databases?.[SANDBOX_DB_ID] || new alasql.Database(SANDBOX_DB_ID);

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
