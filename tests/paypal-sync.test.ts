import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PayPalTransaction } from "@/lib/paypal-map";

const state = vi.hoisted(() => ({
  events: new Map<string, any>(), payments: new Map<string, any>(), settings: new Map<string, string>(), logs: [] as any[],
  rows: [] as PayPalTransaction[], fail: false, enabled: true, mode: "live", calls: [] as [Date, Date][],
}));
vi.mock("@/lib/db", () => ({
  getSetting: async (key: string) => state.settings.get(key) ?? null,
  setSetting: async (key: string, value: string) => { state.settings.set(key, value); },
  prisma: {
    setting: {
      upsert: async ({ where, create }: any) => { if (!state.settings.has(where.key)) state.settings.set(where.key, create.value); },
      updateMany: async ({ where, data }: any) => {
        const value = state.settings.get(where.key);
        if (value === undefined || (typeof where.value === "string" ? value !== where.value : value >= where.value.lt)) return { count: 0 };
        state.settings.set(where.key, data.value); return { count: 1 };
      },
    },
    payPalEvent: {
      upsert: async ({ where, create }: any) => { if (!state.events.has(where.id)) state.events.set(where.id, create); },
      updateMany: async ({ where, data }: any) => {
        for (const [id, event] of state.events) {
          if (typeof where.id === "string" && id !== where.id || typeof where.id === "object" && !where.id.in.includes(id)) continue;
          if (where.sourceUpdatedAt && event.sourceUpdatedAt > where.sourceUpdatedAt.lte) continue;
          state.events.set(id, { ...event, ...data });
        }
        return { count: 1 };
      },
      findMany: async ({ where }: any) => [...state.events.values()].filter(e=>e.mode===where.mode && where.OR.some((w:any)=>w.transactionId===e.transactionId||w.referenceId&&w.referenceId===e.referenceId)),
      count: async ({ where }: any) => [...state.events.values()].filter(e=>e.mode===where.mode&&e.accounted===false).length,
    },
    payment: {
      findUnique: async ({ where }: any) => state.payments.get(where.ziinaIntentId) ?? null,
      findUniqueOrThrow: async ({ where }: any) => [...state.payments.values()].find(p=>p.id===where.id),
      upsert: async ({ where, create, update }: any) => {
        const old = state.payments.get(where.ziinaIntentId);
        const p = old ? { ...old, ...update } : { id: `p${state.payments.size+1}`, partnerAccountId: null, archived: false, ...create };
        state.payments.set(where.ziinaIntentId,p); return p;
      },
      findMany: async ({where}:any) => where.currency?.not ? [...state.payments.values()].filter(p=>p.test===where.test&&p.currency!==where.currency.not&&(!where.id.gt||p.id>where.id.gt)) : [],
      updateMany: async ({where,data}:any) => {
        const p = [...state.payments.values()].find(p=>Object.entries(where).every(([k,v])=>(p[k]??null)===v));
        if (p) Object.assign(p,data);
        return {count:p?1:0};
      },
      count: async ({ where }: any) => [...state.payments.values()].filter(p=>p.gateway==="paypal"&&p.test===where.test&&p.currency!=="AED").length,
    },
    syncLog: { create: async ({ data }: any) => { state.logs.push(data); } },
  },
}));
vi.mock("@/lib/paypal", () => ({
  PayPalError: class extends Error { constructor(message:string,public status?:number){super(message);} },
  paypalConfigured: () => state.enabled,
  paypalMode: () => state.mode,
  paypalCursorKey: () => `paypal_synced_until_${state.mode}_v1`,
  listPayPalTransactions: async (from: Date, to: Date) => {
    state.calls.push([from,to]);
    if(state.fail) throw new Error("upstream unavailable");
    return state.rows;
  },
}));
import { paypalHistoryStart, syncPayPal } from "@/lib/paypal-sync";

