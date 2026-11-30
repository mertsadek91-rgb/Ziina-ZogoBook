import { describe, expect, it } from "vitest";
import { isPayPalSale, linkedPayPalRate, mapPayPalSale, paypalAmount, paypalRates, type PayPalTransaction } from "@/lib/paypal-map";
import { accountBalance, partnerStatements, periodReport } from "@/lib/ledger-calc";
import { suggestBooking } from "@/lib/bank-csv";
import { formatMoney } from "@/lib/money";

const sale = (info: Partial<PayPalTransaction["transaction_info"]> = {}): PayPalTransaction => ({ transaction_info: {
  transaction_id: "SALE1", transaction_event_code: "T0006", transaction_status: "S",
  transaction_initiation_date: "2026-11-27T10:00:00Z", transaction_amount: { currency_code: "USD", value: "100.00" },
  fee_amount: { currency_code: "USD", value: "-5.00" }, invoice_id: "ORDER-8", ...info,
}, payer_info: { email_address: "buyer@example.com", payer_name: { given_name: "Sara", surname: "Khan" } } });
const refund = (id: string, value: string, code = "T1107") => sale({ transaction_id: id, transaction_event_code: code, transaction_amount: { currency_code: "USD", value }, fee_amount: undefined, paypal_reference_id: "SALE1", paypal_reference_id_type: "TXN" });

