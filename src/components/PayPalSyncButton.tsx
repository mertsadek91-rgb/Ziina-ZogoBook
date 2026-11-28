"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Button } from "./ui";
import { api, ApiError } from "./fetcher";
import { useI18n } from "@/lib/i18n";
import type { PayPalSyncSummary } from "@/lib/paypal-sync";

export function PayPalSyncButton({ onSynced }: { onSynced?: () => void }) {
  const { lang } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function sync() {
    setBusy(true); setMessage("");
    let created = 0, updated = 0;
    try {
      for (let round = 0; round < 12; round++) {
        const { summary: s } = await api<{ summary: PayPalSyncSummary }>("/api/paypal/sync", { method: "POST" });
        created += s.created; updated += s.updated;
        setMessage(lang === "ar"
          ? `PayPal: ${created} جديدة، ${updated} محدّثة${s.catchUpPending ? ` — استيراد التاريخ حتى ${s.syncedThrough?.slice(0, 10)}` : ""}${s.valuationPending ? ` — ${s.valuationPending} دفعة تحتاج سعر تحويل للدرهم` : ""}${s.review ? ` — ${s.review} حركة تحتاج مراجعة في الإعدادات` : ""}`
          : `PayPal: ${created} new, ${updated} updated${s.catchUpPending ? ` — importing history through ${s.syncedThrough?.slice(0, 10)}` : ""}${s.valuationPending ? ` — ${s.valuationPending} payments need AED rates` : ""}${s.review ? ` — ${s.review} events to review in Settings` : ""}`);
        if (!s.catchUpPending) break;
      }
      router.refresh(); onSynced?.();
    } catch (e) {
      setMessage(e instanceof ApiError && [502, 504].includes(e.status)
        ? (lang === "ar" ? "تعذر اتصال بوابة الخادم بالتطبيق أثناء مزامنة PayPal. أعد فحص الاتصال ثم حاول مجدداً." : "The server gateway could not complete PayPal sync. Check the connection and try again.")
        : e instanceof Error ? e.message : String(e));
    }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center gap-2">
    <Button variant="secondary" loading={busy} onClick={sync}><RefreshCw className="h-4 w-4 text-blue-600" />{lang === "ar" ? "مزامنة PayPal" : "Sync PayPal"}</Button>
    {message && <p role="status" className="max-w-lg text-xs text-slate-600">{message}</p>}
  </div>;
}
