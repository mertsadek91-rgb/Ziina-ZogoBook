import { prisma } from "./db";
import { validateEntry } from "./ledger-calc";

const ERR: Record<string, string> = {
  amount: "المبلغ يجب أن يكون أكبر من صفر",
  accounts: "اختر الحساب المناسب لنوع العملية",
  same_account: "لا يمكن التحويل من الحساب إلى نفسه",
  kind: "نوع العملية غير صالح",
  beneficiary: "المستفيد من المصروف الشخصي يجب أن يكون شريكاً فعالاً",
};

/** Validate beneficiary independently from the account that actually paid the expense. */
export async function validateLedgerEntry(entry: Parameters<typeof validateEntry>[0]) {
  const accounts = entry.beneficiaryAccountId
    ? await prisma.ledgerAccount.findMany({ where: { id: entry.beneficiaryAccountId, active: true }, select: { id: true, kind: true } })
    : [];
  const bad = validateEntry(entry, accounts);
  if (bad) throw new Error(ERR[bad] ?? bad);
}
