import { useCallback, useEffect, useRef, useState } from "react";
import { Banner, Button } from "@douyinfe/semi-ui";
import { IconClose, IconPlay } from "@douyinfe/semi-icons";
import { useTranslation } from "react-i18next";
import { Action, DB, ObjectType } from "../../data/constants";
import { useDiagram, useEnums, useLayout, useUndoRedo } from "../../hooks";
import { applyDiagramPlan } from "../../utils/dbml/applyPlan";
import { diffDiagram } from "../../utils/dbml/diff";
import { toMySQL } from "../../utils/exportSQL/mysql";
import { parseMySQL } from "../../utils/mysql/parse";
import { reconcileMySQL } from "../../utils/mysql/reconcile";
import { checkMySQLBridge, runMySQLSandbox } from "../../utils/mysql/runner";
import CodeEditor from "../CodeEditor";

const APPLY_DELAY_MS = 500;
const MARKER_OWNER = "mysql";

function toProblems(error, t) {
  const diags = Array.isArray(error?.diags) ? error.diags : [];

  if (!diags.length) {
    return [
      {
        message: error?.message ?? t("invalid_sql"),
        startLine: 1,
        startColumn: 1,
        endLine: 1,
        endColumn: 2,
      },
    ];
  }

  return diags.map((diag) => {
    const start = diag.location?.start ?? { line: 1, column: 1 };
    const end = diag.location?.end ?? {
      line: start.line,
      column: start.column + 1,
    };
    return {
      message: diag.message,
      startLine: start.line,
      startColumn: start.column,
      endLine: end.line,
      endColumn: end.column,
    };
  });
}

function generateMySQL(diagram, nonDdlStatements = []) {
  let ddl = "";
  try {
    ddl = toMySQL({
      ...diagram,
      references: diagram.relationships ?? [],
    }).trim();
  } catch {
    ddl = "";
  }

  const extra = nonDdlStatements.filter(Boolean).join("\n\n").trim();
  if (ddl && extra) return `${ddl}\n\n${extra}\n`;
  if (ddl) return `${ddl}\n`;
  if (extra) return `${extra}\n`;
  return "";
}

