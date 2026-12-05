import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { EscrowCard } from "@/components/escrow-card";
import { Notice } from "@/components/notice";
import { ensureCompanyAgent, escrowForJob, quoteHire, specialistAgentId } from "@/lib/audd";
import { formatAudd } from "@/lib/audd-format";
import { formatMoney } from "@/lib/format";
import { messageFor, t } from "@/lib/i18n";
import { canMutateJob, jobReadDecision } from "@/lib/job-access";
import { isSupportedLocale } from "@/lib/locale";
import { readJob } from "@/lib/jobs";
import { stripeTestNetworkEnabled } from "@/lib/payments";
import { currentUser } from "@/server/session";

export default async function CheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ job?: string; error?: string; notice?: string }>;
}) {
  const { locale } = await params;
  await connection();
  const query = await searchParams;
  if (!isSupportedLocale(locale) || !query.job) {
    notFound();
  }
  const job = await readJob(query.job);
  if (!job) {
    notFound();
  }
  const user = await currentUser();
  const decision = jobReadDecision(job.tenantId, user);
  if (decision === "sign-in") {
    redirect(`/${locale}/sign-in?next=${encodeURIComponent(`/${locale}/checkout?job=${job.id}`)}`);
  }
  if (decision === "hide") {
    notFound();
  }
  const allowMutate = canMutateJob(job.tenantId, user);
  const total = job.priceMinor;
  const error = messageFor(locale, query.error);
  let auddQuote: Awaited<ReturnType<typeof quoteHire>> | null = null;
  let auddBalance: bigint | null = null;
  let auddStatus: string | null = null;
  let auddFailed = false;
  if (user && allowMutate && job.status === "checkout") {
    try {
      auddQuote = await quoteHire(job);
      const wallet = await ensureCompanyAgent(user.id, `${user.name}'s hiring agent`);
      auddBalance = wallet.balanceMinor;
      auddStatus = (await escrowForJob(job.id))?.status ?? null;
    } catch {
      auddFailed = true;
    }
  }
  const fundable = auddStatus === null || auddStatus === "cancelled" || auddStatus === "refunded";
  let stripeReady = false;
  try {
    stripeReady = stripeTestNetworkEnabled();
  } catch {
    stripeReady = false;
  }
  return (
    <main id="content" className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-12 sm:px-8">
      <header>
        <h1 className="text-4xl font-semibold tracking-tight">{t(locale, "checkout.title")}</h1>
        <p className="mt-3 leading-7 text-muted">{t(locale, "checkout.lede")}</p>
      </header>
      <section className="rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-xl font-semibold">{job.title}</h2>
        <p className="mt-1 text-sm text-muted">{job.opportunityName}</p>
        <dl className="mt-4 grid gap-3 text-sm">
          <div className="flex justify-between gap-4"><dt>{t(locale, "checkout.level")}</dt><dd>{t(locale, `level.${job.serviceLevel}`)}</dd></div>
          <div className="flex justify-between gap-4"><dt>{t(locale, "checkout.service")}</dt><dd>{formatMoney(BigInt(job.priceMinor), job.currency, locale)}</dd></div>
          <div className="flex justify-between gap-4"><dt>{t(locale, "checkout.review")}</dt><dd>{formatMoney(BigInt(job.reviewFeeMinor), job.currency, locale)}</dd></div>
          <div className="flex justify-between gap-4"><dt>{t(locale, "checkout.platform")}</dt><dd>{formatMoney(BigInt(job.platformFeeMinor), job.currency, locale)}</dd></div>
          <div className="flex justify-between gap-4"><dt>{t(locale, "checkout.creator")}</dt><dd>{formatMoney(BigInt(job.creatorRoyaltyMinor), job.currency, locale)}</dd></div>
          <div className="flex justify-between gap-4 text-base font-semibold"><dt>{t(locale, "checkout.total")}</dt><dd>{formatMoney(BigInt(total), job.currency, locale)}</dd></div>
          <div className="flex justify-between gap-4"><dt>{t(locale, "listing.cancellation")}</dt><dd className="text-right">{t(locale, `cancel.${job.cancellationCode}`)}</dd></div>
          <div className="flex justify-between gap-4"><dt>{t(locale, "listing.payout")}</dt><dd>{t(locale, `payout.${job.payoutRelease}`)}</dd></div>
        </dl>
        {error ? <div className="mt-4"><Notice tone="error">{error}</Notice></div> : null}
        <p className="mt-4 rounded-xl bg-warning-bg p-3 text-sm leading-6 text-warning">{stripeReady || query.notice === "stripe" ? t(locale, "checkout.stripeReady") : t(locale, "checkout.simulated")}</p>
        {allowMutate ? <form className="mt-5" action={`/api/jobs/${job.id}/checkout`} method="post">
          <input type="hidden" name="locale" value={locale} />
          <button className="inline-flex min-h-11 items-center justify-center rounded-full bg-accent px-5 text-accent-foreground" type="submit">
            {t(locale, "checkout.pay")}
          </button>
        </form> : null}
      </section>
      {query.notice === "audd_pending" ? <Notice tone="info">{t(locale, "checkout.noticePending")}</Notice> : null}
      {!user && job.status === "checkout" ? <Notice>{t(locale, "checkout.auddSignIn")}</Notice> : null}
      {auddFailed ? <Notice tone="error">{messageFor(locale, "audd_provider")}</Notice> : null}
      {auddQuote && auddBalance !== null ? (
        <div className="grid gap-4">
          <EscrowCard
            locale={locale}
            title={t(locale, "checkout.auddTitle")}
            note={t(locale, "checkout.auddLede")}
            rows={[
              { label: t(locale, "checkout.auddBalance"), value: formatAudd(auddBalance) },
              { label: t(locale, "checkout.auddTotal"), value: formatAudd(auddQuote.amountMinor) },
              { label: t(locale, "checkout.auddSpecialist"), value: specialistAgentId(job.listingSlug) },
              { label: t(locale, "escrow.fee"), value: formatAudd(auddQuote.platformFeeMinor) },
              { label: t(locale, "escrow.specialist"), value: formatAudd(auddQuote.specialistMinor) },
              { label: t(locale, "escrow.review"), value: formatAudd(auddQuote.reviewFeeMinor) },
              { label: t(locale, "escrow.rate"), value: auddQuote.rate },
            ]}
            status={auddStatus}
            fund={allowMutate && fundable ? { jobId: job.id, idempotencyKey: randomUUID() } : undefined}
          />
          {auddBalance < auddQuote.amountMinor ? (
            <p className="text-sm">
              {t(locale, "checkout.auddShort")}{" "}
              <Link className="underline" href={`/${locale}/wallet`}>{t(locale, "checkout.auddTopUp")}</Link>
            </p>
          ) : null}
          {auddStatus === "pending_approval" ? (
            <p className="text-sm"><Link className="underline" href={`/${locale}/wallet`}>{t(locale, "wallet.approvals")}</Link></p>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}
