/**
 * In-memory stand-in for the generated Prisma client.
 *
 * The auth tests must exercise the REAL chain — lib/auth.ts, the real
 * better-auth prisma adapter, the real route guard — without a Postgres
 * server. This double implements exactly the delegate surface that adapter
 * uses (`create`, `findFirst`, `findMany`, `count`, `update`, `updateMany`,
 * `delete`, `deleteMany`, `$transaction`) with Prisma's `where` / `select`
 * semantics, plus the two error codes better-auth branches on:
 *
 *   - P2025 "record not found" (update/delete on a missing row)
 *   - P2002 unique violation (users.email_key)
 *
 * Relations are resolved for the handful the auth code selects
 * (user.accounts, user.sessions, session.user, account.user).
 */

import { randomUUID } from "node:crypto";

export type Row = Record<string, unknown>;

type ModelName = "user" | "account" | "session" | "verification" | "jwks";

interface Relation {
  model: ModelName;
  local: string;
  foreign: string;
  many: boolean;
}

const RELATIONS: Record<string, Record<string, Relation>> = {
  user: {
    accounts: { model: "account", local: "id", foreign: "userId", many: true },
    sessions: { model: "session", local: "id", foreign: "userId", many: true },
  },
  account: { user: { model: "user", local: "userId", foreign: "id", many: false } },
  session: { user: { model: "user", local: "userId", foreign: "id", many: false } },
};

const DEFAULTS: Record<string, () => Row> = {
  user: () => ({
    emailVerified: false,
    isAdmin: false,
    role: "user",
    locale: "fr",
    createdAt: new Date(),
    updatedAt: new Date(),
  }),
  account: () => ({ createdAt: new Date(), updatedAt: new Date() }),
  session: () => ({ createdAt: new Date(), updatedAt: new Date() }),
  verification: () => ({ createdAt: new Date(), updatedAt: new Date() }),
  jwks: () => ({ createdAt: new Date() }),
};

/** Columns the real schema declares unique. */
const UNIQUE: Record<string, string[]> = {
  user: ["email"],
  session: ["token"],
};

function prismaError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function compare(a: unknown, b: unknown, insensitive: boolean): boolean {
  if (insensitive && typeof a === "string" && typeof b === "string") {
    return a.toLowerCase() === b.toLowerCase();
  }
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return a === b;
}

function matchesCondition(value: unknown, condition: unknown, insensitive: boolean): boolean {
  if (condition === null) return value === null || value === undefined;
  if (condition instanceof Date || typeof condition !== "object") {
    return compare(value, condition, insensitive);
  }

  const cond = condition as Record<string, unknown>;
  if ("equals" in cond) return compare(value, cond.equals, insensitive);
  if ("not" in cond) {
    const not = cond.not;
    if (not !== null && typeof not === "object" && !(not instanceof Date)) {
      return !matchesCondition(value, not, insensitive);
    }
    return !compare(value, not, insensitive);
  }
  if ("in" in cond) {
    return (cond.in as unknown[]).some((v) => compare(value, v, insensitive));
  }
  if ("notIn" in cond) {
    return !(cond.notIn as unknown[]).some((v) => compare(value, v, insensitive));
  }
  if ("contains" in cond) {
    return (
      typeof value === "string" &&
      (insensitive ? value.toLowerCase() : value).includes(
        insensitive ? String(cond.contains).toLowerCase() : String(cond.contains),
      )
    );
  }
  if ("startsWith" in cond) {
    return (
      typeof value === "string" &&
      (insensitive ? value.toLowerCase() : value).startsWith(
        insensitive ? String(cond.startsWith).toLowerCase() : String(cond.startsWith),
      )
    );
  }
  if ("endsWith" in cond) {
    return (
      typeof value === "string" &&
      (insensitive ? value.toLowerCase() : value).endsWith(
        insensitive ? String(cond.endsWith).toLowerCase() : String(cond.endsWith),
      )
    );
  }
  for (const [operator, bound] of [
    ["lt", cond.lt],
    ["lte", cond.lte],
    ["gt", cond.gt],
    ["gte", cond.gte],
  ] as const) {
    if (operator in cond) {
      const left = value instanceof Date ? value.getTime() : (value as number);
      const right = bound instanceof Date ? bound.getTime() : (bound as number);
      if (operator === "lt") return left < right;
      if (operator === "lte") return left <= right;
      if (operator === "gt") return left > right;
      return left >= right;
    }
  }
  return false;
}

function matches(row: Row, where: unknown): boolean {
  if (!where || typeof where !== "object") return true;
  for (const [key, condition] of Object.entries(where as Record<string, unknown>)) {
    if (key === "AND" || key === "OR" || key === "NOT") {
      const clauses = Array.isArray(condition) ? condition : [condition];
      const test = (clause: unknown) => matches(row, clause);
      if (key === "AND" && !clauses.every(test)) return false;
      if (key === "OR" && !clauses.some(test)) return false;
      if (key === "NOT" && clauses.some(test)) return false;
      continue;
    }
    const insensitive =
      typeof condition === "object" &&
      condition !== null &&
      (condition as { mode?: string }).mode === "insensitive";
    if (!matchesCondition(row[key], condition, insensitive)) return false;
  }
  return true;
}

interface FakeDb extends Record<ModelName, Model> {}

class Model {
  rows: Row[] = [];

  constructor(
    readonly name: string,
    private readonly db: FakeDb,
  ) {}

