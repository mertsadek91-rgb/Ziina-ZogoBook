import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listPayPalTransactions, paypalBalances, paypalMode } from "@/lib/paypal";

let seq = 0;
const fetchMock = vi.fn();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("PAYPAL_CLIENT_ID", `client-${seq++}`);
  vi.stubEnv("PAYPAL_CLIENT_SECRET", "secret-never-in-url");
  vi.stubEnv("PAYPAL_MODE", "live");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("PayPal reporting client", () => {
  it("authenticates server-side and fetches every page within the same bounded window", async () => {
    fetchMock.mockResolvedValueOnce(json({ access_token: "token", expires_in: 3600 }))
      .mockResolvedValueOnce(json({ transaction_details: [{ id: "one" }], total_pages: 2 }))
      .mockResolvedValueOnce(json({ transaction_details: [{ id: "two" }], total_pages: 2 }));
    const rows = await listPayPalTransactions(new Date("2026-11-01"), new Date("2026-11-28"));
    expect(rows).toHaveLength(2);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api-m.paypal.com/v1/oauth2/token");
    expect(fetchMock.mock.calls[0][1].body).toBe("grant_type=client_credentials");
    const url = new URL(fetchMock.mock.calls[2][0]);
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("balance_affecting_records_only")).toBe("Y");
    expect(url.searchParams.get("fields")).toBe("all");
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes("secret-never-in-url"))).toBe(true);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer token");
  });
  it("accepts a zero-result reporting window without transaction_details", async () => {
    fetchMock.mockResolvedValueOnce(json({ access_token: "token" }))
      .mockResolvedValueOnce(json({ page: 1, total_pages: 0, total_items: 0 }));
    await expect(listPayPalTransactions(new Date("2026-11-01"), new Date("2026-11-02"))).resolves.toEqual([]);
  });
  it.each([{}, { total_items: 1 }, { total_items: 0, total_pages: 2 }, { total_items: 2, total_pages: 1, transaction_details: [{}] }])("rejects ambiguous or incomplete successful reports", async body => {
    fetchMock.mockResolvedValueOnce(json({ access_token: "token" })).mockResolvedValueOnce(json(body));
    await expect(listPayPalTransactions(new Date("2026-11-01"), new Date("2026-11-02"))).rejects.toThrow(/transaction response/);
  });
  it("renews an expired token once on a 401 without switching to a different host", async () => {
    fetchMock.mockResolvedValueOnce(json({ access_token: "old", expires_in: 3600 }))
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ access_token: "new", expires_in: 3600 }))
      .mockResolvedValueOnce(json({ balances: [] }));
    await paypalBalances();
    expect(fetchMock.mock.calls[3][1].headers.Authorization).toBe("Bearer new");
  });
  it("reports a missing Transaction Search permission clearly", async () => {
    fetchMock.mockResolvedValueOnce(json({ access_token: "token", expires_in: 3600 })).mockResolvedValueOnce(json({}, 403));
    await expect(listPayPalTransactions(new Date("2026-11-01"), new Date("2026-11-28"))).rejects.toThrow(/Transaction Search/);
  });
  it("identifies balance permission errors separately from Transaction Search", async () => {
    fetchMock.mockResolvedValueOnce(json({ access_token: "token", expires_in: 3600 })).mockResolvedValueOnce(json({}, 403));
    await expect(paypalBalances()).rejects.toThrow(/reporting\/balances\/read/);
  });
  it("rejects invalid environments, missing credentials, invalid ranges and truncated responses", async () => {
    vi.stubEnv("PAYPAL_MODE", "something-else"); expect(() => paypalMode()).toThrow();
    vi.stubEnv("PAYPAL_MODE", "sandbox"); vi.stubEnv("PAYPAL_CLIENT_SECRET", "");
    await expect(paypalBalances()).rejects.toThrow(/PAYPAL_CLIENT_SECRET/);
    await expect(listPayPalTransactions(new Date("2026-10-01"), new Date("2026-11-28"))).rejects.toThrow(/date range/);
    vi.stubEnv("PAYPAL_CLIENT_SECRET", "secret");
    fetchMock.mockResolvedValueOnce(json({ access_token: "token", expires_in: 3600 })).mockResolvedValueOnce(json({ total_pages: 5 }));
    await expect(listPayPalTransactions(new Date("2026-11-01"), new Date("2026-11-28"))).rejects.toThrow(/invalid transaction response/);
    expect(fetchMock.mock.calls[0][0]).toContain("api-m.sandbox.paypal.com");
  });
});
