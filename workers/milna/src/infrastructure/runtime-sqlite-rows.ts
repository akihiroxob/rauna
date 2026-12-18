// Only fixed table/column names supplied by the runtime repository are used in
// SQL identifiers. All state values are passed as bound parameters.
export type Row = Record<string, SqlStorageValue>;

export function rows(sql: SqlStorage, table: string): Row[] {
  return sql.exec<Row>(`SELECT * FROM ${table}`).toArray();
}

function key(row: Row, columns: readonly string[]): string {
  return JSON.stringify(columns.map(column => row[column]));
}

export function syncRows(sql: SqlStorage, table: string, keys: readonly string[], desired: readonly Row[], removeMissing = false) {
  const current = new Map(rows(sql, table).map(row => [key(row, keys), row]));
  for (const row of desired) {
    for (const value of Object.values(row)) {
      if (typeof value === "number" && !Number.isFinite(value)) throw new Error(`Non-finite value in ${table}`);
    }
    const id = key(row, keys);
    const previous = current.get(id);
    current.delete(id);
    const columns = Object.keys(row);
    // updated_at denotes a state change, not the most recent checkpoint.
    if (previous && columns.every(column => column === "updated_at" || previous[column] === row[column])) continue;
    const updates = columns.filter(column => !keys.includes(column));
    sql.exec(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})
      ON CONFLICT (${keys.join(",")}) ${updates.length ? `DO UPDATE SET ${updates.map(column => `${column}=excluded.${column}`).join(",")}` : "DO NOTHING"}`,
    ...columns.map(column => row[column]));
  }
  if (removeMissing) {
    for (const row of current.values()) {
      sql.exec(`DELETE FROM ${table} WHERE ${keys.map(column => `${column}=?`).join(" AND ")}`, ...keys.map(column => row[column]));
    }
  }
}

export function text(row: Row, field: string): string {
  const value = row[field];
  if (typeof value !== "string") throw new Error(`Invalid stored text: ${field}`);
  return value;
}

export function number(row: Row, field: string): number {
  const value = row[field];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid stored number: ${field}`);
  return value;
}

export function bool(row: Row, field: string): boolean {
  const value = number(row, field);
  if (value !== 0 && value !== 1) throw new Error(`Invalid stored boolean: ${field}`);
  return value === 1;
}

export function json<T>(row: Row, field: string): T {
  return JSON.parse(text(row, field)) as T;
}