describe("PayPal financial mapping", () => {
  it("books the actual fee once, preserving native amounts and the valuation rate", () => {
    expect(mapPayPalSale(sale(), [], "live", 3.6725)).toMatchObject({
      ziinaIntentId: "paypal:live:SALE1", amountFils: 36725, feeFils: 1836, settledFils: 34889, currency: "AED",
      originalAmountFils: 10000, originalFeeFils: 500, originalCurrency: "USD", exchangeRate: 3.6725,
      customerName: "Sara Khan", orderNumber: "ORDER-8", status: "completed", test: false,
    });
  });
  it.each(["T0400", "T0200", "T0300", "T0100", "T1300"])("never treats %s as revenue", (code) => {
    expect(isPayPalSale(sale({ transaction_event_code: code }))).toBe(false);
  });
  it("never treats outgoing customer payments or incoming refunds as new sales", () => {
    expect(isPayPalSale(sale({ transaction_amount: { currency_code: "USD", value: "-100" } }))).toBe(false);
    expect(isPayPalSale(refund("R1", "100"))).toBe(false);
  });
  it("rebuilds cumulative refunds without counting a repeated event twice", () => {
    const r1 = refund("R1", "-20.00"), r2 = refund("R2", "-30.00");
    expect(mapPayPalSale(sale(), [r1, r2, r1], "live", 3.6725)).toMatchObject({ amountRefundedFils: 18363, feeFils: 1836, status: "completed" });
  });
  it("retains non-returned fees after a full refund, including in partner accounting", () => {
    const mapped = mapPayPalSale(sale(), [refund("R1", "-100")], "live", 3.6725);
    expect(mapped).toMatchObject({ status: "refunded", amountRefundedFils: 36725, feeFils: 1836 });
    const a = [{ id: "pp", key: "paypal", name: "PayPal", kind: "gateway", openingFils: 0 }, { id: "m", name: "Mert", kind: "partner", openingFils: 0 }];
    const rows = [{ date: mapped.createdAt, grossFils: mapped.amountFils - mapped.amountRefundedFils, feeFils: mapped.feeFils, gateway: "paypal", partnerAccountId: "m" }];
    expect(periodReport(a, [], rows).netProfit).toBe(-1836);
    expect(accountBalance(a[0], [], rows)).toBe(-1836);
    expect(partnerStatements(a, [], rows).partners[0].remaining).toBe(-1836);
  });
  it("applies actual fee credits, ignores pending refunds and unrelated references", () => {
    const pending = refund("P", "-40"); pending.transaction_info.transaction_status = "P";
    const unrelated = refund("U", "-50"); unrelated.transaction_info.paypal_reference_id = "OTHER";
    expect(mapPayPalSale(sale(), [pending, unrelated, refund("FC", "1.00", "T1109")], "live", 3.6725)).toMatchObject({ amountRefundedFils: 0, originalFeeFils: 400, feeFils: 1469 });
  });
  it.each([["P", "pending"], ["D", "failed"], ["V", "refunded"]])("maps source status %s", (code, expected) => {
    expect(mapPayPalSale(sale({ transaction_status: code }), [], "sandbox", 3.6725)).toMatchObject({ status: expected, test: true, ziinaIntentId: "paypal:sandbox:SALE1" });
  });
  it("restores a reversed sale when a chargeback reimbursement arrives", () => {
    expect(mapPayPalSale(sale({ transaction_status: "V" }), [refund("C", "-100", "T1201"), refund("CR", "100", "T1202")], "live", 3.6725)).toMatchObject({ amountRefundedFils: 0, status: "completed" });
  });
  it("keeps unsupported currencies native until a rate is explicitly supplied", () => {
    const eur = sale({ transaction_amount: { currency_code: "EUR", value: "100" }, fee_amount: { currency_code: "EUR", value: "-5" } });
    expect(mapPayPalSale(eur, [], "live")).toMatchObject({ currency: "EUR", amountFils: 10000, feeFils: 500, exchangeRate: null });
    expect(mapPayPalSale(eur, [], "live", 4.01)).toMatchObject({ currency: "AED", amountFils: 40100, feeFils: 2005 });
  });
  it("keeps both legs of a linked FX conversion out of sale fees and refunds", () => {
    const euroSale = sale({ transaction_amount: { currency_code: "EUR", value: "22.00" }, fee_amount: { currency_code: "EUR", value: "-1.39" } });
    const debit = refund("FX1", "-20.61", "T0200");
    debit.transaction_info.transaction_amount.currency_code = "EUR";
    const credit = refund("FX2", "21.90", "T0200");
    const rates = paypalRates("");
    expect(linkedPayPalRate(euroSale,[debit,credit],rates)?.rate).toBe(3.90236536);
    expect(linkedPayPalRate(euroSale,[debit,credit,credit],rates)).toBeUndefined();
    expect(linkedPayPalRate(euroSale,[debit],rates)).toBeUndefined();
    const unrelated = structuredClone(credit);
    unrelated.transaction_info.paypal_reference_id = "OTHER";
    expect(linkedPayPalRate(euroSale,[debit,unrelated],rates)).toBeUndefined();
    const partial = structuredClone(debit);
    partial.transaction_info.transaction_amount.value = "-10.00";
    expect(linkedPayPalRate(euroSale,[partial,credit],rates)).toBeUndefined();
    expect(mapPayPalSale(euroSale, [debit, credit], "live")).toMatchObject({
      currency: "EUR", amountFils: 2200, feeFils: 139, settledFils: 2061, amountRefundedFils: 0,
    });
    expect(() => mapPayPalSale(euroSale, [refund("R", "-1")], "live")).toThrow(/currency/);
  });
  it("handles PayPal zero-decimal currencies without interpreting yen as cents", () => {
    const jpy = sale({ transaction_amount: { currency_code: "JPY", value: "1000" }, fee_amount: { currency_code: "JPY", value: "-50" } });
    const mapped = mapPayPalSale(jpy, [], "live", 0.025);
    expect(mapped).toMatchObject({ amountFils: 2500, feeFils: 125, originalAmountFils: 1000, originalFeeFils: 50 });
    expect(formatMoney(1000, "JPY")).toBe("1,000 JPY");
    expect(() => paypalAmount({ currency_code: "JPY", value: "1.5" })).toThrow();
  });
  it("rejects malformed amounts, invalid rates, mismatched currencies and excess refunds", () => {
    expect(() => paypalAmount({ currency_code: "USD", value: "5e2" })).toThrow();
    expect(() => paypalAmount({ currency_code: "USD", value: "-1.001" })).toThrow();
    expect(() => paypalRates('{"EUR":0}')).toThrow();
    expect(() => paypalRates('[]')).toThrow();
    expect(() => mapPayPalSale(sale(), [], "live", -1)).toThrow();
    expect(() => mapPayPalSale(sale({ fee_amount: { currency_code: "EUR", value: "-5" } }), [], "live", 3.6725)).toThrow();
    expect(() => mapPayPalSale(sale(), [refund("R", "-101")], "live", 3.6725)).toThrow(/exceed/);
    expect(paypalRates('{"USD":4,"EUR":4.123456789}')).toEqual({ AED: 1, USD: 4, EUR: 4.12345679 });
  });
  it("classifies PayPal bank receipts as transfers, preserving sale revenue", () => {
    const line = { date: "2026-11-27T00:00:00Z", description: "Paypal", amountFils: 33518, externalId: "bank1" };
    expect(suggestBooking(line, { bankAccountId: "w", paypalAccountId: "pp", partners: [] })).toEqual({ kind: "transfer", fromAccountId: "pp", toAccountId: "w" });
  });
});
