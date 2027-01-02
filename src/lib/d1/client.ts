import { getCloudflareContext } from "@opennextjs/cloudflare";

export interface D1Binding {
  prepare(query: string): D1PreparedStatementLike;
}

interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run(): Promise<{ success: boolean; meta?: Record<string, unknown> }>;
}

const JSON_OBJECT_COLS: Record<string, Set<string>> = {
  venues: new Set(["description_i18n"]),
  admin_users: new Set(["permissions"]),
  site_settings: new Set(["value"]),
};

const JSON_ARRAY_COLS: Record<string, Set<string>> = {
  venues: new Set(["images"]),
  blog_posts: new Set(["keywords"]),
  djs: new Set(["genres"]),
  active_djs: new Set(["genres"]),
  dj_stats: new Set(["genres"]),
};

const BOOL_COLS: Record<string, Set<string>> = {
  admin_users: new Set(["is_active"]),
  djs: new Set(["is_active"]),
  dj_stats: new Set(["is_active"]),
  bookings: new Set(["whatsapp_sent"]),
};

const UUID_PK_TABLES = new Set([
  "venues",
  "admin_users",
  "admin_sessions",
  "blog_posts",
  "bookings",
  "employee_profiles",
  "venue_reviews",
]);

const HAS_CREATED_AT = new Set([
  "venues",
  "admin_users",
  "admin_sessions",
  "blog_posts",
  "bookings",
  "djs",
  "votes",
  "employee_profiles",
  "venue_reviews",
]);

const HAS_UPDATED_AT = new Set([
  "venues",
  "admin_users",
  "blog_posts",
  "bookings",
  "djs",
  "employee_profiles",
  "site_settings",
  "venue_reviews",
]);

function safeIdent(ident: string): string {
  const cleaned = ident.trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned)) {
    throw new Error(`Invalid SQL identifier: ${ident}`);
  }
  return cleaned;
}

function deserializeRow(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  const jsonObj = JSON_OBJECT_COLS[table];
  const jsonArr = JSON_ARRAY_COLS[table];
  const bools = BOOL_COLS[table];

  for (const key of Object.keys(out)) {
    const val = out[key];
    if (jsonObj?.has(key) && typeof val === "string") {
      try {
        out[key] = JSON.parse(val);
      } catch {
        out[key] = {};
      }
    } else if (jsonArr?.has(key)) {
      if (typeof val === "string") {
        try {
          const parsed = JSON.parse(val);
          out[key] = Array.isArray(parsed) ? parsed : [];
        } catch {
          out[key] = [];
        }
      } else if (val == null) {
        out[key] = [];
      }
    } else if (bools?.has(key) && val != null) {
      out[key] = Boolean(val);
    }
  }
  return out;
}

