import test from "node:test";
import assert from "node:assert/strict";
import { assess } from "./network-assessment.mjs";
import { sampleNetwork } from "./network-probes.mjs";
import { emailEvidence } from "./email-content.mjs";
import { leoPayload } from "./leo-notifications.mjs";

const ok = { status: "ok" };
const down = { status: "down", reason: "timeout" };
const fast = { process: ok, sql: ok, appConfig: down };
const controls = { domestic: [ok, ok, ok], global: [ok, ok, ok],
  downloads: { domestic: down, global: down } };

test("one slow transfer alone is insufficient; corroborated regional loss suspends service attribution", () => {
  const one = { ...controls, downloads: { domestic: down, global: ok } };
  assert.equal(assess(fast, one, ok).signals.service, "down");
  const regional = assess(fast, { ...one, domestic: [ok, ok, down] }, ok);
  assert.equal(regional.signals.service, "unknown");
  assert.equal(regional.signals.networkDomestic, "down");
});

test("shared transfer failure cannot suppress confirmed faults or authorize intervention", () => {
  for (const origin of [ok, {status:"unknown"}]) {
    const value = assess(fast, controls, origin);
    assert.equal(value.signals.service, "unknown");
    assert.equal(value.signals.networkLocal, "down");
    assert.equal(value.emergencyAllowed, false);
  }
  assert.equal(assess(fast, controls, down).signals.service, "down");
  assert.equal(assess(fast, controls, down).emergencyAllowed, false);
  assert.equal(assess({...fast,appConfig:{...down,httpStatus:503}}, controls, ok).signals.service,"down");
  assert.equal(assess({...fast,appConfig:{...down,reason:"invalid_response"}}, controls, ok).signals.service,"down");
});

test("bounded GETs capture partial timeouts and throughput; mismatched objects are inconclusive", async () => {
  let calls = 0;
  const run = async (cmd,args) => {
    if (cmd !== "/usr/bin/curl" || args.includes("--head")) return { stdout: "200 .01 .02 .03 .04 .1" };
    assert.ok(args.includes("--noproxy") && args.includes("--max-filesize") && args.includes("/dev/null"));
    calls++;
    if (args.at(-1).includes("bootcdn")) throw Object.assign(new Error("private"),
      {code:28,stdout:"200 .01 .03 .1 .25 6 12345 2057"});
    return { stdout:"200 .01 .03 .1 .25 5.9 87533 14836" };
  };
  assert.equal((await sampleNetwork({},run)).downloads, undefined);
  assert.equal(calls, 0);
  const net = await sampleNetwork({ diagnostics:true, deadlineMs:6000 },run);
  assert.equal(calls, 2);
  assert.equal(net.downloads.domestic.bytes, 12345);
  assert.equal(net.downloads.domestic.transferMs, 5750);
  assert.equal(net.downloads.global.reason, "slow_transfer");
  const bad = await sampleNetwork({diagnostics:true},async()=>({stdout:"200 .01 .03 .1 .25 5.9 150 25"}));
  assert.equal(bad.downloads.domestic.status,"unknown");
  const item = {id:"test",signal:"networkLocal",severity:"warning",openedAt:100};
  const data = {...net,...assess(fast,net,ok),origin:ok};
  const incidents = {latestSamples:new Map([[item,{checks:{network:{data}}}]])};
  assert.match((await emailEvidence(incidents,item,"opened",200)).join(" "),/12345 B/);
  assert.match((await leoPayload(incidents,item,"opened",200)).summary,/2057B\/s/);
});
