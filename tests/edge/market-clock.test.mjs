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

test("rejects the wrong seasonal UTC midday and close candidates", () => {
  // Both midday candidates can be inside the NYSE session. Exchange hours
  // alone cannot prevent the early invocation from acquiring the paid claim.
  const cases = [
    ["2026-11-30", { "17:15": null, "18:15": "midday", "17:20": null, "18:20": "close",
      "20:20": null, "21:20": "close" }],
    ["2027-03-15", { "17:15": "midday", "18:15": null, "17:20": "close", "18:20": null,
      "20:20": "close", "21:20": null }],
  ];
  for (const [day, times] of cases) {
    for (const [utc, expected] of Object.entries(times)) {
      assert.equal(candidateSlot(Date.parse(day + "T" + utc + ":00Z")), expected, day + " " + utc);
    }
  }
});
