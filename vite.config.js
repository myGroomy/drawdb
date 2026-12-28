/* eslint-env node */
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const MYSQL_CONFIG = {
  host: process.env.MYSQL_HOST || "127.0.0.1",
  port: Number(process.env.MYSQL_PORT || 3308),
  user: process.env.MYSQL_USER || "root",
  password: process.env.MYSQL_PASSWORD || "drawdb_dev",
  database: process.env.MYSQL_DATABASE || "drawdb_sandbox",
  multipleStatements: true,
};

function splitMySQLStatements(sql) {
  const statements = [];
  let delimiter = ";";
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      current += ch;
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      current += ch;
      if (ch === "*" && next === "/") {
        current += next;
        i++;
        inBlockComment = false;
      }
      continue;
    }

    if (!inSingle && !inDouble && !inBacktick) {
      // Handle DELIMITER directive at statement start (ignoring preceding comments)
      if (
        current
          .replace(/--.*$/gm, "")
          .replace(/#.*$/gm, "")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .trim() === "" &&
        sql.slice(i, i + 9).toUpperCase() === "DELIMITER" &&
        (sql[i + 9] === " " || sql[i + 9] === "\t")
      ) {
        const lineEnd = sql.indexOf("\n", i);
        const line = lineEnd === -1 ? sql.slice(i) : sql.slice(i, lineEnd);
        const nextDelim = line.slice(9).trim();
        if (nextDelim) delimiter = nextDelim;
        current = "";
        i = lineEnd === -1 ? sql.length : lineEnd;
        continue;
      }

      if (ch === "-" && next === "-") {
        current += ch + next;
        i++;
        inLineComment = true;
        continue;
      }
      if (ch === "#") {
        current += ch;
        inLineComment = true;
        continue;
      }
      if (ch === "/" && next === "*") {
        current += ch + next;
        i++;
        inBlockComment = true;
        continue;
      }
    }

    if (ch === "'" && !inDouble && !inBacktick && sql[i - 1] !== "\\") {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && !inBacktick && sql[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (ch === "`" && !inSingle && !inDouble) {
      inBacktick = !inBacktick;
    }

    if (
      !inSingle &&
      !inDouble &&
      !inBacktick &&
      sql.slice(i, i + delimiter.length) === delimiter
    ) {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
      i += delimiter.length - 1;
    } else {
      current += ch;
    }
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function mysqlBridgePlugin() {
  return {
    name: "drawdb-mysql-bridge",
    configureServer(server) {
      server.middlewares.use("/api/mysql/health", async (req, res) => {
        res.setHeader("Content-Type", "application/json");
        try {
          const mysql = await import("mysql2/promise");
          const conn = await mysql.createConnection(MYSQL_CONFIG);
          const [[row]] = await conn.query(
            "SELECT VERSION() AS version, DATABASE() AS db",
          );
          await conn.end();
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              ok: true,
              engine: "mysql",
              version: row.version,
              database: row.db,
              port: MYSQL_CONFIG.port,
            }),
          );
        } catch (err) {
          res.statusCode = 503;
          res.end(
            JSON.stringify({
              ok: false,
              error: err?.message || "MySQL unavailable",
            }),
          );
        }
      });

      server.middlewares.use("/api/mysql/exec", async (req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: "Method not allowed" }));
          return;
        }

        let conn;
        try {
          const body = await readJsonBody(req);
          const sql = typeof body.sql === "string" ? body.sql : "";
          const statements = splitMySQLStatements(sql);

          const mysql = await import("mysql2/promise");
          conn = await mysql.createConnection(MYSQL_CONFIG);

          const results = [];
          for (const stmt of statements) {
            const start = performance.now();
            try {
              const [output] = await conn.query(stmt);
              const durationMs =
                Math.round((performance.now() - start) * 100) / 100;

              if (Array.isArray(output)) {
                const columns =
                  output.length > 0 &&
                  typeof output[0] === "object" &&
                  output[0] !== null
                    ? Object.keys(output[0])
                    : [];
                results.push({
                  sql: stmt,
                  status: "rows",
                  columns,
                  rows: output,
                  durationMs,
                });
              } else {
                results.push({
                  sql: stmt,
                  status: "ok",
                  affected:
                    typeof output?.affectedRows === "number"
                      ? output.affectedRows
                      : null,
                  durationMs,
                });
              }
            } catch (err) {
              const durationMs =
                Math.round((performance.now() - start) * 100) / 100;
              results.push({
                sql: stmt,
                status: "error",
                message:
                  err?.sqlMessage || err?.message || "MySQL execution error",
                durationMs,
              });
            }
          }

          res.statusCode = 200;
          res.end(JSON.stringify({ engine: "mysql", results }));
        } catch (err) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: err?.message || "Bridge error" }));
        } finally {
          if (conn) await conn.end().catch(() => {});
        }
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), mysqlBridgePlugin()],
});
