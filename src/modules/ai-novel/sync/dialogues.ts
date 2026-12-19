import type { PoolClient } from "pg";
import { id, invalid, record, version, type Data } from "./protocol.ts";

type Query = Pick<PoolClient, "query">;

// One full branch per topic. An offline replica needs its ancestors even when
// it skipped previous versions. Old branches are never replayed as AI actions.
export async function readDialogues(db: Query, owner: string, body: Data) {
  const { rows } = await db.query(
    `SELECT * FROM (
       SELECT DISTINCT ON (d.topic) d.topic,d.book,d.generation,d.seq,d.snapshot
       FROM zook_ainovel_sync_dialogues d
       LEFT JOIN zook_ainovel_sync_books b ON b.owner=d.owner AND b.book=d.book
       WHERE d.selected AND d.owner=$1 AND d.seq>$2 AND (d.book IS NULL OR (b.active AND b.generation=d.generation))
       ORDER BY d.topic,d.seq DESC
     ) heads ORDER BY seq LIMIT 1`,
    [owner, version(body.after)],
  );
  return { status: "ok", dialogues: rows };
}

export async function writeDialogue(db: Query, owner: string, body: Data) {
  const topic = id(body.topic);
  const writing = topic.startsWith("write:");
  if (!writing && !topic.startsWith("kickoff:")) invalid();
  const snapshot = body.kind === "completeTurn" ? {} : record(body.content);
  const book = writing ? id(topic.slice(6)) : null;
  const generation = writing ? body.generation : 0;
  if (book) {
    if (
      typeof generation !== "number" ||
      !Number.isInteger(generation) ||
      generation < 0 ||
      generation > 2_147_483_647
    )
      invalid();
    const active = await db.query(
      "SELECT 1 FROM zook_ainovel_sync_books WHERE owner=$1 AND book=$2 AND active AND generation=$3",
      [owner, book, generation],
    );
    if (!active.rowCount) return { status: "STALE_GENERATION" };
  } else id(topic.slice(8));
  async function register(terminal: string) {
    const result = await db.query(
      "INSERT INTO zook_ainovel_sync_turns(owner,topic,generation,terminal) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [owner, topic, generation, terminal],
    );
    return result.rowCount === 0;
  }
  if (body.kind === "completeTurn") {
    await register(id(body.terminal));
    return { status: "ok" };
  }
  if (!writing && topic !== "kickoff:" + id(snapshot.id)) invalid();
  const retired = !writing && snapshot.retired === true;
  const messages = retired
    ? [{ role: "assistant" }]
    : writing
      ? snapshot.messages
      : snapshot.rawTranscript;
  if (!Array.isArray(messages) || !messages.length) invalid();
  const last = record(messages.at(-1));
  if (last.role !== "assistant" && last.role !== "tool") invalid();
  const turn = id(body.turn);
  let reset: string | null = null;
  const resets = new Set<string>();
  if (writing) {
    if (!Array.isArray(snapshot.parts) || !Array.isArray(snapshot.compactions))
      invalid();
    for (const raw of messages) {
      const message = record(raw);
      if (
        message.contentState !== "visible" ||
        !["completed", "awaiting_user"].includes(String(message.status))
      )
        invalid();
      if (
        typeof message.payload === "string" &&
        message.payload.includes("writing_context_reset")
      ) {
        let parsed;
        try {
          parsed = JSON.parse(message.payload);
        } catch {
          invalid();
        }
        if (parsed?.kind === "writing_context_reset") {
          reset = id(message.id);
          resets.add(reset);
        }
      }
    }
  }
  const terminal = retired ? turn : id(last.id);
  const registered = await register(terminal);
  const {
    rows: [head],
  } = await db.query(
    "SELECT seq,reset_id,turn,snapshot,completed_at >= (SELECT completed_at FROM zook_ainovel_sync_turns WHERE owner=$1 AND topic=$2 AND generation=$3 AND terminal=$4) AS newer FROM zook_ainovel_sync_dialogues WHERE owner=$1 AND topic=$2 AND generation=$3 AND selected ORDER BY seq DESC LIMIT 1",
    [owner, topic, generation, terminal],
  );
  if (head?.snapshot.retired === true)
    return { status: "ok", seq: head.seq, selected: retired };
  if (retired && head?.seq !== version(body.baseVersion))
    return { status: "ok", selected: false, seq: head?.seq ?? "0" };
  let selected = true;
  if (head && !retired) {
    const old = writing ? head.snapshot.messages : head.snapshot.rawTranscript;
    const seen = await db.query(
      "SELECT 1 FROM zook_ainovel_sync_dialogues WHERE owner=$1 AND topic=$2 AND generation=$3 AND turn=$4",
      [owner, topic, generation, turn],
    );
    const oldReset = head.reset_id && !resets.has(head.reset_id);
    const ancestor = old.slice(0, -1).some((m: Data) => m.id === last.id);
    const newReset = reset && reset !== head.reset_id;
    if (seen.rowCount)
      return { status: "ok", seq: head.seq, selected: head.turn === turn };
    // An unregistered offline branch has no trustworthy completion time.
    // Keep it as a copy unless it continues the visible history or clears it.
    const independent = !messages.some((m) => m.id === old.at(-1).id);
    selected = !(
      oldReset ||
      ancestor ||
      ((head.newer || (!registered && independent)) && !newReset)
    );
  }
  const {
    rows: [saved],
  } = await db.query(
    "INSERT INTO zook_ainovel_sync_dialogues(owner,topic,book,generation,turn,reset_id,snapshot,completed_at,selected) SELECT $1,$2,$3,$4,$5,$6,$7,completed_at,$9 FROM zook_ainovel_sync_turns WHERE owner=$1 AND topic=$2 AND generation=$4 AND terminal=$8 RETURNING seq",
    [owner, topic, book, generation, turn, reset, snapshot, terminal, selected],
  );
  return { status: "ok", seq: selected ? saved.seq : head.seq, selected };
}
