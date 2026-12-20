import type { Pool } from "pg";
import { ApplicationError } from "../../../shared/errors.ts";
import { invalid, id } from "../sync/protocol.ts";
import { health } from "./health.ts";

export function parseStorage(q: Record<string, string | undefined>) {
  const {
    region = "CN",
    group = "account",
    uid = "",
    book = "",
    cursor = "",
  } = q;
  if (
    Object.keys(q).some(
      (k) => !["region", "group", "uid", "book", "cursor"].includes(k),
    ) ||
    !["CN", "GLOBAL", "UNKNOWN"].includes(region) ||
    !["account", "book"].includes(group) ||
    uid.length > 256 ||
    uid.includes("\0") ||
    (book && group !== "book")
  )
    invalid();
  if (book) id(book);
  let after: [number, string, string] | undefined;
  if (cursor) {
    if (cursor.length > 2048) invalid();
    let value;
    try {
      value = JSON.parse(Buffer.from(cursor, "base64url").toString());
    } catch {
      invalid();
    }
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      !Number.isSafeInteger(value[0]) ||
      value[0] < 0 ||
      !value.slice(1).every((v) => typeof v === "string" && !v.includes("\0"))
    )
      invalid();
    after = [value[0], value[1], value[2]];
  }
  return { region, group, uid, book, after };
}
export type StorageQuery = ReturnType<typeof parseStorage>;
export function pending() {
  return { latest: null, trend: [], rows: [], next: null };
}
export class StorageReader {
  private pool: Pool;
  private cache = new Map<string, { until: number; value: unknown }>();
  private running = new Map<string, Promise<unknown>>();
  constructor(pool: Pool) {
    this.pool = pool;
  }
  close() {
    return this.pool.end();
  }
  async read(q: StorageQuery) {
    const key = JSON.stringify(q);
    const hit = this.cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    if (this.running.has(key)) return this.running.get(key);
    if (this.running.size >= 3)
      throw new ApplicationError(
        503,
        "SYS_DATABASE_UNAVAILABLE",
        "Storage report busy",
      );
    const promise = this.load(q)
      .then((value) => {
        if (this.cache.size >= 32)
          this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(key, {
          until: this.summaries.get(q.region)?.until ?? 0,
          value,
        });
        return value;
      })
      .catch((error: unknown) => {
        // PostgreSQL lock timeout or query cancellation on the report pool.
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          (error.code === "55P03" || error.code === "57014")
        ) {
          throw new ApplicationError(
            503,
            "SYS_DATABASE_UNAVAILABLE",
            "Storage report busy",
          );
        }
        throw error;
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, promise);
    return promise;
  }
  private summaries = new Map<
    string,
    { until: number; value: ReturnType<StorageReader["summary"]> }
  >();
  private async summary(region: string) {
    const snapshots = await this.pool.query(
      `SELECT report FROM sync_storage_daily
       WHERE region=$1 ORDER BY day DESC LIMIT 91`,
      [region],
    );
    const latest = snapshots.rows[0]?.report;
    if (!latest) return null;
    const trend = snapshots.rows.reverse().map(({ report: r }) => ({
      at: r.at,
      bytes: r.total.bytes,
      books: r.total.active,
      users: r.users,
      skipped: r.skipped ?? 0,
      physical:
        r.physical ??
        r.sizes.reduce(
          (n: number, s: { data: number; indexes: number }) =>
            n + s.data + s.indexes,
          0,
        ),
    }));
    return { latest, trend };
  }
  private async load({ region, group, uid, book, after }: StorageQuery) {
    let cached = this.summaries.get(region);
    if (!cached || cached.until <= Date.now()) {
      cached = {
        until: Date.now() + 15000,
        value: this.summary(region).catch((error) => {
          this.summaries.delete(region);
          throw error;
        }),
      };
      this.summaries.set(region, cached);
    }
    const summary = await cached.value;
    if (!summary) return pending();
    const { latest, trend } = summary;
    const args: (number | string)[] = [region];
    const where = ["region=$1", group === "book" ? "book<>''" : "book=''"];
    if (uid) where.push("uid=$" + args.push(uid));
    if (book) where.push("book=$" + args.push(book));
    if (after)
      where.push(
        `(-bytes,uid,book)>($${args.push(-after[0])},$${args.push(after[1])},$${args.push(after[2])})`,
      );
    const { rows } = await this.pool.query(
      `SELECT uid,book,details-'signature' details FROM sync_storage_usage
       WHERE ${where.join(" AND ")} ORDER BY -bytes,uid,book LIMIT 26`,
      args,
    );
    const last = rows[24];
    const next =
      rows.length > 25
        ? Buffer.from(
            JSON.stringify([last.details.bytes, last.uid, last.book]),
          ).toString("base64url")
        : null;
    return {
      latest,
      trend,
      rows: rows.slice(0, 25),
      next,
      health: health(region),
    };
  }
}
