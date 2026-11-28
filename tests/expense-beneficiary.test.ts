import { describe, expect, it } from "vitest";
import {
  accountBalance, accountFlows, accountStatement, moneyReconciliation,
  partnerStatements, periodReport, validateEntry,
  type AccountLite, type EntryLite, type SaleLite,
} from "@/lib/ledger-calc";

const date = new Date("2026-11-01T12:00:00+04:00");
const accounts: AccountLite[] = [
  { id: "z", key: "ziina", name: "Ziina", kind: "gateway", openingFils: 0 },
  { id: "s", key: "stripe", name: "Stripe", kind: "gateway", openingFils: 0 },
  { id: "w", name: "Bank", kind: "bank", openingFils: 0 },
  { id: "m", name: "Mert", kind: "partner", openingFils: 0 },
  { id: "n", name: "Nawras", kind: "partner", openingFils: 0 },
];
const sales: SaleLite[] = [
  { date, grossFils: 10000, feeFils: 500, partnerAccountId: "m" },
  { date, grossFils: 10000, feeFils: 500, partnerAccountId: "n", gateway: "stripe" },
];
const expense = (fromAccountId: string, beneficiaryAccountId?: string | null): EntryLite => ({
  date, kind: "expense", amountFils: 3000, feeFils: 0, fromAccountId, beneficiaryAccountId, category: "other",
});
const partner = (entries: EntryLite[], id: string) => partnerStatements(accounts, entries, sales).partners.find((p) => p.accountId === id)!;

