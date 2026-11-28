import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ configured: true, sync: vi.fn() }));
vi.mock("@/lib/paypal-sync", () => ({ syncPayPal: mocks.sync }));
vi.mock("@/lib/paypal", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/paypal")>(), paypalConfigured: () => mocks.configured }));
import { PayPalError } from "@/lib/paypal";
import { POST } from "@/app/api/paypal/sync/route";

beforeEach(() => { mocks.configured=true; mocks.sync.mockReset(); });
describe("PayPal sync HTTP failures", () => {
  it("returns permission failures as 403 JSON with an actionable message, not 502", async () => {
    mocks.sync.mockRejectedValue(new PayPalError("Transaction Search denied",403));
    const response=await POST();
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({code:"PAYPAL_PERMISSION_DENIED",error:expect.stringContaining("Save Changes")});
  });
  it("does not call PayPal with missing configuration", async () => {
    mocks.configured=false;
    const response=await POST();
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("PAYPAL_NOT_CONFIGURED");
    expect(mocks.sync).not.toHaveBeenCalled();
  });
  it("distinguishes an overlapping sync from an upstream failure", async () => {
    mocks.sync.mockRejectedValueOnce(new PayPalError("busy",409));
    expect((await POST()).status).toBe(409);
    mocks.sync.mockRejectedValueOnce(new PayPalError("unavailable",503));
    expect((await POST()).status).toBe(502);
  });
  it("does not misreport an application error as a gateway failure", async () => {
    mocks.sync.mockRejectedValue(new Error("database unavailable"));
    expect((await POST()).status).toBe(500);
  });
  it("still returns successful sync results", async () => {
    mocks.sync.mockResolvedValue({created:2,updated:1});
    const response=await POST();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({summary:{created:2,updated:1}});
  });
});
