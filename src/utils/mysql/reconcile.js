import { nanoid } from "nanoid";
import { defaultBlue } from "../../data/constants";
import { autoArrange } from "../autoArrange";
import { fromMySQL } from "../importSQL/mysql";
import { getTableWidth } from "../utils";

const NEW_TABLE_GAP_X = 120;
const NEW_TABLE_GAP_Y = 260;
const INITIAL_LAYOUT_OFFSET_X = 60;
const INITIAL_LAYOUT_OFFSET_Y = 60;

function sameList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function matchByName(parsedItems, baseItems, canRename) {
  const matched = new Map();
  const usedBase = new Set();

  const claim = (parsedIndex, baseIndex) => {
    matched.set(parsedIndex, baseItems[baseIndex]);
    usedBase.add(baseIndex);
  };

  const findFreeBase = (predicate) =>
    baseItems.findIndex((item, i) => !usedBase.has(i) && predicate(item));

  parsedItems.forEach((parsed, i) => {
    const exact = findFreeBase((item) => item.name === parsed.name);
    if (exact !== -1) claim(i, exact);
  });

  parsedItems.forEach((parsed, i) => {
    if (matched.has(i)) return;
    const name = String(parsed.name).toLowerCase();
    const insensitive = findFreeBase(
      (item) => String(item.name).toLowerCase() === name,
    );
    if (insensitive !== -1) claim(i, insensitive);
  });

  const unmatchedParsed = parsedItems
    .map((_, i) => i)
    .filter((i) => !matched.has(i));
  const unmatchedBase = baseItems
    .map((_, i) => i)
    .filter((i) => !usedBase.has(i));

  unmatchedParsed.forEach((parsedIndex, position) => {
    const baseIndex = unmatchedBase[position];
    if (baseIndex === undefined) return;
    if (!canRename(parsedItems[parsedIndex], baseItems[baseIndex])) return;
    claim(parsedIndex, baseIndex);
  });

  return matched;
}

function sharesFieldName(parsedTable, baseTable) {
  const baseNames = new Set((baseTable.fields ?? []).map((f) => f.name));
  return (parsedTable.fields ?? []).some((field) => baseNames.has(field.name));
}

function mergeField(parsed, base) {
  const merged = {
    ...base,
    name: parsed.name,
    type: parsed.type,
    default: parsed.default ?? "",
    primary: Boolean(parsed.primary),
    unique: Boolean(parsed.unique),
    notNull: Boolean(parsed.notNull),
    increment: Boolean(parsed.increment),
    unsigned: Boolean(parsed.unsigned),
    comment: parsed.comment ?? "",
  };

  if (parsed.check !== undefined) merged.check = parsed.check;
  if (parsed.values !== undefined) {
    merged.values = sameList(base.values, parsed.values)
      ? base.values
      : parsed.values;
  }

  if (parsed.size !== undefined && parsed.size !== "") {
    merged.size =
      String(base.size) === String(parsed.size) ? base.size : parsed.size;
  } else {
    delete merged.size;
  }

  return merged;
}

function createField(parsed) {
  const field = {
    id: nanoid(),
    name: parsed.name,
    type: parsed.type,
    default: parsed.default ?? "",
    check: parsed.check ?? "",
    primary: Boolean(parsed.primary),
    unique: Boolean(parsed.unique),
    notNull: Boolean(parsed.notNull),
    increment: Boolean(parsed.increment),
    comment: parsed.comment ?? "",
  };

  if (parsed.size !== undefined && parsed.size !== "") field.size = parsed.size;
  if (parsed.unsigned) field.unsigned = true;
  if (parsed.values !== undefined) field.values = parsed.values;

  return field;
}

function reconcileFields(parsedFields, baseFields, fieldIdMap) {
  const matched = matchByName(parsedFields, baseFields, () => true);
  return parsedFields.map((parsed, i) => {
    const base = matched.get(i);
    const reconciled = base ? mergeField(parsed, base) : createField(parsed);
    fieldIdMap.set(parsed.id, reconciled.id);
    return reconciled;
  });
}

function reconcileIndices(parsedIndices, baseIndices) {
  return (parsedIndices ?? []).map((parsed, i) => {
    const base =
      (baseIndices ?? []).find((idx) => idx.name === parsed.name) ??
      (baseIndices ?? [])[i];
    return {
      ...base,
      id: i,
      name: parsed.name,
      unique: Boolean(parsed.unique),
      fields: sameList(base?.fields, parsed.fields)
        ? base.fields
        : parsed.fields,
    };
  });
}

function reconcileUniqueConstraints(parsedConstraints, baseConstraints) {
  return (parsedConstraints ?? []).map((parsed, i) => {
    const base =
      (baseConstraints ?? []).find((c) => c.name === parsed.name) ??
      (baseConstraints ?? [])[i];
    return {
      ...base,
      id: i,
      name: parsed.name,
      fields: sameList(base?.fields, parsed.fields)
        ? base.fields
        : parsed.fields,
    };
  });
}