describe("gateway fees and expense beneficiaries", () => {
  it.each(["ziina", "stripe"])("100 AED less 5 AED %s fee leaves exactly 95, without charging the fee again", (gateway) => {
    const payment = [{ ...sales[0], gateway }];
    const p = partnerStatements(accounts, [], payment).partners[0];
    expect(p).toMatchObject({ grossFromPayments: 10000, gatewayFees: 500, entitledFromPayments: 9500, costShare: 0, remaining: 9500 });
    expect(accountStatement(accounts[3], accounts, [], payment).closing).toBe(9500);
    expect(accountBalance(accounts.find((a) => a.key === gateway)!, [], payment)).toBe(9500);
  });

  it.each([
    ["w", null, 8000, 8000, 3000], // company cost: both bear 15 AED
    ["w", "m", 6500, 9500, 0], // personal cost paid by company: Mert alone bears 30 AED
    ["n", null, 8000, 11000, 3000], // Nawras finances the shared company expense
    ["n", "m", 6500, 12500, 0], // Nawras pays for Mert: credit payer, debit beneficiary
    ["m", "m", 9500, 9500, 0], // Mert's own personal spending does not involve company money
  ])("payer %s, beneficiary %s: charge the beneficiary and reimburse the payer", (payer, beneficiary, m, n, companyCosts) => {
    const entries = [expense(payer, beneficiary)];
    expect(partner(entries, "m").remaining).toBe(m);
    expect(partner(entries, "n").remaining).toBe(n);
    const report = periodReport(accounts, entries, sales);
    expect(report.expenses).toBe(companyCosts);
    expect(report.personalExpenses).toBe(beneficiary ? 3000 : 0);
    expect(report.netProfit).toBe(19000 - companyCosts);
    expect(report.retained).toBe(m + n);
    for (const a of accounts) {
      const statement = accountStatement(a, accounts, entries, sales);
      expect(statement.closing).toBe(a.kind === "partner" ? partner(entries, a.id).remaining : accountBalance(a, entries, sales));
      expect(accountFlows(a, entries, sales).balance).toBe(accountBalance(a, entries, sales));
      if (a.kind === "partner") expect(accountBalance(a, entries, sales)).toBe(report.partners.find((p) => p.accountId === a.id)!.net);
    }
    expect(moneyReconciliation(accounts, entries, sales).difference).toBe(0);
  });

  it("deducts gateway, bank and transfer fees, shared expenses, personal costs and receipts exactly once", () => {
    const entries: EntryLite[] = [
      { date, kind: "transfer", amountFils: 15000, feeFils: 100, fromAccountId: "z", toAccountId: "w" },
      { date, kind: "expense", amountFils: 2000, feeFils: 0, fromAccountId: "w" },
      { date, kind: "bank_fee", amountFils: 400, feeFils: 0, fromAccountId: "w" },
      expense("w", "m"),
      { date, kind: "transfer", amountFils: 1000, feeFils: 0, fromAccountId: "w", toAccountId: "m" },
    ];
    expect(partner(entries, "m")).toMatchObject({ costShare: 1250, personalExpenses: 3000, due: 5250, received: 1000, remaining: 4250 });
    expect(partner(entries, "n")).toMatchObject({ costShare: 1250, personalExpenses: 0, remaining: 8250 });
    expect(periodReport(accounts, entries, sales)).toMatchObject({ gatewayFees: 1000, bankFees: 500, expenses: 2000, personalExpenses: 3000, netProfit: 16500, retained: 12500 });
    const statement = accountStatement(accounts[3], accounts, entries, sales);
    expect(statement.rows.filter((r) => r.type === "personal_expense").map((r) => r.out)).toEqual([3000]);
    expect(statement.rows.filter((r) => r.type === "cost_share").reduce((s, r) => s + r.out - r.in, 0)).toBe(1250);
    expect(statement.closing).toBe(4250);
    expect(moneyReconciliation(accounts, entries, sales).difference).toBe(0);
  });

  it("reimburses bank and transfer fees financed personally by a partner", () => {
    const entries: EntryLite[] = [
      { date, kind: "bank_fee", amountFils: 200, feeFils: 0, fromAccountId: "m" },
      { date, kind: "transfer", amountFils: 1000, feeFils: 100, fromAccountId: "m", toAccountId: "w" },
    ];
    expect(partner(entries, "m")).toMatchObject({ expensesPaid: 300, paidIn: 1000, costShare: 150, remaining: 10650 });
    expect(accountStatement(accounts[3], accounts, entries, sales).closing).toBe(10650);
    expect(moneyReconciliation(accounts, entries, sales).difference).toBe(0);
  });

  it("excludes future personal expenses and folds earlier ones into statement opening balances", () => {
    const entries = [{ ...expense("w", "m"), date: new Date("2026-11-10T12:00:00+04:00") }];
    expect(partnerStatements(accounts, entries, sales, new Date("2026-11-09T23:59:59+04:00")).partners[0].remaining).toBe(9500);
    const statement = accountStatement(accounts[3], accounts, entries, sales, new Date("2026-11-11T00:00:00+04:00"));
    expect(statement).toMatchObject({ opening: 6500, rows: [], closing: 6500 });
  });

  it("keeps allocations exact with uneven shares, other income and unassigned sales", () => {
    const uneven = [...sales.map((s, i) => ({ ...s, grossFils: i ? 20003 : 10000 })), { ...sales[0], partnerAccountId: null }];
    const entries: EntryLite[] = [expense("w", "m"), expense("n"), { date, kind: "income", amountFils: 7001, feeFils: 0, toAccountId: "w" }];
    const summary = partnerStatements(accounts, entries, uneven);
    expect(summary.partners.reduce((s, p) => s + p.costShare, 0)).toBe(-4001);
    for (const p of summary.partners) expect(accountStatement(accounts.find((a) => a.id === p.accountId)!, accounts, entries, uneven).closing).toBe(p.remaining);
    const reconciliation = moneyReconciliation(accounts, entries, uneven);
    expect(reconciliation.difference).toBe(reconciliation.unassignedNet);
  });

  it("accepts only partners as personal beneficiaries and only on expenses", () => {
    expect(validateEntry(expense("w", "m"), accounts)).toBeNull();
    expect(validateEntry(expense("w", "w"), accounts)).toBe("beneficiary");
    expect(validateEntry(expense("w", "missing"), accounts)).toBe("beneficiary");
    expect(validateEntry({ ...expense("w", "m"), kind: "bank_fee" }, accounts)).toBe("beneficiary");
    expect(validateEntry(expense("w", null), accounts)).toBeNull();
  });
});
