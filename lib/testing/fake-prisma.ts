// Test-only, in-memory stand-in for the Prisma client used by the route handlers.
// It models only the calls and `where` shapes the routes use (equality, lt, gte, not, in, OR), so a
// route test runs the real handler logic against rows it can inspect, with no database.

type Op = { lt?: Date; gte?: Date; not?: unknown; in?: unknown[] };
type Where = Record<string, unknown>;

export interface PresenceRow {
  id: string;
  tokenHash: string | null;
  lat: number;
  lng: number;
  busy: boolean;
  partnerId: string | null;
  pendingTo: string | null;
  pendingSince: Date | null;
  lastSeen: Date;
}

export interface SignalRow {
  id: string;
  fromId: string;
  toId: string;
  type: string;
  payload: string | null;
  createdAt: Date;
}

export interface RateLimitRow {
  key: string;
  count: number;
  expiresAt: Date;
}

const value = (v: unknown) => (v instanceof Date ? v.getTime() : v);

function matches(row: object, where: Where = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    // Prisma's OR: a list of where-objects, any one of which may match.
    if (key === "OR") return (cond as Where[]).some((branch) => matches(row, branch));
    const actual = value((row as Record<string, unknown>)[key]);
    if (cond === null || typeof cond !== "object" || cond instanceof Date) {
      return actual === value(cond);
    }
    const op = cond as Op;
    if (op.lt !== undefined && !((actual as number) < (value(op.lt) as number))) return false;
    if (op.gte !== undefined && !((actual as number) >= (value(op.gte) as number))) return false;
    if ("not" in op && actual === value(op.not)) return false;
    if (op.in !== undefined && !op.in.map(value).includes(actual)) return false;
    return true;
  });
}

export function createFakePrisma() {
  const presenceRows: PresenceRow[] = [];
  const signalRows: SignalRow[] = [];
  const rateLimitRows: RateLimitRow[] = [];
  let nextSignalId = 1;

  function removeWhere<T extends object>(rows: T[], where?: Where) {
    let count = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (matches(rows[i], where)) {
        rows.splice(i, 1);
        count++;
      }
    }
    return { count };
  }

  const client = {
    presenceRows,
    signalRows,
    rateLimitRows,
    // Database round trips the routes have made since the last reset: a run of calls that overlap
    // (one `Promise.all`) counts once, calls awaited one after another count once each (#12).
    rounds: 0,
    reset() {
      presenceRows.length = 0;
      signalRows.length = 0;
      rateLimitRows.length = 0;
      nextSignalId = 1;
      client.rounds = 0;
    },
    // Models only the one raw statement the routes run: the poll's atomic mailbox drain
    // (`WITH d AS (DELETE FROM "Signal" WHERE "toId" = $1 RETURNING *) SELECT * FROM d ORDER BY …`).
    // It removes and returns in one step, like the single SQL statement. Any other SQL throws.
    async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<SignalRow[]> {
      // The whole statement, whitespace-normalised, so a broken edit to the route's SQL fails here.
      const sql = strings.join("?").replace(/\s+/g, " ").trim();
      const DRAIN =
        'WITH d AS (DELETE FROM "Signal" WHERE "toId" = ? RETURNING *) SELECT * FROM d ORDER BY "createdAt" ASC';
      if (sql !== DRAIN || values.length !== 1) {
        throw new Error(`fake-prisma: unsupported raw SQL: ${sql}`);
      }
      const drained = signalRows.filter((r) => r.toId === values[0]);
      removeWhere(signalRows, { toId: values[0] });
      return drained.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map((r) => ({ ...r }));
    },
    presence: {
      async updateMany({ where, data }: { where?: Where; data: Partial<PresenceRow> }) {
        const hit = presenceRows.filter((r) => matches(r, where));
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      },
      async deleteMany({ where }: { where?: Where } = {}) {
        return removeWhere(presenceRows, where);
      },
      async findMany({ where }: { where?: Where } = {}) {
        return presenceRows.filter((r) => matches(r, where)).map((r) => ({ ...r }));
      },
      // Each call names one unique field (`id` or `tokenHash`).
      async findUnique({ where }: { where: { id: string } | { tokenHash: string } }) {
        const row = presenceRows.find((r) => matches(r, where));
        return row ? { ...row } : null;
      },
      async create({
        data,
      }: {
        data: Omit<PresenceRow, "partnerId" | "pendingTo" | "pendingSince"> &
          Partial<Pick<PresenceRow, "partnerId" | "pendingTo" | "pendingSince">>;
      }) {
        // Mirrors the primary key and the unique index on tokenHash.
        if (presenceRows.some((r) => r.id === data.id || (data.tokenHash !== null && r.tokenHash === data.tokenHash))) {
          throw new Error("Unique constraint failed on Presence");
        }
        const created = { partnerId: null, pendingTo: null, pendingSince: null, ...data };
        presenceRows.push(created);
        return { ...created };
      },
    },
    signal: {
      async create({ data }: { data: Omit<SignalRow, "id" | "createdAt"> }) {
        const row: SignalRow = {
          id: String(nextSignalId++),
          createdAt: new Date(),
          ...data,
          payload: data.payload ?? null,
        };
        signalRows.push(row);
        return row;
      },
      async createMany({ data }: { data: Omit<SignalRow, "id" | "createdAt">[] }) {
        for (const row of data) await this.create({ data: row });
        return { count: data.length };
      },
      async findMany({ where }: { where?: Where } = {}) {
        return signalRows
          .filter((r) => matches(r, where))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .map((r) => ({ ...r }));
      },
      async deleteMany({ where }: { where?: Where } = {}) {
        return removeWhere(signalRows, where);
      },
      async count({ where }: { where?: Where } = {}) {
        return signalRows.filter((r) => matches(r, where)).length;
      },
    },
    rateLimit: {
      // Models the one upsert shape the limiter uses: create the counter, or increment it.
      async upsert({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: RateLimitRow;
        update: { count: { increment: number } };
      }) {
        const row = rateLimitRows.find((r) => r.key === where.key);
        if (row) {
          row.count += update.count.increment;
          return { ...row };
        }
        rateLimitRows.push({ ...create });
        return { ...create };
      },
      async deleteMany({ where }: { where?: Where } = {}) {
        return removeWhere(rateLimitRows, where);
      },
    },
  };

  // Count round trips: wrap every model method and $queryRaw so a call that starts while none is
  // in flight opens a new round. Nested calls (createMany → create) stay inside their round.
  let inFlight = 0;
  const track = <A extends unknown[], R>(fn: (...args: A) => Promise<R>, self: object) =>
    async (...args: A): Promise<R> => {
      if (inFlight++ === 0) client.rounds++;
      try {
        return await fn.apply(self, args);
      } finally {
        inFlight--;
      }
    };
  for (const model of [client.presence, client.signal, client.rateLimit] as Record<string, unknown>[]) {
    for (const [name, fn] of Object.entries(model)) {
      model[name] = track(fn as (...args: unknown[]) => Promise<unknown>, model);
    }
  }
  client.$queryRaw = track(client.$queryRaw, client);
  return client;
}

export type FakePrisma = ReturnType<typeof createFakePrisma>;
