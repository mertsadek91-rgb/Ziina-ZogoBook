import { AED_PER_USD, decimalsOf, toMinor } from "./money";

export interface PayPalMoney { currency_code: string; value: string }
export interface PayPalTransaction {
  transaction_info: {
    transaction_id: string;
    transaction_event_code: string;
    transaction_initiation_date: string;
    transaction_updated_date?: string;
    transaction_status: string;
    transaction_amount: PayPalMoney;
    fee_amount?: PayPalMoney;
    paypal_reference_id?: string;
    paypal_reference_id_type?: string;
    invoice_id?: string;
    custom_field?: string;
    transaction_subject?: string;
    transaction_note?: string;
  };
  payer_info?: {
    email_address?: string;
    payer_name?: { given_name?: string; surname?: string; alternate_full_name?: string };
    phone_number?: { country_code?: string; national_number?: string };
  };
}

// Only customer payment types. Funding, withdrawals, FX, authorizations and sent payments
// must never become sales. Other activity remains visible for review in the PayPal status API.
const SALES = new Set(["T0000", "T0002", "T0003", "T0004", "T0005", "T0006", "T0007", "T0010", "T0011", "T0012", "T0013", "T0018", "T0019", "T0022", "T0023"]);
export const PAYPAL_REFUNDS = new Set(["T1106", "T1107", "T1201"]);
export const PAYPAL_FEE_CREDITS = new Set(["T1108", "T1109"]);

export function isPayPalSaleAdjustment(code: string): boolean {
  return PAYPAL_REFUNDS.has(code) || PAYPAL_FEE_CREDITS.has(code) || code === "T1202";
}

export function paypalAmount(m: PayPalMoney): number {
  const digits = decimalsOf(m.currency_code);
  if (!new RegExp(`^-?\\d+(?:\\.\\d{1,${Math.max(1, digits)}})?$`).test(m.value) || (digits === 0 && Number(m.value) % 1 !== 0)) throw new Error("PayPal: invalid monetary amount");
  const units = toMinor(m.value, m.currency_code);
  if (!Number.isSafeInteger(units) || Math.abs(units) > 2147483647) throw new Error("PayPal: amount exceeds the ledger limit");
  return units;
}

export function isPayPalSale(t: PayPalTransaction): boolean {
  return SALES.has(t.transaction_info.transaction_event_code) && paypalAmount(t.transaction_info.transaction_amount) > 0;
}

export function paypalRates(raw = process.env.PAYPAL_AED_RATES ?? ""): Record<string, number> {
  const extra: unknown = raw.trim() ? JSON.parse(raw) : {};
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) throw new Error("PAYPAL_AED_RATES must be a JSON object");
  for (const [currency, rate] of Object.entries(extra)) {
    if (!/^[A-Z]{3}$/.test(currency) || typeof rate !== "number" || !Number.isFinite(rate) || rate < 0.00000001 || rate > 1000000) throw new Error("PAYPAL_AED_RATES: invalid currency or rate");
  }
  return { USD: AED_PER_USD, ...Object.fromEntries(Object.entries(extra).map(([k,v])=>[k,Math.round(Number(v)*1e8)/1e8])), AED: 1 };
}

export function paypalExternalId(id: string, mode: string) { return `paypal:${mode}:${id}`; }

/** Value a sale from PayPal's conversion of its entire net receipt, using only
 * posted conversion legs explicitly referenced to this sale. */
export function linkedPayPalRate(sale: PayPalTransaction, related: PayPalTransaction[], rates: Record<string, number>) {
  const original = sale.transaction_info;
  const currency = original.transaction_amount.currency_code;
  const legs = related.map(row => row.transaction_info).filter(i =>
    i.transaction_event_code === "T0200" && i.transaction_status === "S" &&
    i.paypal_reference_id_type === "TXN" && i.paypal_reference_id === original.transaction_id);
  if (legs.length !== 2 || original.transaction_status !== "S") return;
  const debit = legs.find(i => i.transaction_amount.currency_code === currency);
  const credit = legs.find(i => i.transaction_amount.currency_code !== currency);
  if (!debit || !credit || legs.some(i => i.fee_amount && paypalAmount(i.fee_amount) !== 0)) return;
  if (original.fee_amount && original.fee_amount.currency_code !== currency) return;
  const net = paypalAmount(original.transaction_amount) + (original.fee_amount ? paypalAmount(original.fee_amount) : 0);
  const received = paypalAmount(credit.transaction_amount);
  const target = credit.transaction_amount.currency_code;
  if (net <= 0 || paypalAmount(debit.transaction_amount) !== -net || received <= 0 || !rates[target]) return;
  const ratio = (received / 10 ** decimalsOf(target)) / (net / 10 ** decimalsOf(currency));
  const rate = Math.round(rates[target] * ratio * 1e8) / 1e8;
  if (rate <= 0 || rate > 1000000) return;
  return { rate, source: `PayPal FX ${debit.transaction_id}/${credit.transaction_id}: ${debit.transaction_amount.value} ${currency}, +${credit.transaction_amount.value} ${target}; ${rates[target]} AED/${target}` };
}