export default function MySQLEditor({ onProblemsChange }) {
  const diagram = useDiagram();
  const { enums, setEnums } = useEnums();
  const { layout } = useLayout();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { t } = useTranslation();

  const { tables, relationships, database } = diagram;
  const readOnly = layout.readOnly;
  const isNonMySQL = database !== DB.MYSQL;

  const [focused, setFocused] = useState(false);
  const [running, setRunning] = useState(false);
  const [runResults, setRunResults] = useState(null);
  const [engineInfo, setEngineInfo] = useState(null);

  useEffect(() => {
    let active = true;
    checkMySQLBridge().then((info) => {
      if (active) setEngineInfo(info);
    });
    return () => {
      active = false;
    };
  }, []);

  const liveRef = useRef(null);
  liveRef.current = { database, tables, relationships, enums };

  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const onProblemsChangeRef = useRef(onProblemsChange);
  onProblemsChangeRef.current = onProblemsChange;

  const planContextRef = useRef(null);
  planContextRef.current = {
    addTable: diagram.addTable,
    updateTable: diagram.updateTable,
    updateField: diagram.updateField,
    deleteTable: diagram.deleteTable,
    addRelationship: diagram.addRelationship,
    updateRelationship: diagram.updateRelationship,
    deleteRelationship: diagram.deleteRelationship,
    setEnums,
  };

  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const draftRef = useRef(null);
  const timerRef = useRef(null);
  const baseRef = useRef(null);
  const printedRef = useRef(null);
  const reportedRef = useRef([]);
  const nonDdlRef = useRef([]);
  const initialValueRef = useRef(null);

  if (initialValueRef.current === null) {
    initialValueRef.current = generateMySQL(liveRef.current, nonDdlRef.current);
    baseRef.current = liveRef.current;
    printedRef.current = initialValueRef.current;
  }

  const cancelPendingApply = () => {
    if (timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
  };

  const reportProblems = useCallback((found) => {
    if (!reportedRef.current.length && !found.length) return;
    reportedRef.current = found;

    const monaco = monacoRef.current;
    const model = editorRef.current?.getModel();
    if (monaco && model && !model.isDisposed()) {
      monaco.editor.setModelMarkers(
        model,
        MARKER_OWNER,
        found.map((problem) => ({
          severity: monaco.MarkerSeverity.Error,
          message: problem.message,
          startLineNumber: problem.startLine,
          startColumn: problem.startColumn,
          endLineNumber: problem.endLine,
          endColumn: problem.endColumn,
        })),
      );
    }

    onProblemsChangeRef.current?.(found);
  }, []);

  const applyDraft = useCallback(() => {
    cancelPendingApply();
    const draft = draftRef.current;
    if (draft === null || readOnlyRef.current) return;

    const base = baseRef.current;
    let next;
    let plan;
    let nonDdlStatements = [];
    try {
      const parsed = parseMySQL(draft);
      nonDdlStatements = parsed.nonDdlStatements;
      next = reconcileMySQL(parsed.ast, base, base.database);
      plan = diffDiagram(base, next);
    } catch (error) {
      reportProblems(toProblems(error, t));
      return;
    }

    nonDdlRef.current = nonDdlStatements;

    if (plan.length) {
      const live = liveRef.current;
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.EDIT,
          element: ObjectType.DBML,
          data: {
            snapshot: {
              tables: live.tables,
              relationships: live.relationships,
              enums: live.enums,
            },
          },
          message: t("edit_mysql"),
        },
      ]);
      setRedoStack([]);
      applyDiagramPlan(plan, planContextRef.current);
    }

    baseRef.current = { ...base, ...next };
    printedRef.current = draft;
    draftRef.current = null;
    reportProblems([]);
  }, [reportProblems, setRedoStack, setUndoStack, t]);

  const applyDraftRef = useRef(applyDraft);
  applyDraftRef.current = applyDraft;

  const reprint = useCallback(
    (text) => {
      cancelPendingApply();
      baseRef.current = liveRef.current;
      printedRef.current = text;
      draftRef.current = null;
      reportProblems([]);

      const model = editorRef.current?.getModel();
      if (model && !model.isDisposed() && model.getValue() !== text) {
        model.setValue(text);
      }
    },
    [reportProblems],
  );

  useEffect(() => {
    const generated = generateMySQL(liveRef.current, nonDdlRef.current);
    if (generated === printedRef.current) return;

    if (focused || draftRef.current !== null) return;

    reprint(generated);
  }, [database, tables, relationships, enums, focused, reprint]);

  useEffect(
    () => () => {
      applyDraftRef.current();
      onProblemsChangeRef.current?.([]);
    },
    [],
  );

  const handleChange = (value) => {
    if (readOnlyRef.current) return;

    if (value === printedRef.current) {
      cancelPendingApply();
      draftRef.current = null;
      reportProblems([]);
      return;
    }

    draftRef.current = value;
    cancelPendingApply();
    timerRef.current = setTimeout(
      () => applyDraftRef.current(),
      APPLY_DELAY_MS,
    );
  };

  const handleMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    editor.onDidFocusEditorText(() => setFocused(true));
    editor.onDidBlurEditorText(() => {
      setFocused(false);
      applyDraftRef.current();
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () =>
      applyDraftRef.current(),
    );
  };

  const handleRunSQL = useCallback(async () => {
    const sql =
      editorRef.current?.getValue() ??
      draftRef.current ??
      printedRef.current ??
      "";
    if (!sql.trim()) return;

    setRunning(true);
    try {
      const payload = await runMySQLSandbox(sql);
      setRunResults(payload.results ?? payload);
      if (payload.engine) {
        setEngineInfo((prev) => ({
          ...prev,
          ok: payload.engine === "mysql",
          engine: payload.engine,
        }));
      }
    } catch (error) {
      setRunResults([
        {
          sql: "",
          status: "error",
          message: error?.message ?? t("invalid_sql"),
        },
      ]);
    } finally {
      setRunning(false);
    }
  }, [t]);

  return (
    <div className="flex flex-col h-full">
      {isNonMySQL && (
        <Banner
          type="warning"
          closeIcon={null}
          description={t("mysql_editor_non_mysql_warning")}
          className="text-xs"
        />
      )}
      <div className="flex items-center justify-between px-3 py-1 border-b border-color shrink-0 text-xs">
        <span className="opacity-70 flex items-center gap-1.5">
          <span
            className={`inline-block w-1.5 h-1.5 rounded-full ${
              engineInfo?.ok ? "bg-green-500" : "bg-yellow-500"
            }`}
          />
          {engineInfo?.ok
            ? `MySQL Docker${engineInfo.version ? ` (${engineInfo.version})` : ""}`
            : t("mysql_sandbox_label")}
        </span>
        <Button
          size="small"
          type="primary"
          theme="light"
          icon={<IconPlay />}
          loading={running}
          onClick={handleRunSQL}
        >
          {t("run_sql")}
        </Button>
      </div>
      <div className="flex-1 min-h-0">
        <CodeEditor
          showCopyButton
          defaultValue={initialValueRef.current}
          language="sql"
          height="100%"
          formatOnMount={false}
          onChange={handleChange}
          onEditorMount={handleMount}
          options={{
            readOnly,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            acceptSuggestionOnEnter: "on",
            quickSuggestions: true,
          }}
        />
      </div>
      {runResults && (
        <div className="border-t border-color max-h-[200px] overflow-y-auto p-2 text-xs shrink-0">
          <div className="flex items-center justify-between mb-1.5">
            <span className="font-medium">
              {t("sql_results")} ({runResults.length})
            </span>
            <button
              className="opacity-60 hover:opacity-100"
              onClick={() => setRunResults(null)}
              title={t("close")}
            >
              <IconClose size="small" />
            </button>
          </div>
          <div className="space-y-1.5">
            {runResults.map((res, idx) => (
              <div
                key={idx}
                className={`p-1.5 rounded border border-color ${
                  res.status === "error"
                    ? "text-red-500"
                    : res.status === "skipped"
                      ? "opacity-60"
                      : ""
                }`}
              >
                {res.status === "error" && <div>{res.message}</div>}
                {res.status === "skipped" && <div>{res.message}</div>}
                {res.status === "ok" && (
                  <div className="text-green-600">
                    OK
                    {res.affected !== null
                      ? ` (${res.affected} row(s))`
                      : ""} · {res.durationMs}ms
                  </div>
                )}
                {res.status === "rows" && (
                  <div className="overflow-x-auto">
                    <div className="text-green-600 mb-1">
                      {res.rows.length} row(s) · {res.durationMs}ms
                    </div>
                    {res.columns.length > 0 && (
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr>
                            {res.columns.map((col) => (
                              <th
                                key={col}
                                className="border border-color px-1.5 py-0.5 font-medium"
                              >
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {res.rows.slice(0, 50).map((row, rIdx) => (
                            <tr key={rIdx}>
                              {res.columns.map((col) => (
                                <td
                                  key={col}
                                  className="border border-color px-1.5 py-0.5"
                                >
                                  {row[col] === null || row[col] === undefined
                                    ? "NULL"
                                    : String(row[col])}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
