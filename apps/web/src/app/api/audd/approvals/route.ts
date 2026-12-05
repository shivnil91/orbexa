import { auddErrorCode, decideHireApproval } from "@/lib/audd";
import { formLocale, redirectTo } from "@/server/http";
import { currentUser } from "@/server/session";

export async function POST(request: Request) {
  const form = await request.formData();
  const locale = formLocale(form);
  const user = await currentUser();
  if (!user) {
    return redirectTo(request, `/${locale}/sign-in`, { next: `/${locale}/wallet` });
  }
  const approvalId = String(form.get("approvalId") ?? "");
  const decision = String(form.get("decision") ?? "");
  if (decision !== "approve" && decision !== "deny") {
    return redirectTo(request, `/${locale}/wallet`, { error: "generic" });
  }
  try {
    const escrow = await decideHireApproval(user.id, approvalId, decision);
    if (decision === "approve" && escrow.status === "funded") {
      return redirectTo(request, `/${locale}/jobs/${escrow.hireId}`, { notice: "audd_funded" });
    }
    return redirectTo(request, `/${locale}/wallet`, { notice: decision === "approve" ? "approved" : "denied" });
  } catch (error) {
    return redirectTo(request, `/${locale}/wallet`, { error: auddErrorCode(error) });
  }
}
