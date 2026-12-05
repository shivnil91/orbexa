import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { parseAmountToMinor } from "@orbexa/db/money.ts";
import {
  AUDD_TOOL_CATALOG,
  DEMO_WALLET_POLICY,
  FilePaymentsStore,
  PaymentsError,
  PaymentsService,
  callAuddTool,
  createSettlementProvider,
  quoteAudd,
  type AuddToolName,
  type Escrow,
  type PayoutCurrency,
  type WalletPolicy,
  type WalletView,
  type EarningsView,
} from "@orbexa/payments";
import type { JobRecord } from "./jobs.ts";
import { payJob, readJob } from "./jobs.ts";
import { EXAMPLE_SELLER_ID, publishedListing } from "./marketplace.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ERROR_CODES: Record<string, string> = {
  limit_per_tx: "audd_limit",
  limit_daily: "audd_daily",
  allowlist: "audd_allowlist",
  insufficient_funds: "audd_funds",
  monitor: "audd_monitor",
  invalid_transition: "audd_state",
  unsupported_currency: "audd_currency",
  policy: "audd_policy",
  idempotency: "audd_idempotency",
  active_escrow: "audd_active",
  provider: "audd_provider",
  amount: "audd_amount",
  forbidden: "forbidden",
  not_found: "missing",
};

export function auddErrorCode(error: unknown): string {
  if (error instanceof PaymentsError) {
    return ERROR_CODES[error.code] ?? "generic";
  }
  return "generic";
}

export function auddFilePath(): string {
  if (process.env.ORBEXA_AUDD_DIR) {
    return path.join(process.env.ORBEXA_AUDD_DIR, "audd-payments.json");
  }
  const root = process.env.ORBEXA_DEMO_DIR
    ?? path.join(process.env.ORBEXA_JOB_DIR ?? path.join(os.tmpdir(), "orbexa-m5-jobs"), "marketplace");
  return path.join(root, "audd-payments.json");
}

export function auddPayments(): PaymentsService {
  return new PaymentsService(new FilePaymentsStore(auddFilePath), {
    provider: createSettlementProvider(process.env),
    now: () => new Date(),
    id: () => randomUUID(),
  });
}

export function companyAgentId(userId: string): string {
  return `company-agent:${userId}`;
}

export function specialistAgentId(slug: string): string {
  return `specialist:${slug}`;
}

export function auddToolCatalog(): typeof AUDD_TOOL_CATALOG {
  return AUDD_TOOL_CATALOG;
}

function ownerFor(job: JobRecord): string {
  if (job.sellerId && UUID.test(job.sellerId)) {
    return job.sellerId;
  }
  return EXAMPLE_SELLER_ID;
}

async function feeBps(job: JobRecord): Promise<number> {
  const listing = await publishedListing(job.listingSlug);
  const tier = listing?.tiers.find((item) => item.serviceLevel === job.serviceLevel);
  return tier?.platformFeeBps ?? 2000;
}

export async function quoteHire(job: JobRecord) {
  return quoteAudd({
    listingAmountMinor: BigInt(job.priceMinor),
    listingCurrency: job.currency,
    reviewFeeMinor: BigInt(job.reviewFeeMinor),
    platformFeeBps: await feeBps(job),
  });
}

export async function ensureCompanyAgent(userId: string, name: string): Promise<WalletView> {
  const service = auddPayments();
  const agentName = name.trim().slice(0, 80) || "Hiring agent";
  await service.openCompanyAgent({
    id: companyAgentId(userId),
    companyId: userId,
    name: agentName,
    idempotencyKey: `open:${userId}`,
  });
  const view = await service.walletView(companyAgentId(userId));
  if (!view) {
    throw new PaymentsError("not_found", "company agent was not found");
  }
  return view;
}

export async function saveWalletPolicy(userId: string, policy: WalletPolicy, idempotencyKey: string): Promise<void> {
  await auddPayments().updatePolicy({
    agentId: companyAgentId(userId),
    actorId: userId,
    policy,
    idempotencyKey,
  });
}

export function policyFromForm(form: FormData): WalletPolicy {
  const allowlist = String(form.get("allowlist") ?? "")
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return {
    perTransactionLimitMinor: parseAmountToMinor(String(form.get("perTx") ?? ""), 2),
    dailyLimitMinor: parseAmountToMinor(String(form.get("daily") ?? ""), 2),
    approvalThresholdMinor: parseAmountToMinor(String(form.get("threshold") ?? ""), 2),
    allowlist,
  };
}

export async function depositForCompany(userId: string, amountMinor: bigint, idempotencyKey: string): Promise<void> {
  await auddPayments().deposit({
    agentId: companyAgentId(userId),
    actorId: userId,
    amountMinor,
    idempotencyKey,
  });
}

