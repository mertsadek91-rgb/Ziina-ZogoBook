import { NextResponse } from "next/server";
import { syncPayPal } from "@/lib/paypal-sync";
import { PayPalError, paypalConfigured } from "@/lib/paypal";

export async function POST() {
  try {
    if (!paypalConfigured()) return NextResponse.json({ error: "أضف PAYPAL_CLIENT_ID وPAYPAL_CLIENT_SECRET في إعدادات الخادم أولاً", code: "PAYPAL_NOT_CONFIGURED" }, { status: 400 });
    return NextResponse.json({ summary: await syncPayPal() });
  } catch (error) {
    if (error instanceof PayPalError && error.status === 403) {
      return NextResponse.json({
        error: error.message,
        code: "PAYPAL_PERMISSION_DENIED",
      }, { status: 403 });
    }
    const status = error instanceof PayPalError && error.status && error.status >= 400 && error.status < 500
      ? error.status : error instanceof PayPalError ? 502 : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error), code: status === 409 ? "PAYPAL_SYNC_IN_PROGRESS" : status === 502 ? "PAYPAL_UPSTREAM_UNAVAILABLE" : "PAYPAL_SYNC_FAILED" }, { status });
  }
}
