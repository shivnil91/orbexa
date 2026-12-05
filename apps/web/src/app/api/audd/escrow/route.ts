import { auddErrorCode, disputeHire, fundHireCheckout, refundHireIfHeld } from "@/lib/audd";
import { canMutateJob } from "@/lib/job-access";
import { readJob } from "@/lib/jobs";
import { formLocale, redirectTo } from "@/server/http";
import { currentUser } from "@/server/session";

export async function POST(request: Request) {
  const form = await request.formData();
  const locale = formLocale(form);
  const user = await currentUser();
  const jobId = String(form.get("job") ?? "");
  const intent = String(form.get("intent") ?? "");
  const job = await readJob(jobId);
  if (!user || !job || !canMutateJob(job.tenantId, user)) {
    return redirectTo(request, `/${locale}/sign-in`, { error: "forbidden" });
  }
  const back = job.status === "checkout" ? `/${locale}/checkout` : `/${locale}/jobs/${job.id}`;
  try {
    if (intent === "fund") {
      const key = String(form.get("idempotencyKey") ?? "");
      if (!key) {
        return redirectTo(request, `/${locale}/checkout`, { job: job.id, error: "audd_idempotency" });
      }
      const funded = await fundHireCheckout(job, user.id, key);
      if (funded.escrow.status === "pending_approval") {
        return redirectTo(request, `/${locale}/checkout`, { job: job.id, notice: "audd_pending" });
      }
      return redirectTo(request, `/${locale}/jobs/${job.id}`);
    }
    if (intent === "dispute") {
      await disputeHire(job.id, user.id);
      return redirectTo(request, `/${locale}/jobs/${job.id}`, { notice: "audd_disputed" });
    }
    if (intent === "refund") {
      await refundHireIfHeld(job.id, user.id);
      return redirectTo(request, `/${locale}/jobs/${job.id}`, { notice: "audd_refunded" });
    }
    return redirectTo(request, back, { job: job.status === "checkout" ? job.id : undefined, error: "generic" });
  } catch (error) {
    return redirectTo(request, back, {
      job: job.status === "checkout" ? job.id : undefined,
      error: auddErrorCode(error),
    });
  }
}
