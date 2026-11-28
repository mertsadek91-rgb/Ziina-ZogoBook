import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  ledgerAccount: { findMany: vi.fn(), createMany: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
  ledgerEntry: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), count: vi.fn() },
  payment: { findMany: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: db }));

import { GET, POST } from "@/app/api/accounting/entries/route";
import { PATCH } from "@/app/api/accounting/entries/[id]/route";
import { POST as importEntries } from "@/app/api/accounting/import/route";
import { accountingStatement, accountingSummary } from "@/lib/ledger";
import { POST as updateAccount } from "@/app/api/accounting/accounts/route";

const payload = { date: "2026-11-20", kind: "expense", amount: "30.00", fromAccountId: "w", beneficiaryAccountId: "m", category: "other" };
const request = (body: unknown) => new Request("http://localhost/api/accounting/entries", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const existing = {
  id: "entry", date: new Date("2026-11-20T08:00:00Z"), kind: "expense", amountFils: 3000, feeFils: 0,
  fromAccountId: "w", toAccountId: null, beneficiaryAccountId: "m", source: "bank_csv", reference: "bank-ref",
};

beforeEach(() => {
  vi.resetAllMocks();
  db.ledgerAccount.findMany.mockResolvedValue([{ id: "m", kind: "partner" }]);
  db.ledgerEntry.create.mockImplementation(async ({ data }) => ({ id: "entry", ...data }));
  db.ledgerEntry.update.mockImplementation(async ({ data }) => ({ id: "entry", ...data }));
  db.ledgerEntry.findUniqueOrThrow.mockResolvedValue(existing);
  db.ledgerEntry.findUnique.mockResolvedValue(null);
});

describe("expense beneficiary persistence", () => {
  it("stores the personal beneficiary separately from the funding bank", async () => {
    const response = await POST(request(payload));
    expect(response.status).toBe(200);
    expect((await response.json()).entry).toMatchObject({ amountFils: 3000, fromAccountId: "w", beneficiaryAccountId: "m" });
    expect(db.ledgerAccount.findMany).toHaveBeenCalledWith({ where: { id: "m", active: true }, select: { id: true, kind: true } });
  });

  it.each([{ found: [] }, { found: [{ id: "m", kind: "bank" }] }])("rejects missing, inactive or non-partner beneficiaries", async ({ found }) => {
    db.ledgerAccount.findMany.mockResolvedValue(found);
    expect((await POST(request(payload))).status).toBe(400);
    expect(db.ledgerEntry.create).not.toHaveBeenCalled();
  });

  it("defaults company expenses to null and clears a stale beneficiary for other kinds", async () => {
    await POST(request({ ...payload, beneficiaryAccountId: "" }));
    expect(db.ledgerEntry.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ beneficiaryAccountId: null }) });
    await POST(request({ ...payload, kind: "transfer", toAccountId: "n" }));
    expect(db.ledgerEntry.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ kind: "transfer", beneficiaryAccountId: null }) });
  });

  it("reclassifies imported expenses while preserving bank date, amount and reference", async () => {
    const response = await PATCH(request({ ...payload, amount: 999, date: "2026-11-25", reference: "changed", beneficiaryAccountId: "" }), { params: Promise.resolve({ id: "entry" }) });
    expect(response.status).toBe(200);
    expect(db.ledgerEntry.update).toHaveBeenCalledWith({ where: { id: "entry" }, data: expect.objectContaining({
      date: existing.date, amountFils: 3000, reference: "bank-ref", beneficiaryAccountId: null,
    }) });
  });

  it("preserves an existing beneficiary if an older client omits it on edit", async () => {
    const { beneficiaryAccountId: _omitted, ...oldClient } = payload;
    await PATCH(request(oldClient), { params: Promise.resolve({ id: "entry" }) });
    expect(db.ledgerEntry.update).toHaveBeenCalledWith({ where: { id: "entry" }, data: expect.objectContaining({ beneficiaryAccountId: "m" }) });
  });

  it("clears a personal beneficiary when changing an expense into a transfer", async () => {
    await PATCH(request({ ...payload, kind: "transfer", toAccountId: "n" }), { params: Promise.resolve({ id: "entry" }) });
    expect(db.ledgerEntry.update).toHaveBeenCalledWith({ where: { id: "entry" }, data: expect.objectContaining({ beneficiaryAccountId: null }) });
  });

  it("includes expenses charged to a partner when filtering that partner's entries", async () => {
    db.ledgerEntry.findMany.mockResolvedValue([]);
    await GET(new Request("http://localhost/api/accounting/entries?account=m"));
    expect(db.ledgerEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { OR: [{ fromAccountId: "m" }, { toAccountId: "m" }, { beneficiaryAccountId: "m" }] },
      include: expect.objectContaining({ beneficiaryAccount: { select: { name: true } } }),
    }));
  });

  it("persists reviewed import beneficiaries, rejects invalid ones and still prevents duplicates", async () => {
    db.ledgerAccount.findMany.mockImplementation(async ({ where }) => where.id === "m" ? [{ id: "m", kind: "partner" }] : []);
    db.ledgerEntry.findUnique.mockImplementation(async ({ where }) => where.externalId === "duplicate" ? existing : null);
    const line = { date: existing.date.toISOString(), kind: "expense", amountFils: 3000, fromAccountId: "w", beneficiaryAccountId: "m", externalId: "personal" };
    const response = await importEntries(request({ bankAccountId: "w", lines: [
      line,
      { ...line, externalId: "company", beneficiaryAccountId: null },
      { ...line, externalId: "invalid", beneficiaryAccountId: "missing" },
      { ...line, externalId: "duplicate" },
    ] }));
    expect(await response.json()).toMatchObject({ created: 2, duplicates: 1, errors: [expect.stringContaining("شريكاً فعالاً")] });
    expect(db.ledgerEntry.create).toHaveBeenNthCalledWith(1, { data: expect.objectContaining({ source: "bank_csv", beneficiaryAccountId: "m" }) });
    expect(db.ledgerEntry.create).toHaveBeenNthCalledWith(2, { data: expect.objectContaining({ beneficiaryAccountId: null }) });
  });

  it("prevents an account type change from losing personal expense charges", async () => {
    db.ledgerAccount.findUniqueOrThrow.mockResolvedValue({ id: "custom", kind: "partner", key: null });
    db.ledgerEntry.count.mockResolvedValue(1);
    const response = await updateAccount(request({ action: "update", id: "custom", kind: "cash" }));
    expect(response.status).toBe(400);
    expect(db.ledgerAccount.update).not.toHaveBeenCalled();
  });
});

