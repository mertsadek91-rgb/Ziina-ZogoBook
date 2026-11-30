import { randomUUID } from "node:crypto";
import type { Payment } from "@prisma/client";
import { prisma, getSetting, setSetting } from "./db";
import { isPayPalSale, isPayPalSaleAdjustment, linkedPayPalRate, mapPayPalSale, paypalExternalId, paypalRates, type PayPalTransaction } from "./paypal-map";
import { PayPalError, listPayPalTransactions, paypalConfigured, paypalCursorKey, paypalMode } from "./paypal";

const DAY = 86400000;
export interface PayPalSyncSummary { fetched: number; created: number; updated: number; refundsUpdated: number; review: number; valuationPending: number; catchUpPending: boolean; syncedThrough: string | null }

export function paypalHistoryStart(now = new Date()): Date {
  const earliest = new Date(now);
  earliest.setUTCFullYear(earliest.getUTCFullYear() - 3);
  earliest.setUTCDate(earliest.getUTCDate() + 1);
  const raw = process.env.PAYPAL_SYNC_START_DATE;
  if (!raw) return earliest;
  const date = new Date(`${raw}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || isNaN(date.getTime()) || date.toISOString().slice(0,10) !== raw || date < earliest || date > now) throw new Error("PAYPAL_SYNC_START_DATE يجب أن يكون تاريخاً صحيحاً خلال آخر ثلاث سنوات");
  return date;
}

async function storeEvents(rows: PayPalTransaction[], mode: string): Promise<Set<string>> {
  const affected = new Set<string>();
  for (const row of rows) {
    const i = row.transaction_info;
    const currency = i.transaction_amount.currency_code.toUpperCase();
    const id = `${mode}:${i.transaction_id}:${i.transaction_event_code}:${currency}`;
    const sourceUpdatedAt = new Date(i.transaction_updated_date ?? i.transaction_initiation_date);
    const date = new Date(i.transaction_initiation_date);
    if (isNaN(sourceUpdatedAt.getTime()) || isNaN(date.getTime())) throw new Error(`PayPal: invalid date for ${i.transaction_id}`);
    const data = { mode, transactionId: i.transaction_id, eventCode: i.transaction_event_code, referenceId: i.paypal_reference_id_type === "TXN" ? i.paypal_reference_id ?? null : null, currency, date, sourceUpdatedAt, accounted: false, payload: JSON.parse(JSON.stringify(row)) };
    await prisma.payPalEvent.upsert({ where: { id }, create: { id, ...data }, update: {} });
    // A delayed/overlapping response cannot replace a newer status.
    await prisma.payPalEvent.updateMany({ where: { id, sourceUpdatedAt: { lte: sourceUpdatedAt } }, data });
    affected.add(i.transaction_id);
    if (data.referenceId) affected.add(data.referenceId);
  }
  return affected;
}

async function rebuildPayment(id: string, mode: string, rates: Record<string, number>, summary: PayPalSyncSummary, valuationOnly = false) {
  const events = await prisma.payPalEvent.findMany({ where: { mode, OR: [{ transactionId: id }, { referenceId: id }] } });
  const payloads = events.map(e => e.payload as unknown as PayPalTransaction);
  const sale = payloads.find(e => e.transaction_info.transaction_id === id && isPayPalSale(e));
  if (!sale) return;
  const externalId = paypalExternalId(id, mode);
  const existing = await prisma.payment.findUnique({ where: { ziinaIntentId: externalId } });
  const configuredRate = rates[sale.transaction_info.transaction_amount.currency_code.toUpperCase()];
  const conversion = !existing?.exchangeRate && !configuredRate ? linkedPayPalRate(sale, payloads, rates) : undefined;
  const rate = existing?.exchangeRate ? Number(existing.exchangeRate) : configuredRate ?? conversion?.rate;
  if (valuationOnly && (!rate || existing?.currency === "AED")) return;
  const fields = mapPayPalSale(sale, payloads, mode, rate);
  const { createdAt: _date, customerName, customerEmail, customerPhone, message, orderNumber, ...owned } = fields;
  const payment = await prisma.payment.upsert({
    where: { ziinaIntentId: externalId }, create: fields,
    update: { ...owned, ...(!existing?.customerName ? { customerName } : {}), ...(!existing?.customerEmail ? { customerEmail } : {}), ...(!existing?.customerPhone ? { customerPhone } : {}), ...(!existing?.message ? { message } : {}), ...(!existing?.orderNumber ? { orderNumber } : {}) },
  });
  summary[existing ? "updated" : "created"]++;
  if (fields.currency === "AED" && existing?.lastError && /^\[(ziina_check|paypal_check|valuation)\] الدفعة ليست مقوّمة بالدرهم/.test(existing.lastError)) {
    await prisma.payment.updateMany({
      where: { id: payment.id, lastError: existing.lastError, currency: "AED", zohoStatus: "error", zohoInvoiceId: null, zohoContactId: null, zohoPaymentId: null },
      data: { lastError: null, zohoStatus: "not_synced" },
    });
  }
  if (existing && existing.amountRefundedFils !== fields.amountRefundedFils) summary.refundsUpdated++;
  const accountedIds = events.filter(e => (e.transactionId === id && isPayPalSale(e.payload as unknown as PayPalTransaction)) || (e.referenceId === id && (e.payload as unknown as PayPalTransaction).transaction_info.transaction_status === "S" && isPayPalSaleAdjustment(e.eventCode))).map(e => e.id);
  await prisma.payPalEvent.updateMany({ where: { id: { in: accountedIds } }, data: { accounted: true } });
  if (!existing || existing.status !== fields.status || existing.feeFils !== fields.feeFils || existing.amountRefundedFils !== fields.amountRefundedFils || existing.currency !== fields.currency) {
    await prisma.syncLog.create({ data: { paymentId: payment.id, step: "paypal", success: true, detail: `PayPal ${id}: ${fields.status}; ${fields.originalCurrency}; ${rate ? `AED rate ${rate}` : "awaiting AED valuation"}; fees ${fields.originalFeeFils}; refunded ${fields.amountRefundedFils}${conversion ? "; " + conversion.source : ""}` } });
  }
}

/** Read-only towards PayPal. Four 30-day windows per request; a DB lease also excludes cron overlap. */
export async function syncPayPal(): Promise<PayPalSyncSummary> {
  const summary: PayPalSyncSummary = { fetched: 0, created: 0, updated: 0, refundsUpdated: 0, review: 0, valuationPending: 0, catchUpPending: false, syncedThrough: null };
  if (!paypalConfigured()) return summary;
  const mode = paypalMode();
  const rates = paypalRates();
  const lockKey = `paypal_sync_lock_${mode}`;
  const lock = `${new Date(Date.now() + 15 * 60000).toISOString()}|${randomUUID()}`;
  await prisma.setting.upsert({ where: { key: lockKey }, create: { key: lockKey, value: "" }, update: {} });
  const acquired = await prisma.setting.updateMany({ where: { key: lockKey, value: { lt: new Date().toISOString() } }, data: { value: lock } });
  if (!acquired.count) throw new PayPalError("مزامنة PayPal أخرى تعمل الآن؛ انتظر اكتمالها", 409);
  try {
    // The reporting API can lag by three hours; overlap also catches delayed fee/status changes.
    const now = new Date();
    const end = new Date(now.getTime() - 3 * 3600000);
    const initial = paypalHistoryStart(now);
    const key = paypalCursorKey();
    const cursor = await getSetting(key);
    const previous = cursor ? new Date(cursor) : null;
    if (previous && isNaN(previous.getTime())) throw new Error("PayPal: invalid saved sync cursor");
    let start = new Date(Math.max(initial.getTime(), previous ? previous.getTime() - 3 * DAY : initial.getTime()));
    for (let window = 0; start < end && window < 4; window++) {
      const to = new Date(Math.min(end.getTime(), start.getTime() + 30 * DAY));
      const rows = await listPayPalTransactions(start, to);
      summary.fetched += rows.length;
      const affected = await storeEvents(rows, mode);
      for (const id of affected) await rebuildPayment(id, mode, rates, summary);
      // Save only fully processed windows. Replaying any partially processed window is safe.
      const saved = await getSetting(key);
      const through = new Date(Math.max(to.getTime(), saved ? new Date(saved).getTime() : 0)).toISOString();
      await setSetting(key, through);
      summary.syncedThrough = through;
      start = to;
    }
    summary.catchUpPending = start < end;
    // A newly configured FX rate must also value older imported payments outside the API overlap.
    let afterId: string | undefined;
    for (;;) {
      const unvalued: Pick<Payment, "id" | "ziinaIntentId">[] = await prisma.payment.findMany({
        where: { gateway: "paypal", test: mode === "sandbox", currency: { not: "AED" }, id: { gt: afterId } },
        select: { id: true, ziinaIntentId: true }, orderBy: { id: "asc" }, take: 100,
      });
      for (const payment of unvalued) await rebuildPayment(payment.ziinaIntentId.slice(`paypal:${mode}:`.length), mode, rates, summary, true);
      if (unvalued.length < 100) break;
      afterId = unvalued[unvalued.length - 1].id;
    }
    // Pending eChecks can settle after the rolling overlap has passed.
    const pending = await prisma.payment.findMany({ where: { gateway: "paypal", test: mode === "sandbox", status: "pending", createdAt: { lt: start } }, take: 5, orderBy: { updatedAt: "asc" } });
    for (const payment of pending) await refreshPayPalPayment(payment);
    summary.valuationPending = await prisma.payment.count({ where: { gateway: "paypal", test: mode === "sandbox", currency: { not: "AED" }, archived: false } });
    summary.review = await prisma.payPalEvent.count({ where: { mode, accounted: false } });
    await setSetting(`paypal_last_sync_${mode}`, new Date().toISOString());
    return summary;
  } finally {
    await prisma.setting.updateMany({ where: { key: lockKey, value: lock }, data: { value: "" } });
  }
}

/** The reporting search uses the original transaction date even when a status changes later. */
export async function refreshPayPalPayment(payment: Payment): Promise<Payment> {
  const mode = paypalMode();
  const prefix = `paypal:${mode}:`;
  if (payment.gateway !== "paypal" || !payment.ziinaIntentId.startsWith(prefix)) throw new Error("PayPal: وضع الاتصال لا يطابق وضع هذه الدفعة");
  const id = payment.ziinaIntentId.slice(prefix.length);
  const from = new Date(payment.createdAt);
  from.setUTCHours(0, 0, 0, 0);
  const rows = await listPayPalTransactions(from, new Date(Math.min(Date.now(), from.getTime() + DAY - 1)), id);
  if (!rows.length) throw new Error("PayPal: الدفعة غير متاحة في التقارير حالياً");
  const affected = await storeEvents(rows, mode);
  const summary: PayPalSyncSummary = { fetched: rows.length, created: 0, updated: 0, refundsUpdated: 0, review: 0, valuationPending: 0, catchUpPending: false, syncedThrough: null };
  for (const transactionId of affected) await rebuildPayment(transactionId, mode, paypalRates(), summary);
  return prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
}
