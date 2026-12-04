import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeReceivables } from "../dist/modules/analytics/receivables-summary.js";
import { overviewRange, overviewDetailInput } from "../dist/modules/analytics/overview-input.js";
import { groupOverview, invoiceDetail, overviewCsv } from "../dist/modules/analytics/overview-summary.js";
import { validateSuggestions } from "../dist/modules/analytics/overview-insights.js";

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

test("overview dates compare equal-length periods and validate ranges and drill-downs", () => {
  assert.deepEqual(overviewRange({ from: "2024-02-28", to: "2024-03-01" }, "2024-03-09"), {
    period: { from: "2024-02-28", to: "2024-03-01" },
    previousPeriod: { from: "2024-02-25", to: "2024-02-27" },
  });
  assert.throws(() => overviewRange({ from: "2023-02-29", to: "2023-03-15" }), { status: 400 });
  assert.throws(() => overviewRange({ from: "2024-04-01", to: "2024-04-04" }, "2024-04-03"), { status: 400 });
  assert.throws(() => overviewRange({ from: "2024-01-01", to: "2023-12-31" }), { status: 400 });
  assert.throws(() => overviewRange({ from: "2023-01-01", to: "2024-01-02" }), { status: 400 });
  assert.throws(() => overviewDetailInput({ view: "forecast:91" }), { status: 400 });
  assert.throws(() => overviewDetailInput({ view: "collected", page: "0" }), { status: 400 });
});

test("overview reconciles partial allocations, historical disputes, and distinct customer risk", () => {
  const { period, previousPeriod } = overviewRange({ from: "2026-03-01", to: "2026-03-15" }, "2026-03-15");
  const common = {
    customer: "Synthetic Precision Works", customerId: "tenant-customer", issuedOn: "2025-11-01",
    paid: "0", previousPaid: "0", latestReceipt: null, previousReceipt: null, disputed: false, previouslyDisputed: false,
  };
  const facts = [
    { ...common, id: "1", number: "TEST-1", dueDate: "2025-12-01", totalPaise: "10001", previousPaid: "3300", paid: "6600", disputed: true },
    { ...common, id: "2", number: "TEST-2", dueDate: "2025-12-02", totalPaise: "400" },
    { ...common, id: "3", number: "TEST-3", dueDate: "2026-03-09", issuedOn: "2026-03-01", totalPaise: "700", paid: "700", latestReceipt: "2026-03-04" },
    { ...common, id: "4", number: "TEST-4", dueDate: "2026-03-10", totalPaise: "319", paid: "100", latestReceipt: "2026-03-07" },
    { ...common, id: "5", number: "TEST-5", dueDate: "2026-06-13", totalPaise: "500" },
    { ...common, id: "6", number: "TEST-6", dueDate: "2026-06-14", totalPaise: "999" },
  ];
  const report = groupOverview(facts, period, previousPeriod, [{ month: "2026-03", current: "4100", previous: "3300" }]);
  assert.deepEqual(report.metrics, {
    outstanding: { amountPaise: "5519", count: 5 }, overdue: { amountPaise: "4020", count: 3 },
    disputed: { amountPaise: "3401", count: 1 }, dueSoon: { amountPaise: "0", count: 0 },
    collected: "4100", highRisk: 1, efficiencyBps: 7851, paymentDaysHundredths: 300,
  });
  assert.equal(report.previousMetrics.disputed.amountPaise, "0");
  assert.equal(report.previousMetrics.highRisk, 1);
  assert.deepEqual(report.forecast.windows.map(({ amountPaise }) => amountPaise), ["619", "619", "619", "1119"]);
  assert.equal(report.risk.reduce((total, { count }) => total + count, 0), 1);
  assert.equal(invoiceDetail(facts, period, { kind: "high-risk" }, 1).total, 1);
  assert.equal(invoiceDetail(facts, period, { kind: "efficiency" }, 1).total, 2);
  assert.equal(invoiceDetail(facts, period, { kind: "payment-days" }, 1).items[0].paymentDays, 3);
  assert.deepEqual(invoiceDetail(facts, period, { kind: "forecast", value: 90 }, 1).items.map(({ id }) => id), ["5", "2", "4"]);
  assert.match(overviewCsv(report), /Outstanding,INR paise,5519,8919/);
});

test("financial insights only show distinct, grounded topics with qualitative summaries", () => {
  const signals = [{ topic: "overdue", value: "234", unit: "paise" }];
  const first = { topic: "overdue", summary: "Review the largest overdue balances." };
  assert.deepEqual(validateSuggestions([first], signals), [first]);
  assert.equal(validateSuggestions([first, first], signals), null);
  assert.equal(validateSuggestions([{ ...first, topic: "disputed" }], signals), null);
  assert.equal(validateSuggestions([{ ...first, summary: "There are 50 overdue customers." }], signals), null);
});
