import { NextResponse } from "next/server";
import { prisma, getSetting } from "@/lib/db";
import { paypalBalances, paypalConfigured, paypalCursorKey, paypalMode } from "@/lib/paypal";
import { paypalHistoryStart } from "@/lib/paypal-sync";
import { paypalRates } from "@/lib/paypal-map";
import type { PayPalTransaction } from "@/lib/paypal-map";

export async function GET() {
  if (!paypalConfigured()) return NextResponse.json({ configured: false });
  try {
    const mode = paypalMode();
    const balances = await paypalBalances();
    const events = await prisma.payPalEvent.findMany({ where: { mode, accounted: false }, orderBy: { date: "desc" }, take: 30 });
    const review = events.map(e => { const i = (e.payload as unknown as PayPalTransaction).transaction_info; return { transactionId: e.transactionId, eventCode: e.eventCode, date: e.date, currency: e.currency, amount: i.transaction_amount.value, fee: i.fee_amount?.value ?? "0", status: i.transaction_status }; });
    const bankCredits = await prisma.ledgerEntry.count({ where: { kind: "income", source: "bank_csv", description: { contains: "paypal" }, toAccount: { kind: "bank" } } });
    const valuationPending = await prisma.payment.count({ where: { gateway: "paypal", test: mode === "sandbox", currency: { not: "AED" }, archived: false } });
    return NextResponse.json({ configured: true, ok: true, mode, balances, rates: paypalRates(), historyStart: paypalHistoryStart().toISOString(), syncedThrough: await getSetting(paypalCursorKey()), lastSync: await getSetting(`paypal_last_sync_${mode}`), review, bankCredits, valuationPending });
  } catch (error) { return NextResponse.json({ configured: true, ok: false, error: error instanceof Error ? error.message : String(error) }); }
}