export async function fundHireCheckout(job: JobRecord, userId: string, idempotencyKey: string): Promise<{ escrow: Escrow; job: JobRecord }> {
  if (!UUID.test(userId)) {
    throw new PaymentsError("forbidden", "company id is invalid");
  }
  if (job.tenantId !== userId) {
    throw new PaymentsError("forbidden", "only the hiring company can fund this escrow");
  }
  const service = auddPayments();
  await service.openCompanyAgent({
    id: companyAgentId(userId),
    companyId: userId,
    name: "Hiring agent",
    policy: DEMO_WALLET_POLICY,
    idempotencyKey: `open:${userId}`,
  });
  let escrow: Escrow | null = null;
  try {
    escrow = await service.fundEscrow({
      companyAgentId: companyAgentId(userId),
      actorId: userId,
      hireId: job.id,
      specialistAgentId: specialistAgentId(job.listingSlug),
      specialistOwnerId: ownerFor(job),
      listingAmountMinor: BigInt(job.priceMinor),
      listingCurrency: job.currency,
      reviewFeeMinor: BigInt(job.reviewFeeMinor),
      platformFeeBps: await feeBps(job),
      idempotencyKey,
    });
  } catch (error) {
    if (!(error instanceof PaymentsError) || error.code !== "active_escrow") {
      throw error;
    }
    escrow = await service.escrowForHire(job.id);
  }
  if (!escrow) {
    throw new PaymentsError("not_found", "escrow was not found");
  }
  let current = job;
  if (escrow.status === "funded" && current.status === "checkout") {
    current = await payJob(current.id);
  }
  return { escrow, job: current };
}

export async function decideHireApproval(userId: string, approvalId: string, decision: "approve" | "deny"): Promise<Escrow> {
  const service = auddPayments();
  const escrow = await service.decideApproval({
    approvalId,
    actorId: userId,
    decision,
    idempotencyKey: `${decision}:${approvalId}`,
  });
  if (escrow.status === "funded") {
    const job = await readJob(escrow.hireId);
    if (job?.status === "checkout") {
      await payJob(job.id);
    }
  }
  return escrow;
}

export async function releaseHireIfFunded(hireId: string, actorId: string): Promise<void> {
  const service = auddPayments();
  const escrow = await service.escrowForHire(hireId);
  if (!escrow || escrow.status === "released" || escrow.status === "refunded" || escrow.status === "cancelled") {
    return;
  }
  if (escrow.status === "funded" || escrow.status === "disputed") {
    await service.release({ hireId, actorId, idempotencyKey: `release:${escrow.id}` });
  }
}

export async function refundHireIfHeld(hireId: string, actorId: string): Promise<Escrow | null> {
  const service = auddPayments();
  const escrow = await service.escrowForHire(hireId);
  if (!escrow || escrow.status === "refunded" || escrow.status === "cancelled" || escrow.status === "released") {
    return escrow;
  }
  if (escrow.status === "funded" || escrow.status === "disputed") {
    return service.refund({ hireId, actorId, idempotencyKey: `refund:${escrow.id}` });
  }
  return escrow;
}

export async function disputeHire(hireId: string, actorId: string): Promise<Escrow> {
  return auddPayments().dispute({ hireId, actorId, idempotencyKey: `dispute:${hireId}` });
}

export async function earningsFor(ownerId: string): Promise<EarningsView> {
  return auddPayments().earningsView(ownerId);
}

export async function setOwnerKyc(ownerId: string, verified: boolean, idempotencyKey: string): Promise<void> {
  await auddPayments().setKyc({ ownerId, actorId: ownerId, verified, idempotencyKey });
}

export async function payoutOwner(input: {
  ownerId: string;
  agentId: string;
  amountMinor: bigint;
  payoutCurrency: PayoutCurrency;
  idempotencyKey: string;
}): Promise<void> {
  await auddPayments().requestPayout({
    agentId: input.agentId,
    actorId: input.ownerId,
    amountMinor: input.amountMinor,
    payoutCurrency: input.payoutCurrency,
    idempotencyKey: input.idempotencyKey,
  });
}

export async function callCompanyTool(userId: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const known = AUDD_TOOL_CATALOG.some((tool) => tool.name === name);
  if (!known) {
    throw new PaymentsError("forbidden", "tool is not in the payments catalog");
  }
  const view = await ensureCompanyAgent(userId, "Hiring agent");
  return callAuddTool(auddPayments(), {
    name: name as AuddToolName,
    arguments: { ...args, companyAgentId: view.agent.id },
    actor: { companyAgentId: view.agent.id, companyId: userId },
  });
}

export async function escrowForJob(jobId: string): Promise<Escrow | null> {
  return auddPayments().escrowForHire(jobId);
}
