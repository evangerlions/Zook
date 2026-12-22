import { deletePostgresAppUserRuntimeData } from "../../src/infrastructure/database/postgres/postgres-app-user-delete.ts";
import { purgeExpiredBooks } from "../../src/modules/ai-novel/sync/trash.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Pool, type PoolClient } from "pg";
import {
  agreement,
  policy,
  type Data,
} from "../../src/modules/ai-novel/sync/protocol.ts";
import { syncCommand } from "../../src/modules/ai-novel/sync/store.ts";

// Run against the local PostgreSQL Unix socket, never the app's DATABASE_URL.
const pool = new Pool({ host: "/tmp", database: "postgres", max: 2 });
const schema = "sync_test_" + randomUUID().replaceAll("-", "");
const free = policy('{"enabled":true}', "free");
const enroll = {
  kind: "enroll",
  generation: 0,
  book: "b",
  content: { title: "synthetic" },
};
const draft = {
  kind: "saveChapter",
  generation: 1,
  book: "b",
  object: "chapter:1",
  baseVersion: "0",
  content: { index: 1, text: "text", title: null, accepted: false },
};
const owner = "CN:synthetic";
const change = (after = "0") => ({ after });
async function transact(client: PoolClient, run: () => Promise<Data>) {
  await client.query("BEGIN");
  try {
    const result = await run();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

test("AINovel cloud sync, independent PostgreSQL sessions", async (t) => {
  const migration = await readFile(
    new URL(
      "../../src/infrastructure/database/postgres/migrations/180_ainovel_cloud_sync.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const [a, b] = await Promise.all([pool.connect(), pool.connect()]);
  t.after(async () => {
    await a.query("ROLLBACK");
    await b.query("ROLLBACK");
    await a.query("DROP SCHEMA " + schema + " CASCADE");
    a.release();
    b.release();
    await pool.end();
  });
  await a.query("CREATE SCHEMA " + schema);
  for (const c of [a, b]) await c.query("SET search_path TO " + schema);
  await a.query(migration);
  const run = (action: string, body: Data = {}, c = a, user = owner) =>
    transact(c, () =>
      syncCommand(c, user, free, action, {
        modeVersion: 0,
        opId: randomUUID(),
        ...body,
      }),
    );
  const write = (data: Data, c = a, user = owner) =>
    run("operations", data, c, user);
  const accept = (user: string) => run("consent", { agreement }, a, user);

  await t.test("status scopes version strings to requested books and owner", async () => {
    const user = "CN:versions";
    const status = (bookIds: unknown) => run("status", { bookIds }, a, user);
    await accept(user);
    await accept("CN:versions-other");
    await write({ ...enroll, book: "other" }, a, "CN:versions-other");
    await write(enroll, a, user);
    const saved = await write(draft, a, user);
    assert.deepEqual((await status(["b", "other"])).bookVersions, { b: saved.seq });
    assert.deepEqual((await status(["other"])).bookVersions, {});
    assert.equal((await run("status", {}, a, user)).bookVersions, undefined);
    await assert.rejects(status(["bad id"]), { statusCode: 400 });
    const deleted = await write({ book: "b", kind: "delete", generation: 1, baseVersion: saved.seq }, a, user);
    assert.deepEqual((await status(["b"])).bookVersions, { b: deleted.seq });
  });

  await t.test(
    "dialogues use independent progress, replay protection and clear precedence",
    async () => {
      const user = "CN:chat";
      await accept(user);
      await write(enroll, a, user);
      for (const generation of ["abc", "1", 1.5, -1, 2147483648, null]) {
        for (const kind of ["completeTurn", "dialogue"]) {
          await assert.rejects(
            write(
              {
                kind,
                topic: "write:b",
                generation,
                terminal: "t",
                content: {},
              },
              a,
              user,
            ),
            { statusCode: 400, code: "REQ_INVALID_BODY" },
          );
        }
      }
      const send = (turn: string, ids: string[]) =>
        write(
          {
            kind: "dialogue",
            topic: "write:b",
            generation: 1,
            turn,
            content: {
              messages: ids.map((id) => ({
                id,
                role: "assistant",
                status: "completed",
                contentState: "visible",
                payload:
                  id === "clear" && turn !== "forged"
                    ? JSON.stringify({ kind: "writing_context_reset" })
                    : null,
              })),
              parts: [],
              compactions: [],
            },
          },
          a,
          user,
        );
      await write(
        {
          kind: "completeTurn",
          topic: "write:b",
          generation: 1,
          terminal: "slow",
        },
        a,
        user,
      );
      await send("one", ["one"]);
      assert.equal((await send("offline", ["offline"])).selected, false);
      assert.equal((await send("lateUpload", ["slow"])).selected, false);
      await send("clear", ["one", "clear"]);
      const latest = await send("after", ["one", "clear", "after"]);
      assert.equal((await send("stale", ["one", "old"])).selected, false);
      assert.equal((await send("clear", ["one", "clear"])).selected, false);
      assert.equal((await send("one", ["one"])).selected, false);
      assert.equal(
        (await send("forged", ["one", "clear", "old"])).selected,
        false,
      );
      const result = await run(
        "list",
        { channel: "dialogues", after: "0" },
        a,
        user,
      );
      const kickoff = (turn: string, retired: boolean, baseVersion = "0") =>
        write(
          {
            kind: "dialogue",
            topic: "kickoff:t",
            turn,
            baseVersion,
            content: {
              id: "t",
              retired,
              rawTranscript: [{ id: turn, role: "assistant" }],
            },
          },
          a,
          user,
        );
      const first = await kickoff("first", false);
      assert.equal((await kickoff("staleDelete", true)).selected, false);
      assert.equal(
        (await kickoff("removed", true, first.seq as string)).selected,
        true,
      );
      assert.equal((await kickoff("late", false)).selected, false);
      await run("list", { channel: "dialogues", after: "0" }, a, user);
      assert.equal((result.dialogues as any[])[0].seq, latest.seq);
      assert.equal((await run("status", {}, a, user)).bookCount, 1);
    },
  );

  await t.test(
    "downgrade freezes all book transfers until an upgrade or a released slot",
    async () => {
      const user = "CN:membership";
      const plus = policy('{"enabled":true}', "plus");
      const withTier = (limits: typeof free, action: string, body: Data = {}) =>
        transact(a, () =>
          syncCommand(a, user, limits, action, {
            modeVersion: 0,
            opId: randomUUID(),
            ...body,
          }),
        );
      await accept(user);
      await withTier(plus, "operations", enroll);
      await withTier(plus, "operations", { ...enroll, book: "second" });
      const before = await run("status", {}, a, user);
      assert.equal(before.overQuota, true);
      assert.equal(before.bookCount, 2);
      for (const op of [
        draft,
        { ...draft, book: "second" },
        { ...enroll, book: "third" },
        {
          ...draft,
          kind: "patchFields",
          object: "fields:title",
          content: { title: "changed" },
        },
      ]) {
        assert.equal((await write(op, a, user)).status, "OVER_QUOTA");
      }
      for (const action of ["changes", "list"]) {
        const result = await run(action, change(), a, user);
        assert.equal(result.status, "OVER_QUOTA");
        assert.equal(result.changes, undefined);
        assert.equal(result.books, undefined);
      }
      assert.deepEqual(await run("status", {}, a, user), before);
      assert.equal((await withTier(plus, "operations", draft)).status, "ok");
      assert.equal((await withTier(plus, "changes", change())).status, "ok");
      assert.equal(
        (
          await write(
            { kind: "delete", generation: 1, book: "second", baseVersion: "2" },
            a,
            user,
          )
        ).status,
        "ok",
      );
      const recovered = await run("status", {}, a, user);
      assert.equal(recovered.bookCount, 1);
      assert.equal(recovered.overQuota, false);
      assert.equal((await run("changes", change(), a, user)).status, "ok");
      assert.equal(
        (await write({ ...draft, baseVersion: "3" }, a, user)).status,
        "ok",
      );
      assert.equal(
        (await write({ ...enroll, book: "third" }, a, user)).status,
        "BOOK_LIMIT",
      );
    },
  );

  await t.test(
    "empty placeholders never displace another author draft and account cleanup cascades",
    async () => {
      const user = JSON.stringify(["CN", "deleted"]);
      await accept(user);
      await write(enroll, a, user);
      const empty = { ...draft, content: { ...draft.content, text: "" } };
      await write(empty, a, user);
      assert.equal((await write(draft, a, user)).status, "ok");
      assert.equal((await write(empty, a, user)).status, "USE_EXISTING");
      await assert.rejects(
        write(
          { ...draft, kind: "patchFields", object: "fields:unknown" },
          a,
          user,
        ),
      );
      await deletePostgresAppUserRuntimeData(
        async (sql, values) => {
          if (sql.includes("zook_ainovel_sync_accounts"))
            return a.query(sql, values);
          return { rows: [] };
        },
        "ai_novel",
        "deleted",
      );
      for (const table of ["accounts", "books", "changes", "receipts"]) {
        assert.equal(
          (
            await a.query(
              "select owner from zook_ainovel_sync_" +
                table +
                " where owner=$1",
              [user],
            )
          ).rowCount,
          0,
        );
      }
    },
  );

  for (const outcome of ["restore", "purge", "expire", "restoreLocal"]) {
    await t.test("seven-day recycle bin: " + outcome, async () => {
      const user = "CN:" + outcome;
      await accept(user);
      const post = (data: Data) => write(data, a, user);
      await post(enroll);
      await post(draft);
      const base = { book: "b", generation: 1 };
      const removal = {
        ...base,
        kind: "delete",
        baseVersion: "2",
        opId: "delete1",
      };
      const deleted = await post(removal);
      assert.ok(
        Math.abs(Number(deleted.expiresAt) - Date.now() - 604800000) < 5000,
      );
      assert.deepEqual(await post(removal), deleted);
      assert.equal((await run("status", {}, a, user)).bookCount, 0);
      assert.equal((await post(draft)).status, "STALE_GENERATION");
      const restore = { ...base, kind: "restore", baseVersion: "3" };
      assert.equal(
        (await post({ ...restore, baseVersion: "2" })).status,
        "STALE_VERSION",
      );
      if (outcome === "expire") {
        await a.query(
          "UPDATE zook_ainovel_sync_books SET expires_at=now() WHERE owner=$1",
          [user],
        );
        assert.equal((await post(restore)).status, "STALE_GENERATION");
        await purgeExpiredBooks(a);
        await purgeExpiredBooks(a);
      } else {
        if (outcome === "restoreLocal")
          await post({ ...enroll, book: "other" });
        assert.equal(
          (
            await post({
              ...restore,
              kind: outcome === "purge" ? "purge" : "restore",
            })
          ).kind,
          outcome,
        );
      }
      const events = (
        await a.query(
          "SELECT data FROM zook_ainovel_sync_changes WHERE owner=$1 AND book='b' ORDER BY seq",
          [user],
        )
      ).rows;
      if (outcome === "restore") {
        assert.equal(events[1].data.content.text, "text");
        assert.equal((await run("status", {}, a, user)).bookCount, 1);
      } else {
        assert.deepEqual(events, [
          { data: { kind: outcome === "restoreLocal" ? outcome : "purge" } },
        ]);
      }
    });
  }
  await t.test(
    "default rollout closed; default cloud mode requires consent",
    async () => {
      assert.equal(
        (await syncCommand(a, owner, policy(undefined, "free"), "status", {}))
          .status,
        "DISABLED",
      );
      assert.equal((await run("status")).localOnly, false);
      assert.equal((await write(enroll)).status, "AGREEMENT_REQUIRED");
      assert.equal((await accept(owner)).accepted, true);
    },
  );

  await t.test(
    "concurrent claims for the last slot never consume two slots",
    async () => {
      // Hold the winning insert open until the other connection has issued its write.
      await a.query("BEGIN");
      const first = await syncCommand(a, owner, free, "operations", {
        opId: "enroll",
        modeVersion: 0,
        ...enroll,
      });
      const pid = (await b.query("select pg_backend_pid() as pid")).rows[0].pid;
      const second = write({ ...enroll, book: "second" }, b);
      let blocked = false;
      const deadline = Date.now() + 3000;
      do {
        blocked = (
          await a.query(
            "SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked",
            [pid],
          )
        ).rows[0].blocked;
        if (blocked) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      } while (Date.now() < deadline);
      await a.query("COMMIT");
      assert.equal(blocked, true);
      assert.equal(first.seq, "1");
      assert.deepEqual((await second).status, "BOOK_LIMIT");
      assert.equal((await run("status")).bookCount, 1);
      assert.equal((await write(enroll)).status, "STALE_GENERATION");
    },
  );

  await t.test("account and region isolation", async () => {
    for (const user of ["CN:other", "GLOBAL:synthetic"]) {
      await accept(user);
      assert.deepEqual((await run("changes", change(), a, user)).changes, []);
      assert.equal(
        (await write({ ...enroll, opId: "enroll" }, a, user)).seq,
        "1",
      );
    }
  });

  await t.test(
    "committed but lost response, reordered JSON, duplicated content",
    async () => {
      const result = await write({ ...draft, opId: "draft" });
      assert.equal(result.seq, "2");
      const reordered = Object.fromEntries(Object.entries(draft).reverse());
      assert.deepEqual(await write({ ...reordered, opId: "draft" }, b), result);
      await assert.rejects(
        write({ ...draft, opId: "draft", content: { draft: "other" } }),
        /Invalid cloud sync request/,
      );
      assert.equal((await write({ ...draft, baseVersion: "2" })).seq, "2");
      assert.equal((await write(draft)).seq, "2");
      assert.equal((await write({ ...draft, content: {
        ...draft.content, editedAtMs: 1700000000000, editClient: "Web",
      }})).seq, "2");
    },
  );

  await t.test(
    "two concurrent chapters based on the same revision preserve both drafts",
    async () => {
      const results = await Promise.all(
        [a, b].map((c, i) =>
          write(
            {
              ...draft,
              content: { ...draft.content, text: "alternative" + i, editClient: i ? "iOS" : "macOS", editedAtMs: 1700000000000 + i },
              baseVersion: "2",
            },
            c,
          ),
        ),
      );
      assert.deepEqual(results.map((r) => r.status).sort(), ["conflict", "ok"]);
      const changes = (await run("changes", change("2"))).changes as {
        data: { kind: string; content: { text: string } };
      }[];
      assert.deepEqual(
        changes.map((r) => r.data.kind),
        ["saveChapter", "conflict"],
      );
      const clash = changes[1].data as unknown as { original: Data; content: Data };
      assert.deepEqual(clash.original, changes[0].data.content);
      assert.notEqual(clash.original.editClient, clash.content.editClient);
      assert.notEqual(clash.original.editedAtMs, clash.content.editedAtMs);
      assert.deepEqual(changes.map((r) => r.data.content.text).sort(), [
        "alternative0",
        "alternative1",
      ]);
    },
  );

  await t.test(
    "remove protects a newer revision, hides retired content and invalidates pending writes",
    async () => {
      const remove = { book: "b", kind: "removeCloud", generation: 1 };
      assert.equal(
        (await write({ ...remove, baseVersion: "1" })).status,
        "STALE_VERSION",
      );
      assert.equal((await write({ ...remove, baseVersion: "4" })).seq, "5");
      const page = await run("changes", { ...change(), until: "4" });
      assert.deepEqual(page.changes, []);
      assert.equal(page.next, "4");
      assert.equal((await write({ ...enroll, generation: 1 })).generation, 2);
      const stale = await write(draft);
      assert.deepEqual(stale, {
        status: "STALE_GENERATION",
        generation: 2,
        active: true,
      });
      const records = (await run("changes", change())).changes as {
        data: { kind: string };
      }[];
      assert.deepEqual(
        records.map((r) => r.data.kind),
        ["removeCloud", "enroll"],
      );
    },
  );

  await t.test("pages bound to a fixed high-water mark", async () => {
    for (let i = 0; i < 22; i++)
      await write({ ...draft, generation: 2, object: "chapter:" + i });
    const page1 = await run("changes", change("6"));
    const after = page1.next;
    assert.equal(after, "26");
    await write({ ...draft, generation: 2, object: "chapter:22" });
    const page2 = await run("changes", { after, until: page1.until });
    assert.equal(page2.next, "28");
    assert.equal((page2.changes as Data[]).length, 2);
  });

  await t.test(
    "concurrent field patches preserve independent keys and rollback hides uncommitted changes",
    async () => {
      const patch = {
        kind: "patchFields",
        book: "b",
        object: "fields:contract",
        generation: 2,
        baseVersion: "0",
      };
      const start = (await run("status")).seq;
      await Promise.all([
        write({ ...patch, content: { title: "updated" } }),
        write({ ...patch, content: { summary: "details" } }, b),
      ]);
      const page = (await run("changes", { after: start })).changes as {
        data: { content: Data };
      }[];
      assert.deepEqual(page.at(-1)?.data.content, {
        title: "updated",
        summary: "details",
      });
      const before = await run("status");
      await assert.rejects(
        transact(a, async () => {
          await syncCommand(a, owner, free, "operations", {
            ...patch,
            opId: "rollback",
            modeVersion: 0,
            content: { title: "undo" },
          });
          throw new Error("Simulated interruption");
        }),
        /Simulated interruption/,
      );
      assert.deepEqual(await run("status"), before);
      assert.equal(
        (
          await write({
            ...patch,
            opId: "rollback",
            content: { title: "persist" },
          })
        ).status,
        "ok",
      );
    },
  );

  await t.test(
    "local mode fences reads and writes across toggles",
    async () => {
      const original = { localOnly: true, opId: "pause" };
      assert.equal((await run("mode", original)).modeVersion, 1);
      assert.equal(
        (await run("changes", { after: "0", modeVersion: 1 })).status,
        "SYNC_LOCAL_ONLY",
      );
      assert.equal(
        (await write({ ...draft, generation: 2, modeVersion: 1 })).status,
        "SYNC_LOCAL_ONLY",
      );
      assert.equal(
        (await run("mode", { localOnly: false, modeVersion: 1 })).modeVersion,
        2,
      );
      const replay = await run("mode", original);
      assert.equal(replay.modeVersion, 2);
      assert.equal(replay.localOnly, false);
      assert.equal((await run("status")).localOnly, false);
      assert.equal(
        (await write({ ...draft, generation: 2 })).status,
        "MODE_CHANGED",
      );
    },
  );

  await t.test(
    "only one resolution may replace the current chapter at its exact base",
    async () => {
      const user = "CN:other";
      await write(draft, a, user);
      const other = { ...draft, content: { ...draft.content, text: "two" } };
      const clash = await write(other, a, user);
      assert.equal(clash.status, "conflict");
      const resolve = { ...other, baseVersion: "2", resolve: clash.seq };
      assert.equal(
        (await write({ ...resolve, baseVersion: "1" }, a, user)).status,
        "STALE_VERSION",
      );
      assert.equal((await write(resolve, a, user)).status, "ok");
      assert.equal(
        (await write({ ...resolve, baseVersion: "4" }, b, user)).status,
        "STALE_VERSION",
      );
      await assert.rejects(
        write({ ...draft, content: {} }, a, user),
        /Invalid cloud sync request/,
      );
    },
  );
});
