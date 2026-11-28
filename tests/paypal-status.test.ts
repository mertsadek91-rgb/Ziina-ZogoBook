import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ configured: true, transactions: vi.fn(), balances: vi.fn() }));
vi.mock("@/lib/paypal", () => ({
  paypalConfigured: () => mocks.configured,
  paypalMode: () => "live",
  paypalCursorKey: () => "paypal_cursor",
  listPayPalTransactions: mocks.transactions,
  paypalBalances: mocks.balances,
}));
vi.mock("@/lib/paypal-sync", () => ({ paypalHistoryStart: () => new Date("2026-01-01T00:00:00Z") }));
vi.mock("@/lib/db", () => ({
  getSetting: async () => null,
  prisma: { payPalEvent: { findMany: async () => [] }, ledgerEntry: { count: async () => 0 }, payment: { count: async () => 0 } },
}));
import { GET } from "@/app/api/paypal/status/route";

beforeEach(() => {
  mocks.configured = true;
  mocks.transactions.mockReset().mockResolvedValue([]);
  mocks.balances.mockReset().mockResolvedValue({ balances: [] });
});
describe("PayPal connection capability checks", () => {
  it("reports a connected transaction feed even if balance reporting is denied", async () => {
    mocks.balances.mockRejectedValue(new Error("reporting/balances/read denied"));
    expect(await (await GET()).json()).toMatchObject({ configured: true, ok: true, mode: "live", balances: null, balanceWarning: "reporting/balances/read denied" });
    const [from, to] = mocks.transactions.mock.calls[0];
    expect(to.getTime() - from.getTime()).toBe(3600000);
  });
  it("requires Transaction Search even if balances are readable", async () => {
    mocks.transactions.mockRejectedValue(new Error("Transaction Search denied"));
    expect(await (await GET()).json()).toEqual({ configured: true, ok: false, error: "Transaction Search denied" });
  });
  it("reports both capabilities when both are available", async () => {
    expect(await (await GET()).json()).toMatchObject({ ok: true, balances: { balances: [] }, balanceWarning: null });
  });
  it("makes no PayPal calls until credentials are configured", async () => {
    mocks.configured = false;
    expect(await (await GET()).json()).toEqual({ configured: false });
    expect(mocks.transactions).not.toHaveBeenCalled();
    expect(mocks.balances).not.toHaveBeenCalled();
  });
});
