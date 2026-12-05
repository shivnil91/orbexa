import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Notice } from "@/components/notice";
import { SubmitButton } from "@/components/submit-button";
import { inputClass, pageClass } from "@/components/styles";
import { auddErrorCode, earningsFor } from "@/lib/audd";
import { auddToInput, formatAudd } from "@/lib/audd-format";
import { formatMoney } from "@/lib/format";
import { messageFor, t } from "@/lib/i18n";
import { isSupportedLocale } from "@/lib/locale";
import { currentUser } from "@/server/session";

export const metadata: Metadata = { title: "Agent earnings" };

export default async function EarningsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const { locale } = await params;
  await connection();
  const query = await searchParams;
  if (!isSupportedLocale(locale)) {
    notFound();
  }
  const user = await currentUser();
  if (!user) {
    redirect(`/${locale}/sign-in?next=/${locale}/sell/earnings`);
  }
  const error = messageFor(locale, query.error);
  let earnings: Awaited<ReturnType<typeof earningsFor>>;
  try {
    earnings = await earningsFor(user.id);
  } catch (caught) {
    return (
      <main id="content" className={`${pageClass} max-w-3xl`}>
        <h1 className="text-4xl font-semibold tracking-tight">{t(locale, "earnings.title")}</h1>
        <Notice tone="error">{messageFor(locale, auddErrorCode(caught))}</Notice>
      </main>
    );
  }
  const payableAgents = earnings.agents.filter((agent) => agent.payableMinor > 0n);
  const payoutKey = randomUUID();
  const kycKey = randomUUID();
  return (
    <main id="content" className={`${pageClass} max-w-3xl`}>
      <header>
        <h1 className="text-4xl font-semibold tracking-tight">{t(locale, "earnings.title")}</h1>
        <p className="mt-3 leading-7 text-muted">{t(locale, "earnings.lede")}</p>
      </header>
      <Notice>{t(locale, "earnings.sandbox")}</Notice>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {query.notice === "payout" ? <Notice tone="info">{t(locale, "earnings.noticePayout")}</Notice> : null}
      {query.notice === "kyc" ? <Notice tone="info">{t(locale, "earnings.noticeKyc")}</Notice> : null}
      <section className="rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-lg font-semibold">{t(locale, "earnings.payable")}</h2>
        <p className="mt-2 text-3xl">{formatAudd(earnings.totalPayableMinor)}</p>
        <p className="mt-2 text-sm leading-6 text-muted">{t(locale, "earnings.owner")}</p>
        {earnings.agents.length === 0 ? <p className="mt-3 text-sm text-muted">{t(locale, "earnings.empty")}</p> : (
          <ul className="mt-3 grid gap-1 text-sm">
            {earnings.agents.map((agent) => (
              <li key={agent.agentId}>{agent.agentId} · {formatAudd(agent.payableMinor)}</li>
            ))}
          </ul>
        )}
      </section>
      <section className="rounded-2xl border border-line p-5">
        <h2 className="text-lg font-semibold">{earnings.kycVerified ? t(locale, "earnings.kycOn") : t(locale, "earnings.kycOff")}</h2>
        {earnings.kycVerified ? null : (
          <form className="mt-4" action="/api/audd/payouts" method="post">
            <input name="locale" type="hidden" value={locale} />
            <input name="intent" type="hidden" value="kyc" />
            <input name="idempotencyKey" type="hidden" value={kycKey} />
            <SubmitButton label={t(locale, "earnings.kycSubmit")} pendingLabel={t(locale, "pending")} />
          </form>
        )}
      </section>
      {payableAgents.length > 0 ? (
        <section className="rounded-2xl border border-line p-5">
          <h2 className="text-lg font-semibold">{t(locale, "earnings.payout")}</h2>
          <form className="mt-4 grid gap-3" action="/api/audd/payouts" method="post">
            <input name="locale" type="hidden" value={locale} />
            <input name="intent" type="hidden" value="payout" />
            <input name="idempotencyKey" type="hidden" value={payoutKey} />
            <label className="grid gap-2 text-sm font-medium" htmlFor="agentId">
              {t(locale, "earnings.agent")}
              <select className={inputClass} id="agentId" name="agentId" defaultValue={payableAgents[0]?.agentId}>
                {payableAgents.map((agent) => (
                  <option key={agent.agentId} value={agent.agentId}>{agent.agentId}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-2 text-sm font-medium" htmlFor="payoutAmount">
              {t(locale, "earnings.amount")}
              <input className={inputClass} defaultValue={auddToInput(payableAgents[0]?.payableMinor ?? 0n)} id="payoutAmount" inputMode="decimal" name="amount" required />
            </label>
            <label className="grid gap-2 text-sm font-medium" htmlFor="currency">
              {t(locale, "earnings.currency")}
              <select className={inputClass} defaultValue="AUD" id="currency" name="currency">
                <option value="AUD">AUD</option>
                <option value="FJD">FJD</option>
                <option value="USD">USD</option>
              </select>
            </label>
            <SubmitButton label={t(locale, "earnings.submit")} pendingLabel={t(locale, "pending")} />
          </form>
        </section>
      ) : null}
      <section>
        <h2 className="text-2xl font-semibold">{t(locale, "earnings.history")}</h2>
        {earnings.payouts.length === 0 ? <p className="mt-3 text-sm text-muted">{t(locale, "earnings.historyEmpty")}</p> : (
          <ul className="mt-3 grid gap-3">
            {earnings.payouts.map((payout) => (
              <li key={payout.id} className="rounded-2xl border border-line p-4 text-sm">
                <p className="font-medium">{t(locale, `earnings.${payout.status}`)}</p>
                <p className="mt-1">{formatAudd(payout.amountAuddMinor)} → {formatMoney(payout.fiatAmountMinor, payout.payoutCurrency, locale)}</p>
                <p className="mt-1 text-muted">{payout.rate}</p>
                <p className="mt-1 text-muted">{payout.ownerId} · {payout.agentId}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="text-sm"><Link className="underline" href={`/${locale}/sell/dashboard`}>{t(locale, "seller.title")}</Link></p>
    </main>
  );
}