function serializeValue(table: string, col: string, val: unknown): unknown {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (JSON_OBJECT_COLS[table]?.has(col)) {
    return typeof val === "string" ? val : JSON.stringify(val);
  }
  if (JSON_ARRAY_COLS[table]?.has(col)) {
    return typeof val === "string" ? val : JSON.stringify(Array.isArray(val) ? val : []);
  }
  if (BOOL_COLS[table]?.has(col) || typeof val === "boolean") {
    return val ? 1 : 0;
  }
  return val;
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseOrClause(clause: string, params: unknown[]): string {
  const firstDot = clause.indexOf(".");
  if (firstDot === -1) return "1=1";
  const col = safeIdent(clause.slice(0, firstDot));
  const rest = clause.slice(firstDot + 1);

  if (rest === "is.null") return `${col} IS NULL`;
  if (rest === "not.is.null") return `${col} IS NOT NULL`;

  if (rest.startsWith("not.in.(") && rest.endsWith(")")) {
    const inner = rest.slice("not.in.(".length, -1);
    const items = inner.split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
    if (items.length === 0) return "1=1";
    params.push(...items);
    return `${col} NOT IN (${items.map(() => "?").join(",")})`;
  }
  if (rest.startsWith("in.(") && rest.endsWith(")")) {
    const inner = rest.slice("in.(".length, -1);
    const items = inner.split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
    if (items.length === 0) return "1=0";
    params.push(...items);
    return `${col} IN (${items.map(() => "?").join(",")})`;
  }

  const secondDot = rest.indexOf(".");
  if (secondDot === -1) return "1=1";
  const op = rest.slice(0, secondDot);
  const rawVal = rest.slice(secondDot + 1);

  switch (op) {
    case "eq":
      params.push(rawVal);
      return `${col} = ?`;
    case "neq":
      params.push(rawVal);
      return `${col} != ?`;
    case "ilike":
      params.push(rawVal.replace(/\*/g, "%"));
      return `LOWER(${col}) LIKE LOWER(?)`;
    case "like":
      params.push(rawVal.replace(/\*/g, "%"));
      return `${col} LIKE ?`;
    case "gt":
      params.push(rawVal);
      return `${col} > ?`;
    case "gte":
      params.push(rawVal);
      return `${col} >= ?`;
    case "lt":
      params.push(rawVal);
      return `${col} < ?`;
    case "lte":
      params.push(rawVal);
      return `${col} <= ?`;
    default:
      return "1=1";
  }
}

export interface QueryResult<T = any> {
  data: T;
  error: { message: string; code?: string; details?: string } | null;
  count?: number | null;
}

class D1QueryBuilder<T = any> implements PromiseLike<QueryResult<T>> {
  private dbProvider: () => Promise<D1Binding>;
  private table: string;
  private op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private selectRaw = "*";
  private wantCount = false;
  private headOnly = false;
  private wheres: { sql: string; params: unknown[] }[] = [];
  private orders: string[] = [];
  private limitVal: number | null = null;
  private offsetVal: number | null = null;
  private singleMode: "none" | "single" | "maybeSingle" = "none";
  private payload: unknown = null;
  private returningSelect = false;

  constructor(dbProvider: () => Promise<D1Binding>, table: string) {
    this.dbProvider = dbProvider;
    this.table = safeIdent(table);
  }

  select(columns = "*", options?: { count?: "exact" | "planned" | "estimated"; head?: boolean }): this {
    if (this.op === "select") {
      this.selectRaw = columns;
      this.wantCount = Boolean(options?.count);
      this.headOnly = Boolean(options?.head);
    } else {
      this.returningSelect = true;
      this.selectRaw = columns;
    }
    return this;
  }

  insert(values: Record<string, unknown> | Record<string, unknown>[]): this {
    this.op = "insert";
    this.payload = values;
    return this;
  }

  upsert(values: Record<string, unknown> | Record<string, unknown>[]): this {
    this.op = "upsert";
    this.payload = values;
    return this;
  }

  update(values: Record<string, unknown>): this {
    this.op = "update";
    this.payload = values;
    return this;
  }

  delete(): this {
    this.op = "delete";
    return this;
  }

  eq(col: string, val: unknown): this {
    const c = safeIdent(col);
    this.wheres.push({ sql: `${c} = ?`, params: [serializeValue(this.table, c, val)] });
    return this;
  }

  neq(col: string, val: unknown): this {
    const c = safeIdent(col);
    this.wheres.push({ sql: `${c} != ?`, params: [serializeValue(this.table, c, val)] });
    return this;
  }

  gt(col: string, val: unknown): this {
    const c = safeIdent(col);
    this.wheres.push({ sql: `${c} > ?`, params: [val] });
    return this;
  }

  gte(col: string, val: unknown): this {
    const c = safeIdent(col);
    this.wheres.push({ sql: `${c} >= ?`, params: [val] });
    return this;
  }

  lt(col: string, val: unknown): this {
    const c = safeIdent(col);
    this.wheres.push({ sql: `${c} < ?`, params: [val] });
    return this;
  }

  lte(col: string, val: unknown): this {
    const c = safeIdent(col);
    this.wheres.push({ sql: `${c} <= ?`, params: [val] });
    return this;
  }

  is(col: string, val: unknown): this {
    const c = safeIdent(col);
    if (val === null) {
      this.wheres.push({ sql: `${c} IS NULL`, params: [] });
    } else if (typeof val === "boolean") {
      this.wheres.push({ sql: `${c} = ?`, params: [val ? 1 : 0] });
    } else {
      this.wheres.push({ sql: `${c} IS ?`, params: [val] });
    }
    return this;
  }

  in(col: string, vals: unknown[]): this {
    const c = safeIdent(col);
    if (!vals || vals.length === 0) {
      this.wheres.push({ sql: "1=0", params: [] });
      return this;
    }
    this.wheres.push({
      sql: `${c} IN (${vals.map(() => "?").join(",")})`,
      params: vals.map((v) => serializeValue(this.table, c, v)),
    });
    return this;
  }

  not(col: string, operator: string, val: unknown): this {
    const c = safeIdent(col);
    if (operator === "is" && val === null) {
      this.wheres.push({ sql: `${c} IS NOT NULL`, params: [] });
    } else if (operator === "in") {
      const str = String(val).replace(/^\(|\)$/g, "");
      const items = str.split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
      if (items.length > 0) {
        this.wheres.push({ sql: `${c} NOT IN (${items.map(() => "?").join(",")})`, params: items });
      }
    } else if (operator === "eq") {
      this.wheres.push({ sql: `${c} != ?`, params: [serializeValue(this.table, c, val)] });
    }
    return this;
  }

  ilike(col: string, pattern: string): this {
    const c = safeIdent(col);
    this.wheres.push({ sql: `LOWER(${c}) LIKE LOWER(?)`, params: [pattern] });
    return this;
  }

  contains(col: string, vals: unknown[]): this {
    const c = safeIdent(col);
    for (const v of vals || []) {
      this.wheres.push({ sql: `LOWER(${c}) LIKE LOWER(?)`, params: [`%"${String(v)}"%`] });
    }
    return this;
  }

  like(col: string, pattern: string): this {
    const c = safeIdent(col);
    this.wheres.push({ sql: `${c} LIKE ?`, params: [pattern] });
    return this;
  }

  or(expr: string): this {
    const parts = splitTopLevelCommas(expr);
    const params: unknown[] = [];
    const sqls = parts.map((p) => parseOrClause(p, params));
    if (sqls.length > 0) {
      this.wheres.push({ sql: `(${sqls.join(" OR ")})`, params });
    }
    return this;
  }

  order(col: string, options?: { ascending?: boolean; nullsFirst?: boolean }): this {
    const c = safeIdent(col);
    const dir = options?.ascending === false ? "DESC" : "ASC";
    this.orders.push(`${c} ${dir}`);
    return this;
  }

  limit(n: number): this {
    this.limitVal = n;
    return this;
  }

  range(from: number, to: number): this {
    this.offsetVal = Math.max(0, from);
    this.limitVal = Math.max(0, to - from + 1);
    return this;
  }

  single(): this {
    this.singleMode = "single";
    return this;
  }

  maybeSingle(): this {
    this.singleMode = "maybeSingle";
    return this;
  }

  private buildWhere(): { clause: string; params: unknown[] } {
    if (this.wheres.length === 0) return { clause: "", params: [] };
    const params: unknown[] = [];
    const sqls = this.wheres.map((w) => {
      params.push(...w.params);
      return w.sql;
    });
    return { clause: ` WHERE ${sqls.join(" AND ")}`, params };
  }

  private parseSelectCols(): { colsSql: string; embedAdminUser: boolean } {
    const raw = this.selectRaw.trim();
    if (!raw || raw === "*") return { colsSql: "*", embedAdminUser: false };
    const embedAdminUser = this.table === "admin_sessions" && /admin_users\s*\(/.test(raw);
    const stripped = raw.replace(/,?\s*admin_users\s*\([\s\S]*?\)/g, "");
    const cols = stripped
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s === "*" ? "*" : safeIdent(s)));
    if (embedAdminUser && !cols.includes("*") && !cols.includes("user_id")) {
      cols.push("user_id");
    }
    return { colsSql: cols.length ? cols.join(", ") : "*", embedAdminUser };
  }

  private async execute(): Promise<QueryResult<T>> {
    try {
      const db = await this.dbProvider();
      if (this.op === "select") {
        const { clause, params } = this.buildWhere();
        let totalCount: number | null = null;
        if (this.wantCount) {
          const countRow = await db
            .prepare(`SELECT COUNT(*) AS cnt FROM ${this.table}${clause}`)
            .bind(...params)
            .first<{ cnt: number }>();
          totalCount = Number(countRow?.cnt ?? 0);
          if (this.headOnly) {
            return { data: null as unknown as T, error: null, count: totalCount };
          }
        }

        const { colsSql, embedAdminUser } = this.parseSelectCols();
        let sql = `SELECT ${colsSql} FROM ${this.table}${clause}`;
        if (this.orders.length > 0) sql += ` ORDER BY ${this.orders.join(", ")}`;
        if (this.limitVal !== null) sql += ` LIMIT ${this.limitVal}`;
        if (this.offsetVal !== null) sql += ` OFFSET ${this.offsetVal}`;

        const res = await db.prepare(sql).bind(...params).all<Record<string, unknown>>();
        let rows = (res.results || []).map((r) => deserializeRow(this.table, r));

        if (embedAdminUser && rows.length > 0) {
          for (const r of rows) {
            if (r.user_id) {
              const u = await db
                .prepare("SELECT id, username, full_name, email, role, permissions, is_active FROM admin_users WHERE id = ?")
                .bind(r.user_id)
                .first<Record<string, unknown>>();
              r.admin_users = u ? deserializeRow("admin_users", u) : null;
            }
          }
        }

        if (this.singleMode === "single") {
          if (rows.length === 0) {
            return { data: null as unknown as T, error: { message: "Row not found", code: "PGRST116" }, count: totalCount };
          }
          return { data: rows[0] as unknown as T, error: null, count: totalCount };
        }
        if (this.singleMode === "maybeSingle") {
          return { data: (rows[0] ?? null) as unknown as T, error: null, count: totalCount };
        }
        return { data: rows as unknown as T, error: null, count: totalCount };
      }

      if (this.op === "insert" || this.op === "upsert") {
        const items = Array.isArray(this.payload) ? this.payload : [this.payload];
        const inserted: Record<string, unknown>[] = [];
        const now = new Date().toISOString();

        for (const rawItem of items as Record<string, unknown>[]) {
          const item: Record<string, unknown> = { ...rawItem };
          if (UUID_PK_TABLES.has(this.table) && !item.id) {
            item.id = crypto.randomUUID();
          }
          if (HAS_CREATED_AT.has(this.table) && !item.created_at) {
            item.created_at = now;
          }
          if (HAS_UPDATED_AT.has(this.table) && !item.updated_at) {
            item.updated_at = now;
          }
          if (this.table === "admin_sessions" && !item.last_accessed_at) {
            item.last_accessed_at = now;
          }
          const cols: string[] = [];
          const vals: unknown[] = [];
          for (const [k, v] of Object.entries(item)) {
            if (v === undefined) continue;
            const c = safeIdent(k);
            cols.push(c);
            vals.push(serializeValue(this.table, c, v));
          }
          const verb = this.op === "upsert" ? "INSERT OR REPLACE INTO" : "INSERT INTO";
          const sql = `${verb} ${this.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})${this.returningSelect ? " RETURNING *" : ""}`;
          if (this.returningSelect) {
            const row = await db.prepare(sql).bind(...vals).first<Record<string, unknown>>();
            if (row) inserted.push(deserializeRow(this.table, row));
          } else {
            await db.prepare(sql).bind(...vals).run();
          }
        }

        if (this.singleMode === "single" || this.singleMode === "maybeSingle") {
          return { data: (inserted[0] ?? null) as unknown as T, error: null };
        }
        return { data: (this.returningSelect ? inserted : null) as unknown as T, error: null };
      }

      if (this.op === "update") {
        const patch: Record<string, unknown> = { ...(this.payload as Record<string, unknown>) };
        if (HAS_UPDATED_AT.has(this.table) && patch.updated_at === undefined) {
          patch.updated_at = new Date().toISOString();
        }
        const sets: string[] = [];
        const setParams: unknown[] = [];
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined) continue;
          const c = safeIdent(k);
          sets.push(`${c} = ?`);
          setParams.push(serializeValue(this.table, c, v));
        }
        const { clause, params: whereParams } = this.buildWhere();
        const sql = `UPDATE ${this.table} SET ${sets.join(", ")}${clause}${this.returningSelect ? " RETURNING *" : ""}`;
        const allParams = [...setParams, ...whereParams];

        if (this.returningSelect) {
          const res = await db.prepare(sql).bind(...allParams).all<Record<string, unknown>>();
          const rows = (res.results || []).map((r) => deserializeRow(this.table, r));
          if (this.singleMode === "single" || this.singleMode === "maybeSingle") {
            return { data: (rows[0] ?? null) as unknown as T, error: null };
          }
          return { data: rows as unknown as T, error: null };
        }
        await db.prepare(sql).bind(...allParams).run();
        return { data: null as unknown as T, error: null };
      }

      if (this.op === "delete") {
        const { clause, params } = this.buildWhere();
        await db.prepare(`DELETE FROM ${this.table}${clause}`).bind(...params).run();
        return { data: null as unknown as T, error: null };
      }

      return { data: null as unknown as T, error: { message: "Unsupported operation" } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { data: null as unknown as T, error: { message: msg } };
    }
  }

  then<TResult1 = QueryResult<T>, TResult2 = never>(
    onfulfilled?: ((value: QueryResult<T>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

export interface AuthUser {
  id: string;
  email?: string;
  email_confirmed_at?: string;
  created_at?: string;
  user_metadata?: Record<string, any>;
  app_metadata?: Record<string, any>;
}

export interface D1Client {
  from: <T = any>(table: string) => D1QueryBuilder<T>;
  rpc: (fn: string, params?: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }>;
  auth: {
    getUser: () => Promise<{ data: { user: AuthUser | null }; error: { message: string } | null }>;
    getSession: () => Promise<{ data: { session: { user: AuthUser } | null }; error: { message: string } | null }>;
    signOut: () => Promise<{ error: { message: string } | null }>;
    signInWithPassword: (...args: unknown[]) => Promise<{ data: { user: AuthUser | null; session: { user: AuthUser } | null }; error: { message: string } | null }>;
    signInWithOAuth: (...args: unknown[]) => Promise<{ data: { url: string | null }; error: { message: string } | null }>;
    signUp: (...args: unknown[]) => Promise<{ data: { user: AuthUser | null; session: { user: AuthUser } | null }; error: { message: string } | null }>;
    exchangeCodeForSession: (...args: unknown[]) => Promise<{ data: { session: { user: AuthUser } | null }; error: { message: string } | null }>;
    updateUser: (...args: unknown[]) => Promise<{ data: { user: AuthUser | null }; error: { message: string } | null }>;
    onAuthStateChange: (...args: unknown[]) => { data: { subscription: { unsubscribe: () => void } } };
  };
}

const DISABLED_AUTH_MSG = "Public user accounts are currently unavailable.";

const noopAuth: D1Client["auth"] = {
  getUser: async () => ({ data: { user: null }, error: null }),
  getSession: async () => ({ data: { session: null }, error: null }),
  signOut: async () => ({ error: null }),
  signInWithPassword: async () => ({ data: { user: null, session: null }, error: { message: DISABLED_AUTH_MSG } }),
  signInWithOAuth: async () => ({ data: { url: null }, error: { message: DISABLED_AUTH_MSG } }),
  signUp: async () => ({ data: { user: null, session: null }, error: { message: DISABLED_AUTH_MSG } }),
  exchangeCodeForSession: async () => ({ data: { session: null }, error: { message: DISABLED_AUTH_MSG } }),
  updateUser: async () => ({ data: { user: null }, error: { message: DISABLED_AUTH_MSG } }),
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
};

export async function getD1(): Promise<D1Binding> {
  if (process.env.NEXT_PHASE === "phase-production-build") {
    throw new Error("D1 unavailable during build phase");
  }
  const { env } = await getCloudflareContext({ async: true });
  const db = (env as unknown as { DB?: D1Binding }).DB;
  if (!db) {
    throw new Error("Cloudflare D1 binding 'DB' is not configured");
  }
  return db;
}

export function createLazyD1Client(): D1Client {
  return {
    from: <T = any>(table: string) => new D1QueryBuilder<T>(getD1, table),
    rpc: async (fn: string, params?: Record<string, unknown>) => {
      const db = await getD1();
      if (fn === "get_dj_votes_count" && params?.p_dj_id != null) {
        const row = await db.prepare("SELECT COUNT(*) AS cnt FROM votes WHERE dj_id = ?").bind(params.p_dj_id).first<{ cnt: number }>();
        return { data: Number(row?.cnt ?? 0), error: null };
      }
      return { data: null, error: null };
    },
    auth: noopAuth,
  };
}

export async function createD1Client(): Promise<D1Client> {
  return createLazyD1Client();
}
