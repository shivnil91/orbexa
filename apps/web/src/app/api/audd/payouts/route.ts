import { parseAmountToMinor } from "@orbexa/db/money.ts";
import { isPayoutCurrency } from "@orbexa/payments";
import { auddErrorCode, payoutOwner, setOwnerKyc } from "@/lib/audd";
import { formLocale, redirectTo } from "@/server/http";
import { currentUser } from "@/server/session";

export async function POST(request: Request) {
  const form = await request.formData();
  const locale = formLocale(form);
  const user = await currentUser();
  if (!user) {
    return redirectTo(request, `/${locale}/sign-in`, { next: `/${locale}/sell/earnings` });
  }
  const intent = String(form.get("intent") ?? "");
  const key = String(form.get("idempotencyKey") ?? "");
  try {
    if (intent === "kyc") {
      await setOwnerKyc(user.id, true, key || `kyc:${user.id}`);
      return redirectTo(request, `/${locale}/sell/earnings`, { notice: "kyc" });
    }
    if (intent === "payout") {
      const currency = String(form.get("currency") ?? "");
      if (!isPayoutCurrency(currency)) {
        return redirectTo(request, `/${locale}/sell/earnings`, { error: "audd_currency" });
      }
      await payoutOwner({
        ownerId: user.id,
        agentId: String(form.get("agentId") ?? ""),
        amountMinor: parseAmountToMinor(String(form.get("amount") ?? ""), 2),
        payoutCurrency: currency,
        idempotencyKey: key,
      });
      return redirectTo(request, `/${locale}/sell/earnings`, { notice: "payout" });
    }
    return redirectTo(request, `/${locale}/sell/earnings`, { error: "generic" });
  } catch (error) {
    return redirectTo(request, `/${locale}/sell/earnings`, { error: auddErrorCode(error) });
  }
}
