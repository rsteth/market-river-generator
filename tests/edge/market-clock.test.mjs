import assert from "node:assert/strict";
import test from "node:test";
import { candidateSlot } from "../../edge/market-clock.mjs";

test("selects exactly one Pacific-time candidate across DST offsets", () => {
  for (const [date, winter] of [["2026-03-06", true], ["2026-03-09", false]]) {
    assert.equal(candidateSlot(Date.parse(date + (winter ? "T14:45Z" : "T13:45Z"))), "open");
    assert.equal(candidateSlot(Date.parse(date + (winter ? "T13:45Z" : "T14:45Z"))), null);
    assert.equal(candidateSlot(Date.parse(date + (winter ? "T18:15Z" : "T17:15Z"))), "midday");
    assert.equal(candidateSlot(Date.parse(date + (winter ? "T18:20Z" : "T17:20Z"))), "close");
    assert.equal(candidateSlot(Date.parse(date + (winter ? "T21:20Z" : "T20:20Z"))), "close");
  }
  assert.equal(candidateSlot(Date.parse("2026-11-28T18:20Z")), null);
});