const sale = (overrides: Partial<PayPalTransaction["transaction_info"]> = {}): PayPalTransaction => ({ transaction_info: {
  transaction_id: "SALE1", transaction_event_code: "T0006", transaction_status: "S", transaction_initiation_date: "2026-11-27T10:00:00Z",
  transaction_amount: { currency_code: "USD", value: "100.00" }, fee_amount: { currency_code: "USD", value: "-5.00" }, ...overrides,
}, payer_info: { payer_name: { given_name: "Sara" } } });
const refund = sale({ transaction_id: "REFUND1", transaction_event_code: "T1107", transaction_amount: { currency_code: "USD", value: "-20" }, fee_amount: undefined, paypal_reference_id: "SALE1", paypal_reference_id_type: "TXN" });
beforeEach(() => {
  state.events.clear(); state.payments.clear(); state.settings.clear(); state.logs=[]; state.rows=[]; state.calls=[]; state.fail=false; state.enabled=true; state.mode="live";
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-28T10:00:00Z"));
  vi.stubEnv("PAYPAL_SYNC_START_DATE","2026-11-27"); vi.stubEnv("PAYPAL_AED_RATES", "");
});
afterEach(()=> { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("PayPal synchronization", () => {
  it("upserts without duplicates and preserves partner assignments, customer edits and the original rate", async () => {
    state.rows=[sale()];
    expect(await syncPayPal()).toMatchObject({created:1,updated:0,catchUpPending:false});
    const p=state.payments.get("paypal:live:SALE1");
    state.payments.set(p.ziinaIntentId,{...p,partnerAccountId:"m",customerName:"edited",orderNumber:"manual"});
    vi.stubEnv("PAYPAL_AED_RATES",'{"USD":4}');
    expect(await syncPayPal()).toMatchObject({created:0,updated:1});
    expect(state.payments.size).toBe(1);
    expect(state.payments.get(p.ziinaIntentId)).toMatchObject({partnerAccountId:"m",customerName:"edited",orderNumber:"manual",amountFils:36725,exchangeRate:3.6725});
  });
  it("retains a refund that arrives before its sale and applies it exactly once when the sale arrives", async () => {
    state.rows=[refund]; await syncPayPal(); expect(state.payments.size).toBe(0);
    state.rows=[sale()]; await syncPayPal();
    expect(state.payments.get("paypal:live:SALE1").amountRefundedFils).toBe(7345);
    state.rows=[sale(),refund]; await syncPayPal();
    expect(state.payments.get("paypal:live:SALE1").amountRefundedFils).toBe(7345);
    expect(state.events.size).toBe(2);
    expect([...state.events.values()].every(e=>e.accounted)).toBe(true);
  });
  it("does not overwrite a newer status with a delayed older report", async () => {
    state.rows=[sale({transaction_updated_date:"2026-11-28T05:00:00Z"})]; await syncPayPal();
    state.rows=[sale({transaction_status:"P",transaction_updated_date:"2026-11-27T10:00:00Z"})]; await syncPayPal();
    expect(state.payments.get("paypal:live:SALE1").status).toBe("completed");
  });
  it("keeps sandbox and live events, payment IDs and cursors separate", async () => {
    state.rows=[sale()]; await syncPayPal();
    state.mode="sandbox"; await syncPayPal();
    expect(state.payments.size).toBe(2);
    expect(state.payments.get("paypal:sandbox:SALE1").test).toBe(true);
    expect(state.settings.has("paypal_synced_until_live_v1")).toBe(true);
    expect(state.settings.has("paypal_synced_until_sandbox_v1")).toBe(true);
  });
  it("stores payouts, FX and outgoing payments for review without creating revenue", async () => {
    state.rows=[sale({transaction_id:"PAYOUT",transaction_event_code:"T0400",transaction_amount:{currency_code:"USD",value:"-95"}}),sale({transaction_id:"SENT",transaction_amount:{currency_code:"USD",value:"-10"}})];
    expect(await syncPayPal()).toMatchObject({created:0,review:2});
    expect(state.payments.size).toBe(0);
  });
  it("tracks an unvalued currency and converts it after a rate is configured", async () => {
    state.rows=[sale({transaction_amount:{currency_code:"EUR",value:"100"},fee_amount:{currency_code:"EUR",value:"-5"}})];
    expect(await syncPayPal()).toMatchObject({valuationPending:1});
    expect(state.payments.get("paypal:live:SALE1").currency).toBe("EUR");
    vi.stubEnv("PAYPAL_AED_RATES",'{"EUR":4}');
    state.rows=[]; // conversion works even when the old sale is no longer in the reporting window
    expect(await syncPayPal()).toMatchObject({valuationPending:0});
    expect(state.payments.get("paypal:live:SALE1")).toMatchObject({currency:"AED",amountFils:40000,feeFils:2000});
  });
  it("recovers a blocked EUR sale from both linked PayPal conversion legs and freezes its valuation", async () => {
    const eur = sale({transaction_amount:{currency_code:"EUR",value:"22"},fee_amount:{currency_code:"EUR",value:"-1.39"}});
    const fx = (id:string, currency:string, value:string) => sale({
      transaction_id:id,transaction_status:"S",transaction_event_code:"T0200",paypal_reference_id_type:"TXN",
      paypal_reference_id:"SALE1",transaction_amount:{currency_code:currency,value},fee_amount:undefined,
    });
    const debit=fx("D","EUR","-20.61"), credit=fx("C","USD","21.90");
    state.rows=[eur,debit]; await syncPayPal();
    const key="paypal:live:SALE1";
    Object.assign(state.payments.get(key),{partnerAccountId:"partner",zohoStatus:"error",lastError:"[ziina_check] الدفعة ليست مقوّمة بالدرهم (العملة: EUR)"});
    state.rows=[credit]; await syncPayPal();
    expect(state.payments.get(key)).toMatchObject({partnerAccountId:"partner",originalAmountFils:2200,originalFeeFils:139,
      currency:"AED",amountFils:8585,feeFils:542,settledFils:8043,exchangeRate:3.90236536,zohoStatus:"not_synced",lastError:null});
    expect(state.logs.at(-1).detail).toContain("PayPal FX D/C");
    vi.stubEnv("PAYPAL_AED_RATES",'{"EUR":5}'); state.rows=[eur]; await syncPayPal();
    expect(state.payments.get(key).settledFils).toBe(8043);
  });
  it("does not advance the cursor on upstream failure and always releases its lease", async () => {
    state.fail=true;
    await expect(syncPayPal()).rejects.toThrow("upstream unavailable");
    expect(state.settings.has("paypal_synced_until_live_v1")).toBe(false);
    expect(state.settings.get("paypal_sync_lock_live")).toBe("");
    state.fail=false; state.rows=[sale()]; expect(await syncPayPal()).toMatchObject({created:1});
  });
  it("does not advance the cursor when a financial event cannot be mapped safely", async () => {
    state.rows=[sale({fee_amount:{currency_code:"EUR",value:"-5"}})];
    await expect(syncPayPal()).rejects.toThrow(/fee currency/);
    expect(state.settings.has("paypal_synced_until_live_v1")).toBe(false);
  });
  it("excludes overlapping manual/cron runs using a database lease", async () => {
    state.settings.set("paypal_sync_lock_live","2026-11-28T11:00:00Z|another");
    await expect(syncPayPal()).rejects.toThrow(/مزامنة PayPal أخرى/);
    expect(state.calls).toHaveLength(0);
  });
  it("imports at most four bounded windows per run and advertises remaining history", async () => {
    vi.stubEnv("PAYPAL_SYNC_START_DATE","2025-01-01");
    expect(await syncPayPal()).toMatchObject({catchUpPending:true});
    expect(state.calls).toHaveLength(4);
    expect(state.calls.every(([from,to])=>to.getTime()-from.getTime()<=31*86400000)).toBe(true);
    const saved = state.settings.get("paypal_synced_until_live_v1")!;
    await syncPayPal();
    expect(new Date(state.settings.get("paypal_synced_until_live_v1")!).getTime()).toBeGreaterThan(new Date(saved).getTime());
  });
  it("validates the configured start date and is inert without credentials", async () => {
    vi.stubEnv("PAYPAL_SYNC_START_DATE","2026-02-31"); expect(()=>paypalHistoryStart()).toThrow();
    vi.stubEnv("PAYPAL_SYNC_START_DATE","2020-01-01"); expect(()=>paypalHistoryStart()).toThrow();
    state.enabled=false; expect(await syncPayPal()).toMatchObject({created:0,updated:0}); expect(state.calls).toHaveLength(0);
  });
});
