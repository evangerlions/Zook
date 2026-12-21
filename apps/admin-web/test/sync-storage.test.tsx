import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import {
  averages,
  bytes,
  period,
  type Usage,
} from "../app/components/sync-storage/metrics";
import { Composition } from "../app/components/sync-storage/overview";
const total: Usage = {
  active: 2,
  activeBytes: 2048,
  deleted: 3,
  bytes: 6144,
  trash: 4096,
  fields: 0,
  history: 1024,
  chat: 512,
  chapters: 512,
  chapterCount: 3,
  revisions: 4,
  conflicts: 0,
};
assert.equal(bytes(averages({ users: 1, total }).book), "1 KiB");
assert.equal(averages({ users: 0, total: { ...total, active: 0 } }).book, null);
assert.equal(bytes(-1024), "-1 KiB");
const days = period(
  [
    {
      at: "2026-12-02T00:30:00.000Z",
      bytes: 1,
      users: 1,
      books: 1,
      physical: 42,
    },
  ],
  7,
);
assert.equal(days.length, 8);
assert.equal(days[0].date, "2026-11-25");
assert.equal(days[0].value, undefined);
const html = renderToStaticMarkup(<Composition data={total} />);
assert.match(html, /回收站/);
assert.match(html, /66.7%/);
assert.match(html, /4 KiB/);
