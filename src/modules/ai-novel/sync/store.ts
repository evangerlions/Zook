import { readDialogues, writeDialogue } from "./dialogues.ts";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import {
  agreement,
  id,
  invalid,
  record,
  version,
  type Data,
  type Policy,
} from "./protocol.ts";

// Source details travel with each draft but do not make identical text diverge.
function comparableChapter(content: Data) {
  const { editedAtMs, editClient, ...chapter } = content;
  return chapter;
}

type Query = Pick<PoolClient, "query">;

// JSON object key order can change when a queued operation is restored.
function ordered(_key: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const fields = record(value);
  return Object.fromEntries(
    Object.keys(fields)
      .sort()
      .map((k) => [k, fields[k]]),
  );
}

async function readChanges(
  db: Query,
  owner: string,
  body: Data,
  highWater: string,
) {
  const after = version(body.after);
  const until = version(body.until ?? highWater);
  if (BigInt(until) > BigInt(highWater) || BigInt(after) > BigInt(until))
    invalid();

  // Deactivation may have happened after the client pinned its snapshot.
  // Keep tombstones for offline replicas, not retired manuscripts.
  const { rows: changes } = await db.query(
    `SELECT c.seq,c.book,c.generation,c.object_id AS object,c.op,c.data
    FROM zook_ainovel_sync_changes c
    JOIN zook_ainovel_sync_books b ON (b.owner,b.book)=(c.owner,c.book)
    WHERE c.owner=$1 AND c.seq>$2 AND c.seq<=$3
      AND (((b.active OR b.expires_at>now()) AND b.generation=c.generation)
        OR c.data->>'kind' IN ('removeCloud','delete','purge','restoreLocal'))
    ORDER BY c.seq LIMIT 20`,
    [owner, after, until],
  );
  const next = changes.length === 20 ? changes[19].seq : until;
  return { status: "ok", until, next, changes };
}

// Called inside one READ COMMITTED transaction on the same client.
// All mutations for one account serialize on the account row.

