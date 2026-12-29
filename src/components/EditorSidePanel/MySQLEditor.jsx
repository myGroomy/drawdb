import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Banner, Button } from "@douyinfe/semi-ui";
import {
  IconClose,
  IconCopy,
  IconExpand,
  IconMinimize,
  IconPlay,
} from "@douyinfe/semi-icons";
import { useTranslation } from "react-i18next";
import { Action, DB, ObjectType } from "../../data/constants";
import { useDiagram, useEnums, useLayout, useUndoRedo } from "../../hooks";
import { applyDiagramPlan } from "../../utils/dbml/applyPlan";
import { diffDiagram } from "../../utils/dbml/diff";
import { toMySQL } from "../../utils/exportSQL/mysql";
import { parseMySQL } from "../../utils/mysql/parse";
import { reconcileMySQL } from "../../utils/mysql/reconcile";
import { checkMySQLBridge, runMySQLSandbox } from "../../utils/mysql/runner";
import {
  buildActivitySteps,
  emitActivitySequence,
  parseTriggerGraph,
} from "../../utils/mysql/activity";
import { IdContext } from "../Workspace";
import CodeEditor from "../CodeEditor";

const DEFAULT_SHEET_ID = "sheet-main";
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

export default function MySQLEditor({ onProblemsChange, onSqlChange }) {
  const diagram = useDiagram();
  const { enums, setEnums } = useEnums();
  const { layout } = useLayout();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { t } = useTranslation();
  const idContext = useContext(IdContext);
  const sharedNonDdl = idContext?.nonDdlStatements;
  const setSharedNonDdl = idContext?.setNonDdlStatements;
  const sharedSheets = idContext?.sqlSheets;
  const setSharedSheets = idContext?.setSqlSheets;

  const { tables, relationships, database } = diagram;
  const readOnly = layout.readOnly;
  const isNonMySQL = database !== DB.MYSQL;

  const [focused, setFocused] = useState(false);
  const [running, setRunning] = useState(false);
  const [runResults, setRunResults] = useState(null);
  const [resultFilter, setResultFilter] = useState("tables");
  const [resultsExpanded, setResultsExpanded] = useState(false);
  const [engineInfo, setEngineInfo] = useState(null);
  const [activeSheetId, setActiveSheetId] = useState(DEFAULT_SHEET_ID);
  const [sheetUsers, setSheetUsers] = useState({});
  const activeSheetIdRef = useRef(DEFAULT_SHEET_ID);
  activeSheetIdRef.current = activeSheetId;
  const sheetsRef = useRef(null);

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
  const isRemoteEditRef = useRef(false);
  const lastCodeEmitRef = useRef(0);
  const codeEmitTimerRef = useRef(null);
  const lastSelEmitRef = useRef(0);
  const remoteDecorationsRef = useRef([]);
  const remoteSelectionsRef = useRef({});
  const nonDdlRef = useRef(Array.isArray(sharedNonDdl) ? sharedNonDdl : []);
  const initialValueRef = useRef(null);

  if (initialValueRef.current === null) {
    initialValueRef.current = generateMySQL(liveRef.current, nonDdlRef.current);
    baseRef.current = liveRef.current;
    printedRef.current = initialValueRef.current;
  }

  if (!sheetsRef.current) {
    sheetsRef.current =
      Array.isArray(sharedSheets) && sharedSheets.length > 0
        ? sharedSheets
        : [
            {
              id: DEFAULT_SHEET_ID,
              name: "main.sql",
              content: initialValueRef.current,
            },
          ];
  }
  const [localSheets, setLocalSheets] = useState(sheetsRef.current);

  const commitSheets = useCallback(
    (nextSheets, broadcastMeta = false) => {
      sheetsRef.current = nextSheets;
      setLocalSheets(nextSheets);
      setSharedSheets?.(nextSheets);
      if (broadcastMeta) {
        window.dispatchEvent(
          new CustomEvent("drawdb:sheet-meta", {
            detail: { sheets: nextSheets },
          }),
        );
      }
    },
    [setSharedSheets],
  );

  // Sync incoming sharedSheets from Supabase / Realtime diagram-sync
  useEffect(() => {
    if (!Array.isArray(sharedSheets) || sharedSheets.length === 0) return;
    if (sharedSheets === sheetsRef.current) return;
    sheetsRef.current = sharedSheets;
    setLocalSheets(sharedSheets);
    const active =
      sharedSheets.find((s) => s.id === activeSheetIdRef.current) ??
      sharedSheets[0];
    if (active && active.id !== activeSheetIdRef.current) {
      setActiveSheetId(active.id);
    }
    const model = editorRef.current?.getModel();
    if (
      active &&
      !focused &&
      model &&
      !model.isDisposed() &&
      model.getValue() !== active.content
    ) {
      isRemoteEditRef.current = true;
      model.setValue(active.content);
      isRemoteEditRef.current = false;
      printedRef.current = active.content;
    }
  }, [sharedSheets, focused]);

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
    const updatedSheets = (sheetsRef.current ?? []).map((s) =>
      s.id === activeSheetIdRef.current ? { ...s, content: draft } : s,
    );
    commitSheets(updatedSheets, false);

    let next;
    let plan;
    let mergedAst = [];
    let nonDdlStatements = [];
    try {
      for (const sheet of updatedSheets) {
        const parsed = parseMySQL(sheet.content);
        mergedAst = mergedAst.concat(parsed.ast);
        nonDdlStatements = nonDdlStatements.concat(parsed.nonDdlStatements);
      }
      next = reconcileMySQL(mergedAst, base, base.database);
      plan = diffDiagram(base, next);
    } catch (error) {
      // Re-parse only active sheet if it caused the error so markers stay accurate
      try {
        parseMySQL(draft);
      } catch (sheetError) {
        reportProblems(toProblems(sheetError, t));
        return;
      }
      reportProblems(toProblems(error, t));
      return;
    }

    nonDdlRef.current = nonDdlStatements;
    setSharedNonDdl?.(nonDdlStatements);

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
  }, [
    commitSheets,
    reportProblems,
    setRedoStack,
    setSharedNonDdl,
    setUndoStack,
    t,
  ]);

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
        isRemoteEditRef.current = true;
        model.setValue(text);
        isRemoteEditRef.current = false;
      }
    },
    [reportProblems],
  );

  useEffect(() => {
    if (Array.isArray(sharedNonDdl)) {
      nonDdlRef.current = sharedNonDdl;
    }
    // In multi-sheet mode, each sheet owns its own SQL — never overwrite
    // the active sheet with the combined SQL generated from all sheets.
    if ((sheetsRef.current?.length ?? 1) > 1) return;
    const generated = generateMySQL(liveRef.current, nonDdlRef.current);
    if (generated === printedRef.current) return;

    if (focused || draftRef.current !== null) return;

    reprint(generated);
  }, [database, tables, relationships, enums, sharedNonDdl, focused, reprint]);

  useEffect(
    () => () => {
      clearTimeout(codeEmitTimerRef.current);
      applyDraftRef.current();
      onProblemsChangeRef.current?.([]);
    },
    [],
  );

  useEffect(() => {
    const renderRemoteSelections = () => {
      const editor = editorRef.current;
      const monaco = monacoRef.current;
      if (!editor || !monaco) return;

      const cutoff = Date.now() - 8000;
      const visibleRanges = editor.getVisibleRanges();
      const isLineVisible = (startLine, endLine) =>
        visibleRanges.some(
          (r) => endLine >= r.startLineNumber && startLine <= r.endLineNumber,
        );
      const next = {};
      const decorations = [];

      for (const [userId, item] of Object.entries(
        remoteSelectionsRef.current,
      )) {
        if (item.updatedAt < cutoff) continue;
        next[userId] = item;
        // Only draw highlights when viewer is on the same sheet
        if (item.sheetId && item.sheetId !== activeSheetIdRef.current) continue;
        const sel = item.selection;
        if (!sel) continue;
        // Hide decorations outside the viewer's scrolled viewport
        if (!isLineVisible(sel.startLineNumber, sel.endLineNumber)) continue;

        const isEmpty =
          sel.startLineNumber === sel.endLineNumber &&
          sel.startColumn === sel.endColumn;
        const label = `${item.emoji ? `${item.emoji} ` : ""}${item.name}`;

        decorations.push({
          range: new monaco.Range(
            sel.startLineNumber,
            sel.startColumn,
            sel.endLineNumber,
            isEmpty ? sel.endColumn + 1 : sel.endColumn,
          ),
          options: {
            className: isEmpty ? "remote-code-cursor" : "remote-code-selection",
            hoverMessage: { value: `**${label}**` },
          },
        });
      }

      remoteSelectionsRef.current = next;
      remoteDecorationsRef.current = editor.deltaDecorations(
        remoteDecorationsRef.current,
        decorations,
      );
    };

    const handleRemoteCodeEdit = (e) => {
      const text = e.detail?.text;
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (typeof text !== "string" || !editor || !model || model.isDisposed()) {
        return;
      }
      if (model.getValue() === text) return;

      const pos = editor.getPosition();
      isRemoteEditRef.current = true;
      model.setValue(text);
      if (pos) {
        const line = Math.min(pos.lineNumber, model.getLineCount());
        const col = Math.min(pos.column, model.getLineMaxColumn(line));
        editor.setPosition({ lineNumber: line, column: col });
      }
      isRemoteEditRef.current = false;
      draftRef.current = text;
      printedRef.current = text;
      onSqlChange?.(text);
      cancelPendingApply();
      timerRef.current = setTimeout(
        () => applyDraftRef.current(),
        APPLY_DELAY_MS,
      );
    };

    const handleRemoteSheetEdit = (e) => {
      const { sheetId, content } = e.detail ?? {};
      if (!sheetId || typeof content !== "string") return;
      const nextSheets = (sheetsRef.current ?? []).map((s) =>
        s.id === sheetId ? { ...s, content } : s,
      );
      if (nextSheets.every((s) => s.id !== sheetId)) {
        nextSheets.push({ id: sheetId, name: `${sheetId}.sql`, content });
      }
      commitSheets(nextSheets, false);

      if (sheetId === activeSheetIdRef.current) {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (
          editor &&
          model &&
          !model.isDisposed() &&
          model.getValue() !== content
        ) {
          const pos = editor.getPosition();
          isRemoteEditRef.current = true;
          model.setValue(content);
          if (pos) {
            const line = Math.min(pos.lineNumber, model.getLineCount());
            const col = Math.min(pos.column, model.getLineMaxColumn(line));
            editor.setPosition({ lineNumber: line, column: col });
          }
          isRemoteEditRef.current = false;
          printedRef.current = content;
        }
      }
      draftRef.current =
        nextSheets.find((s) => s.id === activeSheetIdRef.current)?.content ??
        "";
      onSqlChange?.(nextSheets.map((s) => s.content).join("\n\n"));
      cancelPendingApply();
      timerRef.current = setTimeout(
        () => applyDraftRef.current(),
        APPLY_DELAY_MS,
      );
    };

    const handleRemoteSheetMeta = (e) => {
      const sheets = e.detail?.sheets;
      if (!Array.isArray(sheets) || sheets.length === 0) return;
      commitSheets(sheets, false);
    };

    const handleRemoteCodeSelection = (e) => {
      const payload = e.detail;
      if (!payload?.id || !payload?.selection) return;
      remoteSelectionsRef.current[payload.id] = {
        ...payload,
        updatedAt: Date.now(),
      };
      setSheetUsers((prev) => ({
        ...prev,
        [payload.id]: {
          name: payload.name,
          emoji: payload.emoji,
          color: payload.color,
          sheetId: payload.sheetId,
        },
      }));
      renderRemoteSelections();
    };

    const handleSpotlightUser = (e) => {
      const targetId = e.detail?.userId;
      const editor = editorRef.current;
      const item = targetId && remoteSelectionsRef.current[targetId];
      if (!editor || !item?.selection) return;
      if (item.sheetId && item.sheetId !== activeSheetIdRef.current) {
        const targetSheet = (sheetsRef.current ?? []).find(
          (s) => s.id === item.sheetId,
        );
        if (targetSheet) {
          setActiveSheetId(targetSheet.id);
          activeSheetIdRef.current = targetSheet.id;
          const model = editor.getModel();
          if (model && !model.isDisposed()) {
            isRemoteEditRef.current = true;
            model.setValue(targetSheet.content);
            isRemoteEditRef.current = false;
            printedRef.current = targetSheet.content;
          }
        }
      }
      setTimeout(() => {
        editor.revealLineInCenter(item.selection.startLineNumber);
        renderRemoteSelections();
      }, 30);
    };

    const handleSpotlightTable = (e) => {
      const tableName = e.detail?.tableName;
      const editor = editorRef.current;
      const monaco = monacoRef.current;
      const model = editor?.getModel();
      if (!tableName || !editor || !monaco || !model || model.isDisposed()) {
        return;
      }
      const escaped = String(tableName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(
        `CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+[\\\`"]?${escaped}[\\\`"]?\\b`,
        "i",
      );
      const sheets = sheetsRef.current ?? [];
      let foundSheet = sheets.find((s) => re.test(s.content));
      if (foundSheet && foundSheet.id !== activeSheetIdRef.current) {
        setActiveSheetId(foundSheet.id);
        activeSheetIdRef.current = foundSheet.id;
        isRemoteEditRef.current = true;
        model.setValue(foundSheet.content);
        isRemoteEditRef.current = false;
        printedRef.current = foundSheet.content;
      }
      const match = re.exec(model.getValue());
      if (!match) return;
      const pos = model.getPositionAt(match.index);
      editor.revealLineInCenter(pos.lineNumber);
      editor.setPosition(pos);
      const decIds = editor.deltaDecorations(
        [],
        [
          {
            range: new monaco.Range(
              pos.lineNumber,
              1,
              pos.lineNumber,
              model.getLineMaxColumn(pos.lineNumber),
            ),
            options: { className: "remote-code-selection" },
          },
        ],
      );
      setTimeout(() => {
        if (!model.isDisposed()) editor.deltaDecorations(decIds, []);
      }, 1500);
    };

    window.addEventListener("drawdb:remote-code-edit", handleRemoteCodeEdit);
    window.addEventListener("drawdb:remote-sheet-edit", handleRemoteSheetEdit);
    window.addEventListener("drawdb:remote-sheet-meta", handleRemoteSheetMeta);
    window.addEventListener(
      "drawdb:remote-code-selection",
      handleRemoteCodeSelection,
    );
    window.addEventListener("drawdb:spotlight-user", handleSpotlightUser);
    window.addEventListener("drawdb:spotlight-table", handleSpotlightTable);
    window.addEventListener("drawdb:editor-scrolled", renderRemoteSelections);
    const pruneTimer = setInterval(renderRemoteSelections, 2000);

    return () => {
      clearInterval(pruneTimer);
      window.removeEventListener(
        "drawdb:remote-code-edit",
        handleRemoteCodeEdit,
      );
      window.removeEventListener(
        "drawdb:remote-sheet-edit",
        handleRemoteSheetEdit,
      );
      window.removeEventListener(
        "drawdb:remote-sheet-meta",
        handleRemoteSheetMeta,
      );
      window.removeEventListener(
        "drawdb:remote-code-selection",
        handleRemoteCodeSelection,
      );
      window.removeEventListener("drawdb:spotlight-user", handleSpotlightUser);
      window.removeEventListener(
        "drawdb:spotlight-table",
        handleSpotlightTable,
      );
      window.removeEventListener(
        "drawdb:editor-scrolled",
        renderRemoteSelections,
      );
    };
  }, [commitSheets, onSqlChange]);

  const handleChange = (value) => {
    onSqlChange?.(value);
    if (readOnlyRef.current) return;

    if (!isRemoteEditRef.current && typeof value === "string") {
      const sheetId = activeSheetIdRef.current;
      const emit = () => {
        lastCodeEmitRef.current = Date.now();
        window.dispatchEvent(
          new CustomEvent("drawdb:sheet-edit", {
            detail: { sheetId, content: value },
          }),
        );
      };
      const elapsed = Date.now() - lastCodeEmitRef.current;
      clearTimeout(codeEmitTimerRef.current);
      if (elapsed >= 150) emit();
      else codeEmitTimerRef.current = setTimeout(emit, 150 - elapsed);
    }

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
    editor.onDidScrollChange(() => {
      window.dispatchEvent(new CustomEvent("drawdb:editor-scrolled"));
    });
    editor.onDidChangeCursorSelection((e) => {
      const now = Date.now();
      if (now - lastSelEmitRef.current < 80) return;
      lastSelEmitRef.current = now;
      const sel = e.selection;
      window.dispatchEvent(
        new CustomEvent("drawdb:code-selection", {
          detail: {
            sheetId: activeSheetIdRef.current,
            selection: {
              startLineNumber: sel.startLineNumber,
              startColumn: sel.startColumn,
              endLineNumber: sel.endLineNumber,
              endColumn: sel.endColumn,
            },
          },
        }),
      );
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () =>
      applyDraftRef.current(),
    );
  };

  const handleSwitchSheet = (sheetId) => {
    if (sheetId === activeSheetIdRef.current) return;
    applyDraftRef.current();
    const target = (sheetsRef.current ?? []).find((s) => s.id === sheetId);
    if (!target) return;
    setActiveSheetId(sheetId);
    activeSheetIdRef.current = sheetId;
    const model = editorRef.current?.getModel();
    if (model && !model.isDisposed()) {
      isRemoteEditRef.current = true;
      model.setValue(target.content);
      isRemoteEditRef.current = false;
      printedRef.current = target.content;
      draftRef.current = null;
      reportProblems([]);
    }
  };

  const handleAddSheet = () => {
    applyDraftRef.current();
    const num = (sheetsRef.current?.length ?? 1) + 1;
    const id = `sheet-${Date.now()}`;
    const newSheet = { id, name: `module_${num}.sql`, content: "" };
    const nextSheets = [...(sheetsRef.current ?? []), newSheet];
    commitSheets(nextSheets, true);
    setActiveSheetId(id);
    activeSheetIdRef.current = id;
    const model = editorRef.current?.getModel();
    if (model && !model.isDisposed()) {
      isRemoteEditRef.current = true;
      model.setValue("");
      isRemoteEditRef.current = false;
      printedRef.current = "";
      draftRef.current = null;
      reportProblems([]);
    }
  };

  const handleRenameSheet = (sheet) => {
    const nextName = window.prompt("Rename sheet:", sheet.name)?.trim();
    if (!nextName || nextName === sheet.name) return;
    const nextSheets = (sheetsRef.current ?? []).map((s) =>
      s.id === sheet.id ? { ...s, name: nextName } : s,
    );
    commitSheets(nextSheets, true);
  };

  const handleDeleteSheet = (sheetId) => {
    const current = sheetsRef.current ?? [];
    if (current.length <= 1) return;
    const nextSheets = current.filter((s) => s.id !== sheetId);
    const nextActive =
      activeSheetIdRef.current === sheetId
        ? nextSheets[0]
        : nextSheets.find((s) => s.id === activeSheetIdRef.current) ??
          nextSheets[0];

    commitSheets(nextSheets, true);
    setActiveSheetId(nextActive.id);
    activeSheetIdRef.current = nextActive.id;

    const model = editorRef.current?.getModel();
    if (
      model &&
      !model.isDisposed() &&
      model.getValue() !== nextActive.content
    ) {
      isRemoteEditRef.current = true;
      model.setValue(nextActive.content);
      isRemoteEditRef.current = false;
    }

    printedRef.current = nextActive.content;
    draftRef.current = nextActive.content;
    applyDraftRef.current();
  };

  const handleRunSQL = useCallback(async () => {
    const activeValue =
      editorRef.current?.getValue() ??
      draftRef.current ??
      printedRef.current ??
      "";
    const mergedSql = (sheetsRef.current ?? [])
      .map((s) => (s.id === activeSheetIdRef.current ? activeValue : s.content))
      .join("\n\n");
    if (!mergedSql.trim()) return;

    setRunning(true);
    try {
      const payload = await runMySQLSandbox(mergedSql);
      const results = payload.results ?? payload;
      setRunResults(results);
      const hasRows =
        Array.isArray(results) && results.some((r) => r.status === "rows");
      setResultFilter(hasRows ? "tables" : "all");
      const hasError =
        Array.isArray(results) && results.some((r) => r.status === "error");
      const triggerGraph = parseTriggerGraph(mergedSql);
      emitActivitySequence(
        buildActivitySteps(mergedSql, triggerGraph, hasError),
        280,
      );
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

  const copyTableAsCSV = (columns, rows) => {
    const escapeCell = (val) => {
      if (val === null || val === undefined) return "";
      const str = String(val);
      return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };
    const csv = [
      columns.map(escapeCell).join(","),
      ...rows.map((row) =>
        columns.map((col) => escapeCell(row[col])).join(","),
      ),
    ].join("\n");
    navigator.clipboard?.writeText(csv).catch(() => {});
  };

  const tableResultCount = runResults
    ? runResults.filter((r) => r.status === "rows").length
    : 0;
  const errorResultCount = runResults
    ? runResults.filter((r) => r.status === "error").length
    : 0;
  const visibleResults = runResults
    ? resultFilter === "tables"
      ? runResults.filter((r) => r.status === "rows" || r.status === "error")
      : runResults
    : [];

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
          {engineInfo?.label ?? t("mysql_sandbox_label")}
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
      <div className="flex items-center gap-1 px-2 py-1 border-b border-color shrink-0 overflow-x-auto text-[11px]">
        {localSheets.map((sheet) => {
          const isActive = sheet.id === activeSheetId;
          const peers = Object.values(sheetUsers).filter(
            (u) => u.sheetId === sheet.id,
          );
          return (
            <div
              key={sheet.id}
              onClick={() => handleSwitchSheet(sheet.id)}
              onDoubleClick={() => handleRenameSheet(sheet)}
              title="Double-click to rename"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-sm cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                isActive
                  ? "bg-blue-500/15 text-blue-600 dark:text-blue-400 font-medium"
                  : "opacity-65 hover:opacity-100 hover:bg-zinc-500/10"
              }`}
            >
              <span>{sheet.name}</span>
              {peers.map((u, idx) => (
                <span
                  key={idx}
                  className="inline-block w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: u.color }}
                  title={u.name}
                />
              ))}
              {localSheets.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteSheet(sheet.id);
                  }}
                  className="ms-0.5 opacity-50 hover:opacity-100"
                  aria-label={`Close ${sheet.name}`}
                >
                  ×
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          onClick={handleAddSheet}
          className="px-1.5 py-0.5 rounded-sm opacity-60 hover:opacity-100 hover:bg-zinc-500/10 shrink-0"
          title="Add SQL sheet"
          aria-label="Add SQL sheet"
        >
          +
        </button>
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
        <div
          className={`border-t border-color flex flex-col p-2 text-xs shrink-0 transition-all ${
            resultsExpanded ? "max-h-[460px]" : "max-h-[240px]"
          }`}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5 shrink-0">
            <div className="flex items-center gap-2">
              <span className="font-medium">
                {t("sql_results")} ({tableResultCount} tabel
                {errorResultCount > 0 ? `, ${errorResultCount} error` : ""})
              </span>
              <div className="segmented-bg inline-flex items-center p-0.5 rounded-sm text-[11px]">
                <button
                  className={`segmented-item px-1.5 py-0.5 rounded-sm transition-all ${
                    resultFilter === "tables"
                      ? "segmented-item-active font-medium shadow-sm"
                      : "opacity-60 hover:opacity-100"
                  }`}
                  onClick={() => setResultFilter("tables")}
                >
                  Tabel ({tableResultCount})
                </button>
                <button
                  className={`segmented-item px-1.5 py-0.5 rounded-sm transition-all ${
                    resultFilter === "all"
                      ? "segmented-item-active font-medium shadow-sm"
                      : "opacity-60 hover:opacity-100"
                  }`}
                  onClick={() => setResultFilter("all")}
                >
                  Semua ({runResults.length})
                </button>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                className="opacity-60 hover:opacity-100"
                onClick={() => setResultsExpanded((v) => !v)}
                title={resultsExpanded ? "Kecilkan" : "Perbesar"}
              >
                {resultsExpanded ? (
                  <IconMinimize size="small" />
                ) : (
                  <IconExpand size="small" />
                )}
              </button>
              <button
                className="opacity-60 hover:opacity-100"
                onClick={() => setRunResults(null)}
                title={t("close")}
              >
                <IconClose size="small" />
              </button>
            </div>
          </div>
          <div className="space-y-2 overflow-y-auto flex-1 min-h-0">
            {visibleResults.length === 0 && (
              <div className="opacity-60 py-2">
                Tidak ada output tabel `SELECT`. Klik tab <b>Semua</b> untuk
                melihat log DDL/DML.
              </div>
            )}
            {visibleResults.map((res, idx) => (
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
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-green-600 font-medium">
                        {res.rows.length} baris · {res.columns.length} kolom ·{" "}
                        {res.durationMs}ms
                      </span>
                      {res.columns.length > 0 && (
                        <button
                          className="inline-flex items-center gap-1 opacity-70 hover:opacity-100 text-[11px]"
                          onClick={() => copyTableAsCSV(res.columns, res.rows)}
                          title="Copy CSV"
                        >
                          <IconCopy size="small" />
                          CSV
                        </button>
                      )}
                    </div>
                    {res.columns.length > 0 ? (
                      <div className="overflow-auto max-h-[260px] rounded border border-color">
                        <table className="w-full text-left border-collapse">
                          <thead className="sticky top-0 bg-zinc-200/80 dark:bg-zinc-800">
                            <tr>
                              {res.columns.map((col) => (
                                <th
                                  key={col}
                                  className="border-b border-r last:border-r-0 border-color px-2 py-1 font-semibold whitespace-nowrap"
                                >
                                  {col}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {res.rows.slice(0, 100).map((row, rIdx) => (
                              <tr
                                key={rIdx}
                                className={
                                  rIdx % 2 === 1 ? "bg-zinc-500/5" : ""
                                }
                              >
                                {res.columns.map((col) => (
                                  <td
                                    key={col}
                                    className="border-b last:border-b-0 border-r last:border-r-0 border-color px-2 py-1 whitespace-nowrap"
                                  >
                                    {row[col] === null ||
                                    row[col] === undefined ? (
                                      <span className="italic opacity-50">
                                        NULL
                                      </span>
                                    ) : (
                                      String(row[col])
                                    )}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="opacity-60">0 baris dikembalikan</div>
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
