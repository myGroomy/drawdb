import { DB } from "../../data/constants";
import { dbToTypes } from "../../data/datatypes";

const registeredMonacos = new WeakSet();

const MYSQL_KEYWORDS = [
  "CREATE TABLE",
  "CREATE TABLE IF NOT EXISTS",
  "CREATE INDEX",
  "CREATE UNIQUE INDEX",
  "ALTER TABLE",
  "DROP TABLE",
  "ADD COLUMN",
  "ADD CONSTRAINT",
  "ADD FOREIGN KEY",
  "MODIFY COLUMN",
  "CHANGE COLUMN",
  "PRIMARY KEY",
  "FOREIGN KEY",
  "REFERENCES",
  "UNIQUE",
  "NOT NULL",
  "NULL",
  "DEFAULT",
  "AUTO_INCREMENT",
  "UNSIGNED",
  "ZEROFILL",
  "COMMENT",
  "CHECK",
  "CONSTRAINT",
  "ON DELETE",
  "ON UPDATE",
  "CASCADE",
  "SET NULL",
  "RESTRICT",
  "NO ACTION",
  "ENGINE=InnoDB",
  "DEFAULT CHARSET=utf8mb4",
  "INSERT INTO",
  "VALUES",
  "SELECT",
  "FROM",
  "WHERE",
  "JOIN",
  "INNER JOIN",
  "LEFT JOIN",
  "RIGHT JOIN",
  "GROUP BY",
  "ORDER BY",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "UPDATE",
  "SET",
  "DELETE FROM",
  "AS",
  "AND",
  "OR",
  "IN",
  "BETWEEN",
  "LIKE",
  "IS NULL",
  "IS NOT NULL",
  "INDEX",
  "KEY",
];

const MYSQL_FUNCTIONS = [
  { label: "NOW()", insertText: "NOW()" },
  { label: "CURRENT_TIMESTAMP", insertText: "CURRENT_TIMESTAMP" },
  { label: "COUNT()", insertText: "COUNT(${1:*})", snippet: true },
  { label: "SUM()", insertText: "SUM(${1:column})", snippet: true },
  { label: "AVG()", insertText: "AVG(${1:column})", snippet: true },
  { label: "MIN()", insertText: "MIN(${1:column})", snippet: true },
  { label: "MAX()", insertText: "MAX(${1:column})", snippet: true },
  { label: "CONCAT()", insertText: "CONCAT(${1:a}, ${2:b})", snippet: true },
  {
    label: "COALESCE()",
    insertText: "COALESCE(${1:expr}, ${2:fallback})",
    snippet: true,
  },
  {
    label: "IFNULL()",
    insertText: "IFNULL(${1:expr}, ${2:fallback})",
    snippet: true,
  },
  { label: "LOWER()", insertText: "LOWER(${1:str})", snippet: true },
  { label: "UPPER()", insertText: "UPPER(${1:str})", snippet: true },
  { label: "UUID()", insertText: "UUID()" },
];

const MYSQL_SNIPPETS = [
  {
    label: "create table",
    detail: "MySQL CREATE TABLE template",
    insertText: [
      "CREATE TABLE `${1:table_name}` (",
      "\t`id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,",
      "\t`${2:name}` VARCHAR(255) NOT NULL,",
      "\t`created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
      ");",
    ].join("\n"),
  },
  {
    label: "alter fk",
    detail: "Add FOREIGN KEY constraint",
    insertText:
      "ALTER TABLE `${1:child_table}`\nADD FOREIGN KEY (`${2:parent_id}`) REFERENCES `${3:parent_table}`(`${4:id}`)\nON DELETE ${5|CASCADE,SET NULL,RESTRICT,NO ACTION|};",
  },
  {
    label: "insert into",
    detail: "MySQL INSERT INTO template",
    insertText:
      "INSERT INTO `${1:table_name}` (`${2:col1}`, `${3:col2}`)\nVALUES (${4:'val1'}, ${5:'val2'});",
  },
  {
    label: "select from",
    detail: "MySQL SELECT query template",
    insertText:
      "SELECT ${1:*}\nFROM `${2:table_name}`\nWHERE ${3:1 = 1}\nLIMIT ${4:10};",
  },
];

export function setUpMySQL(monaco) {
  if (!monaco || registeredMonacos.has(monaco)) return;
  registeredMonacos.add(monaco);

  const mysqlTypes = Object.keys(dbToTypes[DB.MYSQL] ?? {});

  monaco.languages.registerCompletionItemProvider("sql", {
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };

      const suggestions = [
        ...MYSQL_SNIPPETS.map((s) => ({
          label: s.label,
          kind: monaco.languages.CompletionItemKind.Snippet,
          detail: s.detail,
          insertText: s.insertText,
          insertTextRules:
            monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range,
        })),
        ...MYSQL_KEYWORDS.map((kw) => ({
          label: kw,
          kind: monaco.languages.CompletionItemKind.Keyword,
          insertText: kw,
          range,
        })),
        ...mysqlTypes.map((typeName) => ({
          label: typeName,
          kind: monaco.languages.CompletionItemKind.TypeParameter,
          detail: "MySQL type",
          insertText: typeName,
          range,
        })),
        ...MYSQL_FUNCTIONS.map((fn) => ({
          label: fn.label,
          kind: monaco.languages.CompletionItemKind.Function,
          insertText: fn.insertText,
          insertTextRules: fn.snippet
            ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
            : undefined,
          range,
        })),
      ];

      return { suggestions };
    },
  });
}
