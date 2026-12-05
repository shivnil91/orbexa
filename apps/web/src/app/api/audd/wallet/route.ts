import { parseAmountToMinor } from "@orbexa/db/money.ts";
import { auddErrorCode, depositForCompany, ensureCompanyAgent, policyFromForm, saveWalletPolicy } from "@/lib/audd";
import { formLocale, redirectTo } from "@/server/http";
import { currentUser } from "@/server/session";

export async function POST(request: Request) {
  const form = await request.formData();
  const locale = formLocale(form);
  const user = await currentUser();
  if (!user) {
    return redirectTo(request, `/${locale}/sign-in`, { next: `/${locale}/wallet` });
  }
  const intent = String(form.get("intent") ?? "");
  const key = String(form.get("idempotencyKey") ?? "");
  try {
    await ensureCompanyAgent(user.id, user.name);
    if (intent === "deposit") {
      const amount = parseAmountToMinor(String(form.get("amount") ?? ""), 2);
      await depositForCompany(user.id, amount, key);
      return redirectTo(request, `/${locale}/wallet`, { notice: "deposited" });
    }
    if (intent === "policy") {
      await saveWalletPolicy(user.id, policyFromForm(form), key);
      return redirectTo(request, `/${locale}/wallet`, { notice: "policy" });
    }
    return redirectTo(request, `/${locale}/wallet`, { error: "generic" });
  } catch (error) {
    return redirectTo(request, `/${locale}/wallet`, { error: auddErrorCode(error) });
  }
}