function placeNewTables(tables, relationships) {
  const unplaced = tables.filter((table) => table.x === undefined);
  if (!unplaced.length) return;

  const placed = tables.filter((table) => table.x !== undefined);
  if (!placed.length) {
    const positions = autoArrange(
      tables,
      relationships,
      { showComments: false },
      { direction: "LR" },
    );
    const posMap = new Map(positions.map((pos) => [pos.id, pos]));
    tables.forEach((table) => {
      const pos = posMap.get(table.id);
      if (pos) {
        table.x = Math.round(pos.x + INITIAL_LAYOUT_OFFSET_X);
        table.y = Math.round(pos.y + INITIAL_LAYOUT_OFFSET_Y);
      }
    });
    return;
  }

  const x =
    Math.max(...placed.map((table) => table.x + getTableWidth(table))) +
    NEW_TABLE_GAP_X;
  const y = Math.min(...placed.map((table) => table.y));

  unplaced.forEach((table, i) => {
    table.x = x;
    table.y = y + i * NEW_TABLE_GAP_Y;
  });
}

function normalizeRelationship(rel) {
  return {
    startTableId: rel.startTableId,
    endTableId: rel.endTableId,
    fields:
      Array.isArray(rel.fields) && rel.fields.length
        ? rel.fields
        : [{ startFieldId: rel.startFieldId, endFieldId: rel.endFieldId }],
  };
}

function endpointSignature(rel) {
  const pairs = rel.fields
    .map((pair) => `${pair.startFieldId}>${pair.endFieldId}`)
    .join(",");
  return `${rel.startTableId}|${rel.endTableId}|${pairs}`;
}

function sameRelationshipFields(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return false;
  }
  return a.every(
    (pair, i) =>
      pair.startFieldId === b[i].startFieldId &&
      pair.endFieldId === b[i].endFieldId,
  );
}

function reconcileRelationships(
  parsedRelationships,
  baseRelationships,
  tableIdMap,
  fieldIdMap,
) {
  const available = baseRelationships.slice();
  const take = (predicate) => {
    const index = available.findIndex(predicate);
    if (index === -1) return null;
    return available.splice(index, 1)[0];
  };

  return parsedRelationships
    .map((parsed) => {
      const startTableId = tableIdMap.get(parsed.startTableId);
      const endTableId = tableIdMap.get(parsed.endTableId);
      if (!startTableId || !endTableId) return null;

      const mappedFields = (parsed.fields ?? [])
        .map((pair) => ({
          startFieldId: fieldIdMap.get(pair.startFieldId),
          endFieldId: fieldIdMap.get(pair.endFieldId),
        }))
        .filter((pair) => pair.startFieldId && pair.endFieldId);

      if (!mappedFields.length) return null;

      const signature = endpointSignature({
        startTableId,
        endTableId,
        fields: mappedFields,
      });

      const base =
        take((rel) => rel.name === parsed.name) ??
        take(
          (rel) => endpointSignature(normalizeRelationship(rel)) === signature,
        );

      const fields = sameRelationshipFields(base?.fields, mappedFields)
        ? base.fields
        : mappedFields;

      return {
        ...base,
        id: base?.id ?? nanoid(),
        name: parsed.name,
        startTableId,
        endTableId,
        fields,
        startFieldId: fields[0].startFieldId,
        endFieldId: fields[0].endFieldId,
        cardinality: parsed.cardinality,
        updateConstraint: parsed.updateConstraint,
        deleteConstraint: parsed.deleteConstraint,
      };
    })
    .filter(Boolean);
}

export function reconcileMySQL(ast, base, database) {
  const baseTables = base?.tables ?? [];
  const parsed = fromMySQL(ast, database, baseTables);
  const tableIdMap = new Map();
  const fieldIdMap = new Map();

  const matched = matchByName(parsed.tables, baseTables, sharesFieldName);

  const tables = parsed.tables.map((parsedTable, i) => {
    const baseTable = matched.get(i);
    if (baseTable) {
      tableIdMap.set(parsedTable.id, baseTable.id);
      return {
        ...baseTable,
        name: parsedTable.name,
        comment: parsedTable.comment ?? "",
        fields: reconcileFields(
          parsedTable.fields ?? [],
          baseTable.fields ?? [],
          fieldIdMap,
        ),
        indices: reconcileIndices(parsedTable.indices, baseTable.indices),
        uniqueConstraints: reconcileUniqueConstraints(
          parsedTable.uniqueConstraints,
          baseTable.uniqueConstraints,
        ),
      };
    }

    const newTableId = nanoid();
    tableIdMap.set(parsedTable.id, newTableId);
    const fields = (parsedTable.fields ?? []).map((f) => {
      const created = createField(f);
      fieldIdMap.set(f.id, created.id);
      return created;
    });

    return {
      id: newTableId,
      name: parsedTable.name,
      comment: parsedTable.comment ?? "",
      color: parsedTable.color ?? defaultBlue,
      fields,
      indices: (parsedTable.indices ?? []).map((idx, idxPos) => ({
        id: idxPos,
        name: idx.name,
        fields: idx.fields,
        unique: Boolean(idx.unique),
      })),
      uniqueConstraints: (parsedTable.uniqueConstraints ?? []).map(
        (c, cPos) => ({
          id: cPos,
          name: c.name,
          fields: c.fields,
        }),
      ),
      locked: false,
      collapsed: false,
    };
  });

  const relationships = reconcileRelationships(
    parsed.relationships ?? [],
    base?.relationships ?? [],
    tableIdMap,
    fieldIdMap,
  );

  placeNewTables(tables, relationships);

  return {
    tables,
    relationships,
    enums: base?.enums ?? [],
  };
}
