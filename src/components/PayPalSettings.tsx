"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Alert, Badge, Button, Card } from "./ui";
import { PayPalSyncButton } from "./PayPalSyncButton";
import { api } from "./fetcher";
import { useI18n } from "@/lib/i18n";
import { paypalActivityName } from "@/lib/gateways";

interface Status {
  configured: boolean; ok?: boolean; error?: string; balanceWarning?: string | null; mode?: string; lastSync?: string | null; syncedThrough?: string | null;
  rates?: Record<string, number>; historyStart?: string; bankCredits?: number; valuationPending?: number;
  balances?: { as_of_time?: string; balances: { currency: string; total_balance?: { value: string } }[] };
  review?: { transactionId: string; eventCode: string; date: string; currency: string; amount: string; fee: string; status: string }[];
}
export function PayPalSettings() {
  const { lang } = useI18n(); const ar = lang === "ar";
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true); setError("");
    try { setStatus(await api<Status>("/api/paypal/status")); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return <Card className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-bold text-slate-900">PayPal</h2>
      <Badge tone={status?.ok ? "green" : "gray"}>{status?.ok ? (status.mode === "sandbox" ? "Sandbox" : "Live") : ar ? "بانتظار الاتصال" : "Not connected"}</Badge>
    </div>
    <p className="text-sm text-slate-600">{ar ? "استيراد الدفعات والعمولات والاستردادات ومتابعة حالاتها، وربطها بالشركاء وZoho. المزامنة تقرأ من PayPal ولا تنشئ دفعات أو تحويلات فيه." : "Import payments, fees and refunds, track their status, and assign partners or invoice in Zoho. Sync reads PayPal without creating payments or transfers."}</p>
    {error && <Alert tone="error">{error}</Alert>}
    {status?.error && <Alert tone="error">{status.error}</Alert>}
    {status?.balanceWarning && <Alert tone="info">{ar ? "اتصال سجل الدفعات يعمل. قراءة رصيد PayPal غير متاحة حالياً؛ يمكن مزامنة الدفعات والعمولات والاستردادات. " : "Transaction reporting is connected. PayPal balance reporting is currently unavailable; payments, fees and refunds can still be synced. "}{status.balanceWarning}</Alert>}
    {!status?.configured && <div className="space-y-2 text-xs text-slate-600">
      <p>{ar ? "في إعدادات خادم Coolify أضف بيانات تطبيق PayPal Business، ثم أعد النشر:" : "In Coolify environment variables, add your PayPal Business app credentials and redeploy:"}</p>
      <p dir="ltr" className="font-mono">PAYPAL_CLIENT_ID · PAYPAL_CLIENT_SECRET · PAYPAL_MODE=live</p>
      <p>{ar ? "فعّل صلاحية Transaction Search في تطبيق PayPal. استخدم sandbox للحساب التجريبي." : "Enable Transaction Search on the PayPal app. Use sandbox for a test account."}</p>
      <a className="text-brand underline" href="https://developer.paypal.com/dashboard/applications" target="_blank" rel="noreferrer">PayPal Apps & Credentials</a>
    </div>}
    {status?.configured && <>
      <div className="flex flex-wrap items-center gap-3"><Button variant="secondary" loading={busy} onClick={load}>{ar ? "فحص الاتصال" : "Check connection"}</Button><PayPalSyncButton onSynced={load} /><Link className="text-xs text-brand underline" href="/payments?gateway=paypal&tab=all">{ar ? "دفعات PayPal" : "PayPal payments"}</Link></div>
      <p className="text-xs text-slate-500">{ar ? "آخر مزامنة" : "Last sync"}: {status.lastSync ?? "—"} · {ar ? "التاريخ المستورد حتى" : "History imported through"}: {status.syncedThrough?.slice(0, 10) ?? "—"}</p>
      {status.balances?.balances?.map((b,i) => <p key={`${b.currency}-${i}`} className="num text-sm font-semibold">PayPal: {b.total_balance?.value ?? "—"} {b.currency}</p>)}
    </>}
    <p className="text-xs leading-relaxed text-slate-500">{ar ? "الدفعات الأصلية محفوظة بعملتها. المقابل بالدرهم تقييم محاسبي، وليس مبلغ التسوية الفعلي في البنك. الافتراضي للدولار 3.6725؛ للعملات الأخرى يمكن ضبط PAYPAL_AED_RATES. عند غياب سعر مضبوط، يستخدم النظام تحويل PayPal المرتبط بكامل صافي الدفعة إذا كانت عملة التحويل لها سعر بالدرهم. يُثبّت سعر كل دفعة عند تحويلها أول مرة. العملات بلا سعر لا تدخل حسابات الشركاء أو فواتير الدرهم." : "Original amounts are retained. AED amounts are accounting valuations, not actual bank settlements. USD defaults to 3.6725; configure PAYPAL_AED_RATES for other currencies. Without a configured rate, a linked PayPal conversion of the full net receipt into a valued currency supplies the rate. Each payment keeps its initial rate. Unvalued currencies are excluded from partner balances and AED invoices."}</p>
    <p className="text-xs text-slate-500">{ar ? "يُستورد تاريخ آخر ثلاث سنوات على دفعات، ويمكن تحديد البداية عبر PAYPAL_SYNC_START_DATE. قد تتأخر أحدث الحركات في تقارير PayPal حتى 3 ساعات." : "Up to three years of history is imported in batches; use PAYPAL_SYNC_START_DATE to select a later start. PayPal reports may lag new activity by up to three hours."}</p>
    {!!status?.valuationPending && <Alert tone="info">{ar ? `${status.valuationPending} دفعة محفوظة بعملتها الأصلية وتحتاج سعر تحويل للدرهم.` : `${status.valuationPending} payments need an AED conversion rate.`}</Alert>}
    {!!status?.bankCredits && <Alert tone="info">{ar ? `يوجد ${status.bankCredits} إيداع بنكي سابق باسم PayPal مسجل كإيراد آخر. راجعه وحوّله إلى تحويل من حساب PayPal إذا كان سحباً من البوابة، لتجنب تكرار الإيراد بعد المزامنة.` : `${status.bankCredits} historical PayPal bank credits are booked as other income. Review and reclassify gateway withdrawals as transfers from PayPal to avoid duplicate revenue.`} <Link className="underline" href="/accounting/entries?kind=income">{ar ? "مراجعة القيود" : "Review entries"}</Link></Alert>}
    {!!status?.review?.length && <div className="overflow-x-auto">
      <p className="mb-2 text-xs text-slate-600">{ar ? "حركات تحتاج مراجعة: السحوبات والمصاريف والتحويلات وتعديلات غير مرتبطة. سجّل تحويل البنك بمبلغه الفعلي، وحدّد المستفيد من أي مصروف في القيود." : "Review withdrawals, spending, transfers and unmatched adjustments. Book bank transfers at the actual amount and select the beneficiary for expenses in the ledger."}</p>
      <table className="w-full text-xs"><thead><tr><th>{ar ? "التاريخ" : "Date"}</th><th>ID</th><th>{ar ? "النوع" : "Type"}</th><th>{ar ? "المبلغ" : "Amount"}</th><th>{ar ? "رسوم PayPal" : "PayPal fee"}</th></tr></thead><tbody>{status.review.map((e,i)=><tr key={`${e.transactionId}-${e.eventCode}-${i}`} className="border-t"><td className="p-2">{e.date.slice(0,10)}</td><td>{e.transactionId}</td><td title={e.eventCode}>{paypalActivityName(e.eventCode,ar)}</td><td className="num">{e.amount} {e.currency}</td><td className="num">{e.fee} {e.currency}</td></tr>)}</tbody></table>
    </div>}
  </Card>;
}
