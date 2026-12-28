import { Parser } from "@drawdb/node-sql-parser";

const parser = new Parser();
const PARSER_OPTIONS = { database: "MySQL" };

function isDdlStatement(node) {
  if (!node || typeof node !== "object") return false;
  if (node.type === "create") {
    return node.keyword === "table" || node.keyword === "index";
  }
  if (node.type === "alter") {
    return true;
  }
  return false;
}

/**
 * Split a MySQL script into individual top-level statements while respecting
 * quoted strings, backticks, line comments (-- / #), and block comments.
 */
export function splitStatements(sql) {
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
      if (trimmed) statements.push(trimmed + delimiter);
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

/**
 * Parse a MySQL script into:
 *  - ast: array of AST nodes (all valid DDL statements)
 *  - nonDdlStatements: raw text of non-DDL statements (INSERT, USE, SET, etc.)
 *    so they are preserved rather than silently discarded.
 */
export function parseMySQL(sql) {
  const trimmed = (sql ?? "").trim();
  if (!trimmed) {
    return { ast: [], nonDdlStatements: [] };
  }

  const ast = [];
  const nonDdlStatements = [];
  const statements = splitStatements(sql);

  let lineOffset = 0;
  let searchFrom = 0;

  for (const stmt of statements) {
    const startIdx = sql.indexOf(stmt.replace(/;$/, ""), searchFrom);
    if (startIdx !== -1) {
      lineOffset = sql.slice(0, startIdx).split("\n").length - 1;
      searchFrom = startIdx + stmt.length;
    }

    // Preserve trigger / procedure / function blocks directly as non-DDL so
    // the diagram updates cleanly even when custom DELIMITER bodies are present.
    if (
      /\bCREATE\s+(?:DEFINER\s*=\s*\S+\s+)?(?:TRIGGER|PROCEDURE|FUNCTION|EVENT)\b/i.test(
        stmt,
      )
    ) {
      nonDdlStatements.push(stmt);
      continue;
    }

    try {
      const parsed = parser.astify(stmt, PARSER_OPTIONS);
      const nodes = Array.isArray(parsed) ? parsed : [parsed];
      const hasDdl = nodes.some(isDdlStatement);
      if (hasDdl) {
        nodes.forEach((node) => {
          if (isDdlStatement(node)) ast.push(node);
        });
      } else {
        nonDdlStatements.push(stmt);
      }
    } catch (error) {
      const loc = error?.location;
      const start = loc?.start ?? { line: 1, column: 1 };
      const end = loc?.end ?? { line: start.line, column: start.column + 1 };
      const adjusted = new Error(error?.message ?? "Invalid MySQL syntax");
      adjusted.diags = [
        {
          message: error?.message ?? "Invalid MySQL syntax",
          location: {
            start: { line: start.line + lineOffset, column: start.column },
            end: { line: end.line + lineOffset, column: end.column },
          },
        },
      ];
      throw adjusted;
    }
  }

  return { ast, nonDdlStatements };
}
