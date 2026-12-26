/** Keeps every plan in one file on this computer. */
import { DatabaseSync } from "node:sqlite";
import { makeStore } from "./store.ts";

export function openStore(file: string) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  const store = makeStore({
    exec: (sql) => db.exec(sql),
    all: (sql, values) => db.prepare(sql).all(...values),
    together(work) {
      db.exec("BEGIN");
      try {
        work();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  });
  return { ...store, close: () => db.close() };
}
