import type { PayPalTransaction } from "./paypal-map";

export const paypalConfigured = () => !!(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET);
export function paypalMode(): "live" | "sandbox" {
  const mode = process.env.PAYPAL_MODE || "live";
  if (mode !== "live" && mode !== "sandbox") throw new Error("PAYPAL_MODE must be live or sandbox");
  return mode;
}
export const paypalCursorKey = () => `paypal_synced_until_${paypalMode()}_v1`;
const base = () => paypalMode() === "sandbox" ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com";
let cached: { key: string; token: string; expires: number } | undefined;

export class PayPalError extends Error {
  constructor(message: string, public status?: number) { super(message); }
}

async function accessToken() {
  if (!paypalConfigured()) throw new PayPalError("أضف PAYPAL_CLIENT_ID وPAYPAL_CLIENT_SECRET في إعدادات الخادم");
  const key = `${paypalMode()}:${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`;
  if (cached?.key === key && cached.expires > Date.now() + 60000) return cached.token;
  const response = await fetch(`${base()}/v1/oauth2/token`, {
    method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials", cache: "no-store", signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.access_token !== "string") throw new PayPalError("PayPal: تعذر تسجيل الاتصال؛ تحقق من Client ID وSecret ووضع Live/Sandbox", response.status);
  cached = { key, token: data.access_token, expires: Date.now() + Number(data.expires_in ?? 300) * 1000 };
  return cached.token;
}

async function get<T>(path: string, query: Record<string, string> = {}): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetch(`${base()}${path}?${new URLSearchParams(query)}`, {
      headers: { Authorization: `Bearer ${await accessToken()}` }, cache: "no-store", signal: AbortSignal.timeout(20000),
    });
    if (response.status === 401 && attempt === 0) { cached = undefined; continue; }
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      await new Promise(r => setTimeout(r, Math.min(5000, 1000 * 2 ** attempt))); continue;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new PayPalError(response.status === 403
      ? path === "/v1/reporting/balances"
        ? "PayPal: إذن قراءة الرصيد غير متاح لهذا التطبيق (reporting/balances/read)"
        : "PayPal رفض طلب Transaction Search في وضع " + paypalMode() + ". تحقق من تطابق تطبيق PayPal مع Client ID المستخدم على الخادم."
      : `PayPal: ${data.name ?? response.status} — ${data.message ?? "request failed"}`, response.status);
    return data as T;
  }
  throw new PayPalError("PayPal: request failed after retries");
}

export function paypalBalances() { return get<{ as_of_time?: string; balances: { currency: string; total_balance?: { value: string; currency_code: string }; available_balance?: { value: string; currency_code: string } }[] }>("/v1/reporting/balances"); }

/** Windows must be <=31 days. Never silently truncate a page or advance a failed window. */
export async function listPayPalTransactions(from: Date, to: Date, transactionId?: string): Promise<PayPalTransaction[]> {
  if (to.getTime() < from.getTime() || to.getTime() - from.getTime() > 31 * 86400000) throw new PayPalError("PayPal: invalid date range");
  const result: PayPalTransaction[] = [];
  for (let page = 1; page <= 100; page++) {
    const response = await get<{ transaction_details?: PayPalTransaction[]; total_pages?: number; total_items?: number }>("/v1/reporting/transactions", {
      start_date: from.toISOString(), end_date: to.toISOString(), fields: "all", balance_affecting_records_only: "Y", page_size: "500", page: String(page), ...(transactionId ? { transaction_id: transactionId } : {}),
    });
    const rows = response?.transaction_details;
    // PayPal can omit transaction_details when the search found zero transactions.
    if (page === 1 && response?.total_items === 0 && (rows === undefined || (Array.isArray(rows) && rows.length === 0)) && (response.total_pages ?? 0) <= 1) return [];
    if (!Array.isArray(rows) || (rows.length === 0 && (response.total_items || response.total_pages))) {
      throw new PayPalError("PayPal: invalid transaction response");
    }
    result.push(...rows);
    const pages = response.total_pages ?? Math.ceil((response.total_items ?? result.length) / 500);
    if (page >= pages) {
      if (response.total_items !== undefined && response.total_items !== result.length) throw new PayPalError("PayPal: incomplete transaction response");
      return result;
    }
  }
  throw new PayPalError("PayPal: too many pages; use a shorter import window");
}
