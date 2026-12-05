import { SubmitButton } from "@/components/submit-button";
import { t } from "@/lib/i18n";

export function EscrowCard({
  locale,
  title,
  status,
  rows,
  note,
  fund,
  dispute,
  refundToWallet,
}: {
  locale: string;
  title?: string;
  status: string | null;
  rows: { label: string; value: string }[];
  note: string;
  fund?: { jobId: string; idempotencyKey: string };
  dispute?: { jobId: string };
  refundToWallet?: { jobId: string };
}) {
  const statusLabel = status ? t(locale, `escrow.${status}`) : null;
  return (
    <section className="rounded-2xl border border-line bg-surface p-5">
      <h2 className="text-xl font-semibold">{title ?? t(locale, "escrow.title")}</h2>
      {statusLabel ? <p className="mt-2 text-sm font-medium">{statusLabel}</p> : null}
      <dl className="mt-4 grid gap-2 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="flex justify-between gap-4">
            <dt>{row.label}</dt>
            <dd className="text-right">{row.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-sm leading-6 text-muted">{note}</p>
      {fund ? (
        <form className="mt-4" action="/api/audd/escrow" method="post">
          <input name="locale" type="hidden" value={locale} />
          <input name="intent" type="hidden" value="fund" />
          <input name="job" type="hidden" value={fund.jobId} />
          <input name="idempotencyKey" type="hidden" value={fund.idempotencyKey} />
          <SubmitButton label={t(locale, "checkout.auddFund")} pendingLabel={t(locale, "pending")} />
        </form>
      ) : null}
      {dispute ? (
        <form className="mt-4" action="/api/audd/escrow" method="post">
          <input name="locale" type="hidden" value={locale} />
          <input name="intent" type="hidden" value="dispute" />
          <input name="job" type="hidden" value={dispute.jobId} />
          <SubmitButton label={t(locale, "escrow.dispute")} pendingLabel={t(locale, "pending")} variant="secondary" />
        </form>
      ) : null}
      {refundToWallet ? (
        <form className="mt-4" action="/api/audd/escrow" method="post">
          <input name="locale" type="hidden" value={locale} />
          <input name="intent" type="hidden" value="refund" />
          <input name="job" type="hidden" value={refundToWallet.jobId} />
          <SubmitButton label={t(locale, "escrow.refund")} pendingLabel={t(locale, "pending")} variant="secondary" />
        </form>
      ) : null}
    </section>
  );
}
