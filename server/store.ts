import { randomBytes } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { dbSpan } from "./trace.ts";
import type { Answers, Change, Friend, Pick, Place, Spot, Status } from "./types.ts";

export interface PlanRow {
  id: string;
  what: string;
  where: Spot;
  days: string[];
  status: Status;
  places: Place[];
  pick: Pick | null;
  change: Change | null;
  closed: string[];
  tooFew: boolean;
}

const id = (bytes: number) => randomBytes(bytes).toString("base64url");
const parse = <T>(value: unknown, fallback: T): T => (typeof value === "string" ? (JSON.parse(value) as T) : fallback);

export function openStore(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY, what TEXT NOT NULL, spot TEXT NOT NULL, days TEXT NOT NULL, status TEXT NOT NULL,
      starter_key TEXT NOT NULL, places TEXT NOT NULL DEFAULT '[]', pick TEXT, change TEXT,
      closed TEXT NOT NULL DEFAULT '[]', too_few INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS friends (
      id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES plans(id), token TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL, coming_from TEXT NOT NULL, colour INTEGER NOT NULL,
      starter INTEGER NOT NULL, answered INTEGER NOT NULL DEFAULT 0, gone INTEGER NOT NULL DEFAULT 0
    );
    -- Private to one friend. Kept apart so nothing that loads a group can load these by accident.
    CREATE TABLE IF NOT EXISTS private_answers (friend_id TEXT PRIMARY KEY REFERENCES friends(id), answers TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS private_reasons (friend_id TEXT PRIMARY KEY REFERENCES friends(id), reasons TEXT NOT NULL);
  `);

  const run = (what: string, sql: string, ...values: SQLInputValue[]) => dbSpan(what, sql, () => db.prepare(sql).run(...values));
  const get = (what: string, sql: string, ...values: SQLInputValue[]) => dbSpan(what, sql, () => db.prepare(sql).get(...values));
  const all = (what: string, sql: string, ...values: SQLInputValue[]) => dbSpan(what, sql, () => db.prepare(sql).all(...values));

  const toPlan = (r: Record<string, unknown>): PlanRow => ({
    id: r.id as string,
    what: r.what as string,
    where: JSON.parse(r.spot as string) as Spot,
    days: JSON.parse(r.days as string) as string[],
    status: r.status as Status,
    places: parse<Place[]>(r.places, []),
    pick: parse<Pick | null>(r.pick, null),
    change: parse<Change | null>(r.change, null),
    closed: parse<string[]>(r.closed, []),
    tooFew: r.too_few === 1,
  });
  const toFriend = (r: Record<string, unknown>): Friend => ({
    id: r.id as string,
    planId: r.plan_id as string,
    name: r.name as string,
    from: JSON.parse(r.coming_from as string) as Spot,
    colour: r.colour as number,
    starter: r.starter === 1,
    answered: r.answered === 1,
    out: r.gone === 1,
  });

  // A search that was running when the server stopped can't finish, so let the starter try again.
  db.prepare("UPDATE plans SET status = 'asking' WHERE status = 'working'").run();

  return {
    /** The starter key stays on the phone that made the plan, so whoever joins first can't take it over. */
    createPlan(what: string, where: Spot, days: string[]): { planId: string; starterKey: string } {
      const planId = id(6);
      const starterKey = id(18);
      run("INSERT plans", "INSERT INTO plans (id, what, spot, days, status, starter_key) VALUES (?, ?, ?, ?, 'asking', ?)", planId, what, JSON.stringify(where), JSON.stringify(days), starterKey);
      return { planId, starterKey };
    },
    plan(planId: string): PlanRow | null {
      const row = get("SELECT plans", "SELECT * FROM plans WHERE id = ?", planId);
      return row ? toPlan(row) : null;
    },
    /** Moves a plan on only if it is still where we think it is, so two taps can't start two searches. */
    moveStatus(planId: string, from: Status, to: Status): boolean {
      return run("UPDATE plans", "UPDATE plans SET status = ? WHERE id = ? AND status = ?", to, planId, from).changes === 1;
    },
    savePlaces(planId: string, places: Place[]) {
      run("UPDATE plans", "UPDATE plans SET places = ? WHERE id = ?", JSON.stringify(places), planId);
    },
    finish(planId: string, result: { pick: Pick | null; change: Change | null; tooFew: boolean; why: Map<string, string[]> }) {
      db.exec("BEGIN");
      try {
        run("UPDATE plans", "UPDATE plans SET status = ?, pick = ?, change = ?, too_few = ? WHERE id = ?",
          result.pick ? "on" : "none", result.pick ? JSON.stringify(result.pick) : null, result.change ? JSON.stringify(result.change) : null, result.tooFew ? 1 : 0, planId);
        run("DELETE private_reasons", "DELETE FROM private_reasons WHERE friend_id IN (SELECT id FROM friends WHERE plan_id = ?)", planId);
        for (const [friendId, why] of result.why) run("INSERT private_reasons", "INSERT INTO private_reasons (friend_id, reasons) VALUES (?, ?)", friendId, JSON.stringify(why));
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    saveClosed(planId: string, closed: string[]) {
      run("UPDATE plans", "UPDATE plans SET closed = ? WHERE id = ?", JSON.stringify(closed), planId);
    },
    /** New days: everyone says again when they're free. The rest of their answers are kept. */
    askAgain(planId: string, days: string[]) {
      run("UPDATE plans", "UPDATE plans SET days = ?, status = 'asking', places = '[]', pick = NULL, change = NULL, closed = '[]' WHERE id = ?", JSON.stringify(days), planId);
      run("UPDATE friends", "UPDATE friends SET answered = 0 WHERE plan_id = ? AND gone = 0", planId);
    },
    addFriend(planId: string, name: string, from: Spot, starterKey?: string): { friend: Friend; token: string } {
      const token = id(18);
      const friendId = id(8);
      const count = (get("COUNT friends", "SELECT COUNT(*) AS n FROM friends WHERE plan_id = ?", planId) as { n: number }).n;
      const starter =
        !!starterKey &&
        !!get("SELECT plans", "SELECT 1 FROM plans WHERE id = ? AND starter_key = ?", planId, starterKey) &&
        !get("SELECT friends", "SELECT 1 FROM friends WHERE plan_id = ? AND starter = 1", planId);
      run("INSERT friends", "INSERT INTO friends (id, plan_id, token, name, coming_from, colour, starter) VALUES (?, ?, ?, ?, ?, ?, ?)", friendId, planId, token, name, JSON.stringify(from), count, starter ? 1 : 0);
      return { friend: this.friend(friendId)!, token };
    },
    friend(friendId: string): Friend | null {
      const row = get("SELECT friends", "SELECT * FROM friends WHERE id = ?", friendId);
      return row ? toFriend(row) : null;
    },
    friendByToken(planId: string, token: string): Friend | null {
      const row = get("SELECT friends", "SELECT * FROM friends WHERE plan_id = ? AND token = ?", planId, token);
      return row ? toFriend(row) : null;
    },
    friends(planId: string): Friend[] {
      return all("SELECT friends", "SELECT * FROM friends WHERE plan_id = ? ORDER BY colour", planId).map(toFriend);
    },
    dropOut(friendId: string) {
      run("UPDATE friends", "UPDATE friends SET gone = 1 WHERE id = ?", friendId);
    },
    saveAnswers(friendId: string, answers: Answers) {
      run("UPSERT private_answers", "INSERT INTO private_answers (friend_id, answers) VALUES (?, ?) ON CONFLICT (friend_id) DO UPDATE SET answers = excluded.answers", friendId, JSON.stringify(answers));
    },
    markAnswered(friendId: string) {
      run("UPDATE friends", "UPDATE friends SET answered = 1 WHERE id = ?", friendId);
    },
    answersOf(friendId: string): Answers | null {
      return parse<Answers | null>(get("SELECT private_answers", "SELECT answers FROM private_answers WHERE friend_id = ?", friendId)?.answers, null);
    },
    whyFor(friendId: string): string[] {
      return parse<string[]>(get("SELECT private_reasons", "SELECT reasons FROM private_reasons WHERE friend_id = ?", friendId)?.reasons, []);
    },
    close: () => db.close(),
  };
}
export type Store = ReturnType<typeof openStore>;
