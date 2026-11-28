import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { refreshFromZiina } from "@/lib/sync";
import { jsonError } from "@/lib/api";
import { refreshPayPalPayment } from "@/lib/paypal-sync";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const p = await prisma.payment.findUniqueOrThrow({ where: { id } });
    return NextResponse.json({ payment: p.gateway === "paypal" ? await refreshPayPalPayment(p) : await refreshFromZiina(p) });
  } catch (err) {
    return jsonError(err);
  }
}