  private filter(where?: unknown, orderBy?: unknown): Row[] {
    const rows = this.rows.filter((row) => matches(row, where));
    if (!orderBy) return rows;
    const entries = Array.isArray(orderBy) ? orderBy : [orderBy];
    return [...rows].sort((a, b) => {
      for (const entry of entries as Record<string, "asc" | "desc">[]) {
        for (const [field, direction] of Object.entries(entry)) {
          const left = a[field];
          const right = b[field];
          if (left === right) continue;
          const less =
            left instanceof Date && right instanceof Date
              ? left.getTime() < right.getTime()
              : String(left) < String(right);
          return (less ? -1 : 1) * (direction === "desc" ? -1 : 1);
        }
      }
      return 0;
    });
  }

  private project(row: Row, select?: unknown): Row {
    if (!select || typeof select !== "object") return { ...row };
    const out: Row = {};
    for (const [key, selected] of Object.entries(select as Record<string, unknown>)) {
      const relation = RELATIONS[this.name]?.[key];
      if (relation) {
        const related = this.db[relation.model]!.rows.filter(
          (candidate) => candidate[relation.foreign] === row[relation.local],
        );
        const shaped = related.map((candidate) =>
          this.db[relation.model]!.project(
            candidate,
            typeof selected === "object" && selected !== null
              ? (selected as { select?: unknown }).select
              : undefined,
          ),
        );
        const limited =
          typeof selected === "object" &&
          selected !== null &&
          typeof (selected as { take?: number }).take === "number"
            ? shaped.slice(0, (selected as { take: number }).take)
            : shaped;
        out[key] = relation.many ? limited : (limited[0] ?? null);
        continue;
      }
      if (selected === true || selected === undefined) out[key] = row[key];
    }
    return out;
  }

  async create(args: { data: Row; select?: unknown }): Promise<Row> {
    const row: Row = {
      id: randomUUID(),
      ...(DEFAULTS[this.name]?.() ?? {}),
      ...args.data,
    };
    for (const field of UNIQUE[this.name] ?? []) {
      if (row[field] !== undefined && this.rows.some((r) => r[field] === row[field])) {
        throw prismaError(
          "P2002",
          `Unique constraint failed on the fields: (\`${field}\`)`,
        );
      }
    }
    this.rows.push(row);
    return this.project(row, args.select);
  }

  async findFirst(args?: { where?: unknown; select?: unknown; orderBy?: unknown }) {
    const row = this.filter(args?.where, args?.orderBy)[0];
    return row ? this.project(row, args?.select) : null;
  }

  async findMany(args?: {
    where?: unknown;
    select?: unknown;
    orderBy?: unknown;
    take?: number;
    skip?: number;
  }): Promise<Row[]> {
    let rows = this.filter(args?.where, args?.orderBy);
    if (args?.skip) rows = rows.slice(args.skip);
    if (args?.take) rows = rows.slice(0, args.take);
    return rows.map((row) => this.project(row, args?.select));
  }

  async count(args?: { where?: unknown }): Promise<number> {
    return this.filter(args?.where).length;
  }

  async update(args: { where?: unknown; data: Row; select?: unknown }): Promise<Row> {
    const row = this.filter(args.where)[0];
    if (!row) throw prismaError("P2025", "No record was found for an update.");
    Model.apply(row, args.data);
    return this.project(row, args.select);
  }

  async updateMany(args: { where?: unknown; data: Row }): Promise<{ count: number }> {
    const rows = this.filter(args.where);
    for (const row of rows) Model.apply(row, args.data);
    return { count: rows.length };
  }

  async delete(args: { where?: unknown; select?: unknown }): Promise<Row> {
    const row = this.filter(args.where)[0];
    if (!row) throw prismaError("P2025", "No record was found for a delete.");
    this.rows.splice(this.rows.indexOf(row), 1);
    return this.project(row, args.select);
  }

  async deleteMany(args?: { where?: unknown }): Promise<{ count: number }> {
    const doomed = this.filter(args?.where);
    this.rows = this.rows.filter((row) => !doomed.includes(row));
    return { count: doomed.length };
  }

  private static apply(row: Row, data: Row): void {
    for (const [field, value] of Object.entries(data)) {
      if (value !== null && typeof value === "object" && !(value instanceof Date)) {
        const atomic = value as { increment?: number; decrement?: number };
        if (typeof atomic.increment === "number") {
          row[field] = (row[field] as number) + atomic.increment;
          continue;
        }
        if (typeof atomic.decrement === "number") {
          row[field] = (row[field] as number) - atomic.decrement;
          continue;
        }
      }
      row[field] = value;
    }
    if ("updatedAt" in row && !("updatedAt" in data)) row.updatedAt = new Date();
  }
}

export type FakePrisma = FakeDb & {
  $transaction: <T>(cb: (tx: FakeDb) => Promise<T>) => Promise<T>;
  $connect: () => Promise<void>;
  $disconnect: () => Promise<void>;
  $reset: () => void;
  $rows: (model: ModelName) => Row[];
};

const MODELS: ModelName[] = ["user", "account", "session", "verification", "jwks"];

export function createFakePrisma(): FakePrisma {
  const db = {} as FakePrisma;
  for (const model of MODELS) {
    db[model] = new Model(model, db);
  }
  db.$transaction = async (cb) => cb(db);
  db.$connect = async () => {};
  db.$disconnect = async () => {};
  db.$reset = () => {
    for (const model of MODELS) {
      db[model].rows = [];
    }
  };
  db.$rows = (model) => db[model].rows;
  return db;
}

let shared: FakePrisma | undefined;

/**
 * One instance per test module: `lib/auth.ts` builds its own client and
 * `lib/prisma.ts` builds another, and both must see the same rows.
 */
export function getSharedFakePrisma(): FakePrisma {
  shared ??= createFakePrisma();
  return shared;
}
