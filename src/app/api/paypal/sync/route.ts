import { NextResponse } from "next/server";
import { syncPayPal } from "@/lib/paypal-sync";
import { paypalConfigured } from "@/lib/paypal";
import { jsonError } from "@/lib/api";

export async function POST() {
  try {
    if (!paypalConfigured()) throw new Error("أضف PAYPAL_CLIENT_ID وPAYPAL_CLIENT_SECRET في إعدادات الخادم أولاً");
    return NextResponse.json({ summary: await syncPayPal() });
  } catch (error) { return jsonError(error, 502); }
}