export async function syncCommand(
  db: Query,
  owner: string,
  policy: Policy,
  action: string,
  body: Data,
): Promise<Data> {
  if (!policy.enabled) return { status: "DISABLED" };
  const read = action === "changes" || action === "list" || action === "status";
  const op = read ? "" : id(body.opId);
  const fingerprint = read
    ? ""
    : createHash("sha256")
        .update(JSON.stringify([action, body], ordered))
        .digest("hex");
  await db.query(
    "INSERT INTO zook_ainovel_sync_accounts(owner) VALUES($1) ON CONFLICT DO NOTHING",
    [owner],
  );
  const row = (
    await db.query(
      `SELECT * FROM zook_ainovel_sync_accounts WHERE owner=$1 FOR ${read ? "SHARE" : "UPDATE"}`,
      [owner],
    )
  ).rows[0];
  const count = (
    await db.query(
      "SELECT count(*)::int AS n FROM zook_ainovel_sync_books WHERE owner=$1 AND active",
      [owner],
    )
  ).rows[0].n;
  const dialogueSeq = (
    await db.query(
      "SELECT max(seq) AS seq FROM zook_ainovel_sync_dialogues WHERE selected AND owner=$1",
      [owner],
    )
  ).rows[0].seq;
  const status = () => ({
    ...(dialogueSeq ? { dialogueSeq } : {}),
    status: "ok",
    modeVersion: row.mode_version,
    localOnly: row.local_only,
    agreement,
    accepted: row.agreement === agreement,
    seq: row.seq,
    bookCount: count,
    overQuota: count > policy.maxBooks,
    maxBooks: policy.maxBooks,
  });
  if (action === "status") {
    const result = status();
    if (body.bookIds === undefined || !result.accepted || result.localOnly || result.overQuota)
      return result;
    const ids = body.bookIds;
    if (!Array.isArray(ids) || ids.length > 256) invalid();
    // One indexed lookup per requested book, including tombstones.
    const { rows } = await db.query(
      `SELECT b.book, latest.seq FROM unnest($2::text[]) AS b(book)
       CROSS JOIN LATERAL (
         SELECT seq FROM zook_ainovel_sync_changes
         WHERE owner=$1 AND book=b.book ORDER BY seq DESC LIMIT 1
       ) latest`,
      [owner, ids.map(id)],
    );
    return { ...result, bookVersions: Object.fromEntries(rows.map(r => [r.book, String(r.seq)])) };
  }
  // Only explicit management actions may proceed while transfers are frozen.
  // Check under the account lock, including retries of earlier operations.
  if (
    count > policy.maxBooks &&
    (action === "changes" ||
      action === "list" ||
      (action === "operations" &&
        !(
          body.kind === "delete" ||
          body.kind === "removeCloud" ||
          body.kind === "purge" ||
          body.kind === "restore"
        )))
  ) {
    return { ...status(), status: "OVER_QUOTA" };
  }
  if (!read) {
    const prior = (
      await db.query(
        "SELECT * FROM zook_ainovel_sync_receipts WHERE owner=$1 AND op=$2",
        [owner, op],
      )
    ).rows[0];
    if (prior) {
      if (prior.fingerprint !== fingerprint) invalid();
      // Replaying a switch must never make a client think an old setting is active.
      return action === "mode" || action === "consent"
        ? status()
        : prior.result;
    }
  }
  async function save(result: Data) {
    await db.query(
      "INSERT INTO zook_ainovel_sync_receipts(owner,op,fingerprint,result) VALUES($1,$2,$3,$4)",
      [owner, op, fingerprint, result],
    );
    return result;
  }
  if (body.modeVersion !== row.mode_version) return { status: "MODE_CHANGED" };
  if (action === "mode") {
    if (typeof body.localOnly !== "boolean") invalid();
    await db.query(
      "UPDATE zook_ainovel_sync_accounts SET local_only=$2,mode_version=mode_version+1 WHERE owner=$1",
      [owner, body.localOnly],
    );
    row.local_only = body.localOnly;
    row.mode_version++;
    return save(status());
  }
  if (action === "consent") {
    if (body.agreement !== agreement) invalid();
    if (row.agreement !== agreement)
      await db.query(
        "UPDATE zook_ainovel_sync_accounts SET agreement=$2,agreed_at=now() WHERE owner=$1",
        [owner, agreement],
      );
    row.agreement = agreement;
    return save(status());
  }
  if (row.local_only) return { status: "SYNC_LOCAL_ONLY" };
  if (row.agreement !== agreement) return { status: "AGREEMENT_REQUIRED" };
  if (action === "list" && body.channel === "dialogues")
    return readDialogues(db, owner, body);
  if (
    action === "operations" &&
    (body.kind === "dialogue" || body.kind === "completeTurn")
  )
    return save(await writeDialogue(db, owner, body));
  if (action === "list")
    return {
      ...status(),
      books: (
        await db.query(
          "SELECT book,generation FROM zook_ainovel_sync_books WHERE owner=$1 AND active ORDER BY book",
          [owner],
        )
      ).rows,
    };
  if (action === "changes") return readChanges(db, owner, body, row.seq);
  if (action !== "operations") invalid();
  const book = id(body.book);
  const found = (
    await db.query(
      "SELECT *,expires_at>clock_timestamp() AS recoverable FROM zook_ainovel_sync_books WHERE owner=$1 AND book=$2",
      [owner, book],
    )
  ).rows[0];
  const kind = body.kind;
  const stale = {
    status: "STALE_GENERATION",
    generation: found?.generation ?? 0,
    active: found?.active ?? false,
  };
  if (stale.generation !== body.generation) return stale;
  let generation = found?.generation ?? 0;
  let object = "book";
  let data: Data;
  if (kind === "enroll") {
    if (found?.expires_at) return stale;
    if (found?.active) return { status: "ALREADY_ENROLLED", generation };
    if (count >= policy.maxBooks)
      return { ...status(), status: "BOOK_LIMIT", book };
    generation++;
    const content = record(body.content);
    if (typeof content.title !== "string" || !content.title.trim()) invalid();
    data = { kind, content: { title: content.title } };
    await db.query(
      `INSERT INTO zook_ainovel_sync_books(owner,book,generation) VALUES($1,$2,$3)
     ON CONFLICT(owner,book) DO UPDATE SET active=true,generation=EXCLUDED.generation`,
      [owner, book, generation],
    );
  } else {
    const inBin = kind === "restore" || kind === "purge";
    if (inBin ? !found?.recoverable : !found?.active) return stale;
    if (inBin || kind === "removeCloud" || kind === "delete") {
      const latest = (
        await db.query(
          "SELECT max(seq) AS seq FROM zook_ainovel_sync_changes WHERE owner=$1 AND book=$2",
          [owner, book],
        )
      ).rows[0].seq;
      if (latest !== version(body.baseVersion))
        return { status: "STALE_VERSION", version: latest };
      const event =
        kind === "restore" && count >= policy.maxBooks ? "restoreLocal" : kind;
      const updated = await db.query(
        `UPDATE zook_ainovel_sync_books SET active=($3='restore'),
         expires_at=CASE WHEN $3='delete' THEN clock_timestamp()+interval '168 hours' END
         WHERE owner=$1 AND book=$2 RETURNING expires_at`,
        [owner, book, event],
      );
      data = { kind: event };
      if (event === "delete")
        data.expiresAt = updated.rows[0].expires_at.getTime();
      if (
        event === "purge" ||
        event === "restoreLocal" ||
        event === "removeCloud"
      ) {
        await db.query(
          "DELETE FROM zook_ainovel_sync_turns WHERE owner=$1 AND topic='write:'||$2::text",
          [owner, book],
        );
        await db.query(
          "DELETE FROM zook_ainovel_sync_dialogues WHERE owner=$1 AND book=$2",
          [owner, book],
        );
        await db.query(
          "DELETE FROM zook_ainovel_sync_changes WHERE owner=$1 AND book=$2",
          [owner, book],
        );
      }
    } else {
      if (kind !== "saveChapter" && kind !== "patchFields") invalid();
      object = id(body.object);
      if (
        kind === "patchFields" &&
        ![
          "fields:title",
          "fields:contract",
          "fields:mainLine",
          "fields:cover",
          "fields:memory",
          "fields:directory",
        ].includes(object)
      )
        invalid();
      const prefix = kind === "saveChapter" ? "chapter:" : "fields:";
      if (!object.startsWith(prefix) || object === prefix) invalid();
      const content = record(body.content);
      if (object === "fields:directory") {
        const order = content.order;
        for (const [key, seq] of Object.entries(
          record(content.removed ?? {}),
        )) {
          if (
            !id(key).startsWith("chapter:") ||
            (Array.isArray(order) && order.includes(key))
          )
            invalid();
          version(seq);
        }
        if (
          !Array.isArray(order) ||
          !order.length ||
          new Set(order).size !== order.length ||
          order.some((k) => !id(k).startsWith("chapter:"))
        )
          invalid();
      }
      if (kind === "saveChapter") {
        if (
          (content.editedAtMs !== undefined &&
            (!Number.isSafeInteger(content.editedAtMs) ||
              Number(content.editedAtMs) <= 0 ||
              Number(content.editedAtMs) > 253402300799999)) ||
          (content.editClient !== undefined &&
            (typeof content.editClient !== "string" ||
              !/^[a-zA-Z0-9]{1,24}$/.test(content.editClient))) ||
          !Number.isSafeInteger(content.index) ||
          Number(content.index) < 1 ||
          typeof content.text !== "string" ||
          typeof content.accepted !== "boolean" ||
          (content.acceptedText != null &&
            typeof content.acceptedText !== "string") ||
          (content.title != null && typeof content.title !== "string")
        )
          invalid();
      } else if (
        object === "fields:title" &&
        (typeof content.title !== "string" || !content.title.trim())
      )
        invalid();
      const current = (
        await db.query(
          `SELECT seq,data FROM zook_ainovel_sync_changes
        WHERE owner=$1 AND book=$2 AND generation=$3 AND object_id=$4 ORDER BY seq DESC LIMIT 1`,
          [owner, book, generation, object],
        )
      ).rows[0];
      const base = version(body.baseVersion);
      // A placeholder cannot overwrite a chapter already drafted on another device.
      if (
        kind === "saveChapter" &&
        base === "0" &&
        current &&
        !(content.text as string).trim() &&
        current.data.content.text.trim()
      ) {
        return save({
          status: "USE_EXISTING",
          generation,
          seq: current.seq,
          object,
        });
      }
      const fillingPlaceholder =
        kind === "saveChapter" &&
        base === "0" &&
        current &&
        !current.data.content.text.trim();
      const merged =
        kind === "patchFields"
          ? { ...current?.data.content, ...content }
          : content;
      if (object === "fields:directory") {
        merged.removed = {
          ...current?.data.content.removed,
          ...(content.removed as Data),
        };
      }
      if (body.resolve !== undefined) {
        const conflictSeq = version(body.resolve);
        if (kind !== "saveChapter") invalid();
        if (!current || current.seq !== base)
          return { status: "STALE_VERSION", version: current?.seq ?? "0" };
        const conflict = await db.query(
          `SELECT 1 FROM zook_ainovel_sync_changes c
           WHERE owner=$1 AND book=$2 AND generation=$3 AND seq=$4 AND data->>'kind'='conflict'
             AND data->>'target'=$5 AND NOT EXISTS (
                SELECT 1 FROM zook_ainovel_sync_changes r WHERE r.owner=c.owner
                AND r.book=c.book AND r.generation=c.generation AND r.data->>'resolved'=c.seq::text)`,
          [owner, book, generation, conflictSeq, object],
        );
        if (!conflict.rowCount)
          return { status: "STALE_VERSION", version: current.seq };
        data = { kind, content, resolved: conflictSeq };
      } else if (current &&
        (kind === "saveChapter"
          ? isDeepStrictEqual(comparableChapter(merged), comparableChapter(current.data.content))
          : isDeepStrictEqual(merged, current.data.content))) {
        return save({ status: "ok", seq: current.seq, generation, object });
      } else if (
        kind === "saveChapter" &&
        !fillingPlaceholder &&
        (current?.seq ?? "0") !== base
      ) {
        if (!current || BigInt(base) > BigInt(current.seq))
          return { status: "STALE_VERSION" };
        data = {
          kind: "conflict",
          target: object,
          baseVersion: base,
          current: current.seq,
          original: current.data.content,
          content,
        };
        object = "conflict:" + op;
      } else {
        data = { kind, content: merged };
      }
    }
  }
  const seq = (
    await db.query(
      "UPDATE zook_ainovel_sync_accounts SET seq=seq+1 WHERE owner=$1 RETURNING seq",
      [owner],
    )
  ).rows[0].seq;
  await db.query(
    "INSERT INTO zook_ainovel_sync_changes(owner,seq,book,generation,object_id,op,data) VALUES($1,$2,$3,$4,$5,$6,$7)",
    [owner, seq, book, generation, object, op, data],
  );
  return save({
    status: data.kind === "conflict" ? "conflict" : "ok",
    seq,
    generation,
    object,
    kind: data.kind,
    ...(data.expiresAt ? { expiresAt: data.expiresAt } : {}),
  });
}