/** Rebuild from stored events, never add a refund again on every sync. Rates are frozen per sale. */
export function mapPayPalSale(t: PayPalTransaction, related: PayPalTransaction[], mode: string, rate?: number | null) {
  if (!isPayPalSale(t)) throw new Error("PayPal: not a received customer payment");
  if (rate != null && (!Number.isFinite(rate) || rate <= 0)) throw new Error("PayPal: invalid exchange rate");
  const i = t.transaction_info;
  const currency = i.transaction_amount.currency_code.toUpperCase();
  const amount = paypalAmount(i.transaction_amount);
  const toBase = (units: number) => rate ? Math.round(units / 10 ** decimalsOf(currency) * rate * 100) : units;
  let refunded = 0;
  let reimbursed = 0;
  let fees = 0;
  const signedFee = (event: PayPalTransaction) => {
    const fee = event.transaction_info.fee_amount;
    if (!fee) return 0;
    if (fee.currency_code.toUpperCase() !== currency) throw new Error("PayPal: fee currency differs from payment currency; review required");
    return -paypalAmount(fee); // debit is negative in PayPal; a fee credit reduces costs
  };
  fees += signedFee(t);
  const seen = new Set<string>();
  for (const event of related) {
    const r = event.transaction_info;
    if (!isPayPalSaleAdjustment(r.transaction_event_code)) continue;
    const key = `${r.transaction_id}:${r.transaction_event_code}:${r.transaction_amount.currency_code}`;
    if (seen.has(key) || r.paypal_reference_id !== i.transaction_id || r.paypal_reference_id_type !== "TXN" || r.transaction_status !== "S") continue;
    seen.add(key);
    if (r.transaction_amount.currency_code.toUpperCase() !== currency) throw new Error("PayPal: refund currency differs from original payment");
    if (PAYPAL_REFUNDS.has(r.transaction_event_code)) {
      // Refunds and chargebacks sent by this merchant reduce this sale; incoming refunds are not revenue.
      refunded += Math.max(0, -paypalAmount(r.transaction_amount));
      fees += signedFee(event);
    } else if (r.transaction_event_code === "T1202") {
      reimbursed += Math.max(0, paypalAmount(r.transaction_amount));
      fees += signedFee(event);
    } else if (PAYPAL_FEE_CREDITS.has(r.transaction_event_code)) fees -= paypalAmount(r.transaction_amount);
  }
  refunded = Math.max(0, (i.transaction_status === "V" ? Math.max(amount, refunded) : refunded) - reimbursed);
  if (refunded > amount) throw new Error(`PayPal ${i.transaction_id}: refunds exceed the original sale; review required`);
  const grossBase = toBase(amount);
  const feeBase = toBase(fees);
  const refundBase = refunded === amount ? grossBase : toBase(refunded);
  const status = i.transaction_status === "D" ? "failed" : i.transaction_status === "P" ? "pending" : i.transaction_status === "S" || i.transaction_status === "V" ? (refunded === amount ? "refunded" : "completed") : "pending";
  const name = t.payer_info?.payer_name;
  const date = new Date(i.transaction_initiation_date);
  if (isNaN(date.getTime())) throw new Error("PayPal: invalid transaction date");
  for (const value of [grossBase, feeBase, refundBase]) if (!Number.isSafeInteger(value) || Math.abs(value) > 2147483647) throw new Error("PayPal: converted amount exceeds ledger limit");
  return {
    ziinaIntentId: paypalExternalId(i.transaction_id, mode), gateway: "paypal", source: "paypal",
    amountFils: grossBase, currency: rate ? "AED" : currency, feeFils: feeBase, tipFils: 0,
    settledFils: grossBase - feeBase, amountRefundedFils: refundBase,
    originalAmountFils: amount, originalCurrency: currency, originalFeeFils: fees,
    exchangeRate: rate ?? null,
    status, test: mode === "sandbox", createdAt: date,
    paidAt: status === "completed" || status === "refunded" ? date : null,
    orderNumber: (i.invoice_id || i.custom_field)?.trim().slice(0, 40) || null,
    message: [i.transaction_subject, i.transaction_note].filter(Boolean).join(" — ").slice(0, 1000) || null,
    customerName: (name?.alternate_full_name || [name?.given_name, name?.surname].filter(Boolean).join(" ")).trim().slice(0, 200) || null,
    customerEmail: t.payer_info?.email_address?.slice(0, 200) || null,
    customerPhone: [t.payer_info?.phone_number?.country_code, t.payer_info?.phone_number?.national_number].filter(Boolean).join("").slice(0, 40) || null,
  };
}
