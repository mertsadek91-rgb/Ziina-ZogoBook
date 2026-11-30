export function gatewayName(gateway?: string | null): string {
  return ({ ziina: "Ziina", stripe: "Stripe", paypal: "PayPal" } as Record<string, string>)[gateway ?? "ziina"] ?? gateway ?? "Ziina";
}

export function paypalActivityName(code: string, ar: boolean): string {
  if (code === "T1107") return ar ? "استرداد" : "Refund";
  if (["T1106", "T1201", "T1202"].includes(code)) return ar ? "عكس دفعة / نزاع" : "Reversal / dispute";
  if (["T1108", "T1109"].includes(code)) return ar ? "رد رسوم" : "Fee credit";
  if (code.startsWith("T00")) return ar ? "دفعة صادرة أو غير مصنفة" : "Sent / unclassified payment";
  if (code.startsWith("T01")) return ar ? "رسوم" : "Fee";
  if (code.startsWith("T02")) return ar ? "تحويل عملة" : "Currency conversion";
  if (code.startsWith("T03")) return ar ? "تمويل الحساب" : "Account funding";
  if (code.startsWith("T04")) return ar ? "سحب إلى البنك" : "Bank withdrawal";
  if (code === "T0600") return ar ? "سحب إلى بطاقة ائتمان" : "Credit card withdrawal";
  return ar ? "حركة أخرى" : "Other activity";
}
