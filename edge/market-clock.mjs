const pacific = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
});

export const productionCrons = [
  "45 13,14 * * MON-FRI", "15 17,18 * * MON-FRI", "20 17,18,20,21 * * MON-FRI",
];

export const pacificCandidateSlots = Object.freeze({
  "06:45": "open", "10:15": "midday", "10:20": "close", "13:20": "close",
});

export function candidateSlot(timestamp) {
  const parts = Object.fromEntries(pacific.formatToParts(new Date(timestamp)).map(({ type, value }) => [type, value]));
  if (["Sat", "Sun"].includes(parts.weekday)) return null;
  return pacificCandidateSlots[parts.hour + ":" + parts.minute] ?? null;
}
