import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Notice } from "@/components/notice";
import { SubmitButton } from "@/components/submit-button";
import { inputClass, pageClass } from "@/components/styles";
import { auddToInput, formatAudd } from "@/lib/audd-format";
import { auddErrorCode, ensureCompanyAgent } from "@/lib/audd";
import { messageFor, t } from "@/lib/i18n";
import { isSupportedLocale } from "@/lib/locale";
import { currentUser } from "@/server/session";

export const metadata: Metadata = { title: "Hiring agent wallet" };

export default async function WalletPage({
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
    redirect(`/${locale}/sign-in?next=/${locale}/wallet`);
  }
  const error = messageFor(locale, query.error);
  let view: Awaited<ReturnType<typeof ensureCompanyAgent>>;
  try {
    view = await ensureCompanyAgent(user.id, `${user.name}'s hiring agent`);
  } catch (caught) {
    const code = auddErrorCode(caught);
    return (
      <main id="content" className={`${pageClass} max-w-3xl`}>
        <h1 className="text-4xl font-semibold tracking-tight">{t(locale, "wallet.title")}</h1>
        <Notice tone="error">{messageFor(locale, code)}</Notice>
      </main>
    );
  }
  const policy = view.agent.policy;
  const depositKey = randomUUID();
  const policyKey = randomUUID();
  return (
    <main id="content" className={`${pageClass} max-w-3xl`}>
      <header>
        <h1 className="text-4xl font-semibold tracking-tight">{t(locale, "wallet.title")}</h1>
        <p className="mt-3 leading-7 text-muted">{t(locale, "wallet.lede")}</p>
      </header>
      <Notice>{t(locale, "wallet.sandbox")}</Notice>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {query.notice === "deposited" ? <Notice tone="info">{t(locale, "wallet.noticeDeposited")}</Notice> : null}
      {query.notice === "policy" ? <Notice tone="info">{t(locale, "wallet.noticePolicy")}</Notice> : null}
      {query.notice === "approved" ? <Notice tone="info">{t(locale, "wallet.noticeApproved")}</Notice> : null}
      {query.notice === "denied" ? <Notice tone="info">{t(locale, "wallet.noticeDenied")}</Notice> : null}
      <section className="rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-lg font-semibold">{view.agent.name}</h2>
        <p className="mt-3 text-3xl">{formatAudd(view.balanceMinor)}</p>
        <p className="mt-1 text-sm text-muted">{t(locale, "wallet.balance")}</p>
        <p className="mt-3 break-all text-sm">{t(locale, "wallet.address")}: {view.agent.address}</p>
      </section>
      <section className="rounded-2xl border border-line p-5">
        <h2 className="text-lg font-semibold">{t(locale, "wallet.deposit")}</h2>
        <p className="mt-2 text-sm leading-6 text-muted">{t(locale, "wallet.depositHint")}</p>
        <form className="mt-4 grid gap-3" action="/api/audd/wallet" method="post">
          <input name="locale" type="hidden" value={locale} />
          <input name="intent" type="hidden" value="deposit" />
          <input name="idempotencyKey" type="hidden" value={depositKey} />
          <label className="grid gap-2 text-sm font-medium" htmlFor="amount">
            {t(locale, "wallet.depositAmount")}
            <input className={inputClass} defaultValue="500.00" id="amount" inputMode="decimal" name="amount" required />
          </label>
          <SubmitButton label={t(locale, "wallet.depositSubmit")} pendingLabel={t(locale, "pending")} />
        </form>
      </section>
      <section className="rounded-2xl border border-line p-5">
        <h2 className="text-lg font-semibold">{t(locale, "wallet.limits")}</h2>
        <form className="mt-4 grid gap-3" action="/api/audd/wallet" method="post">
          <input name="locale" type="hidden" value={locale} />
          <input name="intent" type="hidden" value="policy" />
          <input name="idempotencyKey" type="hidden" value={policyKey} />
          <label className="grid gap-2 text-sm font-medium" htmlFor="perTx">
            {t(locale, "wallet.perTx")}
            <input className={inputClass} defaultValue={auddToInput(policy.perTransactionLimitMinor)} id="perTx" inputMode="decimal" name="perTx" required />
          </label>
          <label className="grid gap-2 text-sm font-medium" htmlFor="daily">
            {t(locale, "wallet.daily")}
            <input className={inputClass} defaultValue={auddToInput(policy.dailyLimitMinor)} id="daily" inputMode="decimal" name="daily" required />
          </label>
          <label className="grid gap-2 text-sm font-medium" htmlFor="threshold">
            {t(locale, "wallet.threshold")}
            <input className={inputClass} defaultValue={auddToInput(policy.approvalThresholdMinor)} id="threshold" inputMode="decimal" name="threshold" required />
          </label>
          <label className="grid gap-2 text-sm font-medium" htmlFor="allowlist">
            {t(locale, "wallet.allowlist")}
            <textarea className={`${inputClass} min-h-24 py-2`} defaultValue={policy.allowlist.join("\n")} id="allowlist" name="allowlist" />
          </label>
          <p className="text-sm leading-6 text-muted">{t(locale, "wallet.allowlistHint")}</p>
          <SubmitButton label={t(locale, "wallet.saveLimits")} pendingLabel={t(locale, "pending")} />
        </form>
      </section>
      <section>
        <h2 className="text-2xl font-semibold">{t(locale, "wallet.approvals")}</h2>
        {view.approvals.length === 0 ? <p className="mt-3 text-sm text-muted">{t(locale, "wallet.approvalsEmpty")}</p> : (
          <ul className="mt-3 grid gap-3">
            {view.approvals.map((approval) => (
              <li key={approval.id} className="rounded-2xl border border-line p-4">
                <p className="font-medium">{formatAudd(approval.amountMinor)}</p>
                <p className="mt-1 text-sm text-muted">{t(locale, "escrow.title")}</p>
                <div className="mt-3 flex flex-col gap-3 sm:flex-row">
                  <form action="/api/audd/approvals" method="post">
                    <input name="locale" type="hidden" value={locale} />
                    <input name="approvalId" type="hidden" value={approval.id} />
                    <input name="decision" type="hidden" value="approve" />
                    <SubmitButton label={t(locale, "wallet.approve")} pendingLabel={t(locale, "pending")} />
                  </form>
                  <form action="/api/audd/approvals" method="post">
                    <input name="locale" type="hidden" value={locale} />
                    <input name="approvalId" type="hidden" value={approval.id} />
                    <input name="decision" type="hidden" value="deny" />
                    <SubmitButton label={t(locale, "wallet.deny")} pendingLabel={t(locale, "pending")} variant="secondary" />
                  </form>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {view.flags.length > 0 ? (
        <section>
          <h2 className="text-2xl font-semibold">{t(locale, "wallet.flags")}</h2>
          <ul className="mt-3 grid gap-2 text-sm">
            {view.flags.map((flag) => (
              <li key={flag.id}>{flag.severity} · {flag.rule} · {flag.detail}</li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <h2 className="text-2xl font-semibold">{t(locale, "wallet.ledger")}</h2>
        {view.ledger.length === 0 ? <p className="mt-3 text-sm text-muted">{t(locale, "wallet.ledgerEmpty")}</p> : (
          <ol className="mt-3 grid gap-3">
            {view.ledger.slice(-12).reverse().map((txn) => (
              <li key={txn.id} className="rounded-2xl border border-line p-4">
                <p className="font-medium">{txn.kind}</p>
                <p className="text-sm text-muted">{txn.at}</p>
                <ul className="mt-2 grid gap-1 text-sm">
                  {txn.lines.map((line) => (
                    <li className="break-all" key={`${txn.id}:${line.account}:${line.direction}`}>
                      {line.direction} {line.account} {formatAudd(line.amountMinor)}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  );
}