describe("summary and statement load the saved beneficiary", () => {
  it("recomputes the same remaining balance from persisted entries", async () => {
    const accounts = [
      { id: "z", key: "ziina", kind: "gateway" },
      { id: "s", key: "stripe", kind: "gateway" },
      { id: "w", key: "wio", kind: "bank" },
      { id: "m", key: "partner_mert", kind: "partner" },
      { id: "n", key: "partner_nawras", kind: "partner" },
    ].map((a) => ({ ...a, name: a.id, openingFils: 0 }));
    db.ledgerAccount.findMany.mockResolvedValue(accounts);
    // Emulate Prisma projections so forgetting the beneficiary in either loader breaks this test.
    db.ledgerEntry.findMany.mockImplementation(async ({ select }) => [Object.fromEntries(Object.keys(select).map((key) => [key, existing[key as keyof typeof existing]]))]);
    db.payment.findMany.mockResolvedValue([{
      paidAt: existing.date, createdAt: existing.date, amountFils: 10000, tipFils: 0, feeFils: 500,
      amountRefundedFils: 0, partnerAccountId: "m", gateway: "ziina",
    }]);
    const summary = await accountingSummary();
    expect(summary.report).toMatchObject({ expenses: 0, personalExpenses: 3000, netProfit: 9500 });
    expect(summary.statements.partners.find((p) => p.accountId === "m")).toMatchObject({ remaining: 6500, personalExpenses: 3000 });
    const statement = await accountingStatement("m");
    expect(statement.closing).toBe(6500);
    expect(statement.rows.some((r) => r.type === "personal_expense" && r.out === 3000)).toBe(true);
    expect(summary.reconciliation.difference).toBe(0);
  });
});
