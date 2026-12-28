import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Input, Select, Banner } from "@douyinfe/semi-ui";
import { IconPlay, IconRefresh } from "@douyinfe/semi-icons";
import { useDiagram } from "../../hooks";
import { runMySQLSandbox } from "../../utils/mysql/runner";
import {
  buildActivitySteps,
  emitActivitySequence,
  parseTriggerGraph,
} from "../../utils/mysql/activity";

function formatSqlValue(value, field) {
  const trimmed = String(value ?? "").trim();
  if (trimmed === "") {
    return field.notNull ? "''" : "NULL";
  }

  const upper = trimmed.toUpperCase();
  if (upper === "NULL" || upper === "NOW()" || upper === "CURRENT_TIMESTAMP") {
    return upper;
  }

  const type = String(field.type ?? "").toUpperCase();
  const isNumeric =
    /^(INT|INTEGER|BIGINT|SMALLINT|TINYINT|MEDIUMINT|DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL|BIT)$/.test(
      type,
    );

  if (isNumeric && !Number.isNaN(Number(trimmed))) {
    return trimmed;
  }

  return `'${trimmed.replace(/'/g, "''")}'`;
}

export default function MySQLDataPanel({ triggerSql = "" }) {
  const { tables } = useDiagram();
  const [selectedTableId, setSelectedTableId] = useState(tables[0]?.id ?? null);
  const [values, setValues] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [loadingRows, setLoadingRows] = useState(false);
  const [tablePreview, setTablePreview] = useState(null);
  const [feedback, setFeedback] = useState(null);

  const loadTableRows = useCallback(async (tableName) => {
    if (!tableName) return;
    setLoadingRows(true);
    try {
      const payload = await runMySQLSandbox(
        `SELECT * FROM \`${tableName}\` LIMIT 20;`,
      );
      const first = payload?.results?.[0];
      if (first?.status === "rows") {
        setTablePreview({
          columns: first.columns,
          rows: first.rows,
          durationMs: first.durationMs,
        });
      }
    } catch {
      // ignore preview errors silently
    } finally {
      setLoadingRows(false);
    }
  }, []);

  useEffect(() => {
    if (!tables.length) {
      setSelectedTableId(null);
      return;
    }
    if (!tables.some((t) => t.id === selectedTableId)) {
      setSelectedTableId(tables[0].id);
    }
  }, [tables, selectedTableId]);

  const activeTable = useMemo(
    () => tables.find((t) => t.id === selectedTableId) ?? null,
    [tables, selectedTableId],
  );

  useEffect(() => {
    if (!activeTable) {
      setValues({});
      return;
    }
    const defaults = {};
    (activeTable.fields ?? []).forEach((field) => {
      if (field.increment) return;
      if (field.default && field.default !== "") {
        defaults[field.name] = String(field.default).replace(/^'|'$/g, "");
      } else if (Array.isArray(field.values) && field.values.length > 0) {
        defaults[field.name] = String(field.values[0]);
      } else {
        defaults[field.name] = "";
      }
    });
    setValues(defaults);
    setFeedback(null);
    setTablePreview(null);
  }, [activeTable]);

  const generatedSql = useMemo(() => {
    if (!activeTable) return "";
    const fields = (activeTable.fields ?? []).filter((f) => !f.increment);
    const colsToInclude = fields.filter((f) => {
      const v = values[f.name];
      if (v !== undefined && String(v).trim() !== "") return true;
      return f.notNull && !f.default;
    });
    if (!colsToInclude.length) return "";
    const colList = colsToInclude.map((f) => `\`${f.name}\``).join(", ");
    const valList = colsToInclude
      .map((f) => formatSqlValue(values[f.name], f))
      .join(", ");
    return `INSERT INTO \`${activeTable.name}\` (${colList}) VALUES (${valList});`;
  }, [activeTable, values]);

  const handleInsert = async () => {
    if (!activeTable || !generatedSql) return;

    setSubmitting(true);
    setFeedback(null);
    const triggerGraph = parseTriggerGraph(triggerSql);

    try {
      const payload = await runMySQLSandbox(generatedSql);
      const firstResult = payload?.results?.[0];
      const hasError = firstResult?.status === "error";

      const steps = buildActivitySteps(generatedSql, triggerGraph, hasError);
      emitActivitySequence(steps, 420);

      if (hasError) {
        setFeedback({
          type: "error",
          message: firstResult.message,
          engine: payload.engine,
        });
      } else {
        const triggered = steps
          .filter((s) => s.type === "trigger")
          .map((s) => s.tableName);
        setFeedback({
          type: "success",
          message: triggered.length
            ? `Data masuk ke \`${activeTable.name}\` & memicu trigger ke: ${triggered.join(", ")}`
            : `Data berhasil masuk ke \`${activeTable.name}\``,
          engine: payload.engine,
        });
        loadTableRows(activeTable.name);
      }
    } catch (err) {
      emitActivitySequence([{ tableName: activeTable.name, type: "error" }]);
      setFeedback({
        type: "error",
        message: err?.message ?? "Gagal menjalankan INSERT",
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (!tables.length) {
    return (
      <div className="p-4 text-xs opacity-70">
        Belum ada tabel di diagram. Tambahkan tabel lewat tab <b>MySQL</b>{" "}
        terlebih dahulu untuk memasukkan data.
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto p-3 gap-3 text-xs">
      <div>
        <div className="font-medium mb-1 opacity-80">Pilih Tabel</div>
        <Select
          size="small"
          style={{ width: "100%" }}
          value={selectedTableId}
          onChange={setSelectedTableId}
          optionList={tables.map((t) => ({
            value: t.id,
            label: t.name,
          }))}
        />
      </div>

      {activeTable && (
        <div className="space-y-2">
          {(activeTable.fields ?? []).map((field) => {
            if (field.increment) {
              return (
                <div
                  key={field.id}
                  className="flex items-center justify-between opacity-50 px-1"
                >
                  <span>{field.name}</span>
                  <span>AUTO_INCREMENT</span>
                </div>
              );
            }

            const hasEnum =
              Array.isArray(field.values) && field.values.length > 0;

            return (
              <div key={field.id}>
                <div className="flex items-center justify-between mb-0.5">
                  <label className="font-medium">
                    {field.name}
                    {field.notNull && (
                      <span className="text-red-500 ms-0.5">*</span>
                    )}
                  </label>
                  <span className="opacity-50">{field.type}</span>
                </div>
                {hasEnum ? (
                  <Select
                    size="small"
                    style={{ width: "100%" }}
                    value={values[field.name] ?? ""}
                    onChange={(val) =>
                      setValues((prev) => ({ ...prev, [field.name]: val }))
                    }
                    optionList={field.values.map((v) => ({
                      value: String(v),
                      label: String(v),
                    }))}
                  />
                ) : (
                  <Input
                    size="small"
                    placeholder={
                      field.default ? `Default: ${field.default}` : field.type
                    }
                    value={values[field.name] ?? ""}
                    onChange={(val) =>
                      setValues((prev) => ({ ...prev, [field.name]: val }))
                    }
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {generatedSql && (
        <pre className="p-2 rounded border border-color overflow-x-auto text-[11px] opacity-80 whitespace-pre-wrap">
          {generatedSql}
        </pre>
      )}

      <div className="flex gap-2">
        <Button
          type="primary"
          icon={<IconPlay />}
          loading={submitting}
          disabled={!generatedSql}
          onClick={handleInsert}
          className="flex-1"
        >
          Insert &amp; Simulasikan
        </Button>
        <Button
          icon={<IconRefresh />}
          loading={loadingRows}
          disabled={!activeTable}
          onClick={() => loadTableRows(activeTable?.name)}
          title="Lihat data tabel (SELECT * LIMIT 20)"
        >
          Lihat
        </Button>
      </div>

      {tablePreview && (
        <div className="rounded border border-color p-2">
          <div className="flex items-center justify-between mb-1 opacity-75">
            <span className="font-medium">
              {activeTable?.name} ({tablePreview.rows.length} baris)
            </span>
            <span>{tablePreview.durationMs}ms</span>
          </div>
          {tablePreview.columns.length > 0 ? (
            <div className="overflow-auto max-h-[180px] rounded border border-color">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-zinc-200/80 dark:bg-zinc-800">
                  <tr>
                    {tablePreview.columns.map((col) => (
                      <th
                        key={col}
                        className="border-b border-r last:border-r-0 border-color px-1.5 py-0.5 font-semibold whitespace-nowrap"
                      >
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tablePreview.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className={rIdx % 2 === 1 ? "bg-zinc-500/5" : ""}
                    >
                      {tablePreview.columns.map((col) => (
                        <td
                          key={col}
                          className="border-b last:border-b-0 border-r last:border-r-0 border-color px-1.5 py-0.5 whitespace-nowrap"
                        >
                          {row[col] === null || row[col] === undefined ? (
                            <span className="italic opacity-50">NULL</span>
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
            <div className="opacity-60">Tabel masih kosong</div>
          )}
        </div>
      )}

      {feedback && (
        <Banner
          type={feedback.type === "error" ? "danger" : "success"}
          closeIcon={null}
          description={
            <div>
              <div>{feedback.message}</div>
              {feedback.engine && (
                <div className="opacity-70 mt-0.5">
                  Engine:{" "}
                  {feedback.engine === "mysql" ? "MySQL Docker" : "AlaSQL"}
                </div>
              )}
            </div>
          }
          className="text-xs"
        />
      )}

      <div className="opacity-60 text-[11px] leading-relaxed">
        Tip: Warna hijau = tabel tujuan <code>INSERT</code>, warna kuning/amber
        = tabel yang ikut terpengaruh oleh <code>TRIGGER</code>.
      </div>
    </div>
  );
}
