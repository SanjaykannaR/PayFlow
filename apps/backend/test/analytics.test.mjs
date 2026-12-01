import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeReceivables } from "../dist/modules/analytics/receivables-summary.js";

test("aging, risk rules, and cumulative forecasts use deterministic date and paise boundaries", () => {
  const asOf = "2026-06-01";
  const date = (offset) => new Date(Date.parse(asOf) + offset * 86_400_000).toISOString().slice(0, 10);
  const snapshot = summarizeReceivables([
    [0, 101n, false], [7, 202n, false], [30, 303n, false], [60, 404n, false], [61, 505n, false],
    [-30, 606n, false], [-31, 707n, false], [-61, 808n, true], [-91, 909n, false],
    [15, 1010n, true],
  ].map(([offset, balancePaise, disputed], index) => ({
    id: String(index), number: String(index), customer: "Synthetic customer", dueDate: date(offset), balancePaise, disputed,
  })), asOf);
  assert.deepEqual(snapshot.totals, {
    outstanding: { amountPaise: "5555", count: 10 }, overdue: { amountPaise: "3030", count: 4 },
    disputed: { amountPaise: "1818", count: 2 }, dueSoon: { amountPaise: "303", count: 2 },
  });
  assert.deepEqual(snapshot.aging.map(({ amountPaise }) => amountPaise), ["2525", "606", "707", "808", "909"]);
  assert.deepEqual(snapshot.forecast.windows.map(({ amountPaise }) => amountPaise), ["2525", "2828", "3232"]);
  assert.equal(snapshot.forecast.disputedPaise, "1818");
  assert.deepEqual(snapshot.attention.map(({ score }) => score), [100, 60, 45, 40, 25]);
  assert.deepEqual(snapshot.attention[0].reasons, ["61 days overdue (+60)", "Active dispute (+40)"]);
});

test("empty portfolios return zero balances and no watchlist entries", () => {
  const snapshot = summarizeReceivables([], "2026-06-01");
  assert.deepEqual(snapshot.totals.outstanding, { amountPaise: "0", count: 0 });
  assert.equal(snapshot.aging.every(({ percent }) => percent === 0), true);
  assert.deepEqual(snapshot.attention, []);
});
