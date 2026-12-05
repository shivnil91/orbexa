import { PaymentsError } from "./errors.ts";
import type { PaymentsService } from "./service.ts";
import type { PayoutCurrency } from "./types.ts";
import { PAYOUT_CURRENCIES } from "./types.ts";

/**
 * Payment tools are side effects, so they are not attached to agent_version_tools.
 * tool_catalog rejects side_effect tools. A company agent calls this dispatcher,
 * which applies the wallet limits, allowlist, and approval threshold.
 */
export const AUDD_TOOL_CATALOG = [
  {
    name: "audd_quote",
    sideEffect: false,
    description: "Quote an AUDD escrow amount for a hire, including the platform fee split. Does not move funds.",
  },
  {
    name: "audd_fund_escrow",
    sideEffect: true,
    description: "Move AUDD from the company agent wallet into escrow for a hire. Refuses the call when a limit, allowlist, or hard monitoring rule fails. Amounts at or above the approval threshold stay pending until a person approves.",
  },
  {
    name: "audd_escrow_status",
    sideEffect: false,
    description: "Read the escrow status for a hire owned by this company agent.",
  },
] as const;

export type AuddToolName = (typeof AUDD_TOOL_CATALOG)[number]["name"];

export type ToolActor = {
  companyAgentId: string;
  companyId: string;
};

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new PaymentsError("amount", `${label} is invalid`);
  }
  return value.trim();
}

function minor(value: unknown, label: string): bigint {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new PaymentsError("amount", `${label} must be a digit string`);
  }
  return BigInt(value);
}

function bps(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new PaymentsError("amount", "platform fee basis points are invalid");
  }
  return value;
}

function jsonAmount(value: bigint): string {
  return value.toString();
}

export async function callAuddTool(
  service: PaymentsService,
  call: { name: string; arguments: Record<string, unknown>; actor: ToolActor },
): Promise<Record<string, unknown>> {
  const known = AUDD_TOOL_CATALOG.find((tool) => tool.name === call.name);
  if (!known) {
    throw new PaymentsError("forbidden", "tool is not in the payments catalog");
  }
  const args = call.arguments ?? {};
  if (call.name === "audd_quote") {
    const quote = service.quote({
      listingAmountMinor: minor(args.listingAmountMinor, "listing amount"),
      listingCurrency: text(args.listingCurrency, "listing currency"),
      reviewFeeMinor: minor(args.reviewFeeMinor, "review fee"),
      platformFeeBps: bps(args.platformFeeBps),
    });
    return {
      amountAuddMinor: jsonAmount(quote.amountMinor),
      platformFeeMinor: jsonAmount(quote.platformFeeMinor),
      specialistMinor: jsonAmount(quote.specialistMinor),
      reviewFeeMinor: jsonAmount(quote.reviewFeeMinor),
      rate: quote.rate,
      currency: quote.currency,
    };
  }
  if (call.name === "audd_escrow_status") {
    const hireId = text(args.hireId, "hire id");
    const escrow = await service.escrowForHire(hireId);
    if (!escrow) {
      return { status: "none", hireId };
    }
    if (escrow.companyAgentId !== call.actor.companyAgentId) {
      throw new PaymentsError("forbidden", "escrow belongs to another company agent");
    }
    return {
      status: escrow.status,
      hireId: escrow.hireId,
      amountAuddMinor: jsonAmount(escrow.amountMinor),
      platformFeeMinor: jsonAmount(escrow.platformFeeMinor),
      specialistMinor: jsonAmount(escrow.specialistMinor),
      reviewFeeMinor: jsonAmount(escrow.reviewFeeMinor),
      approvalId: escrow.approvalId,
    };
  }
  const requestedAgent = text(args.companyAgentId, "company agent");
  if (requestedAgent !== call.actor.companyAgentId) {
    throw new PaymentsError("forbidden", "wallet does not belong to the caller");
  }
  const escrow = await service.fundEscrow({
    companyAgentId: call.actor.companyAgentId,
    actorId: call.actor.companyId,
    hireId: text(args.hireId, "hire id"),
    specialistAgentId: text(args.specialistAgentId, "specialist"),
    specialistOwnerId: text(args.specialistOwnerId, "owner"),
    listingAmountMinor: minor(args.listingAmountMinor, "listing amount"),
    listingCurrency: text(args.listingCurrency, "listing currency"),
    reviewFeeMinor: minor(args.reviewFeeMinor, "review fee"),
    platformFeeBps: bps(args.platformFeeBps),
    idempotencyKey: text(args.idempotencyKey, "idempotency key"),
  });
  return {
    status: escrow.status,
    escrowId: escrow.id,
    hireId: escrow.hireId,
    amountAuddMinor: jsonAmount(escrow.amountMinor),
    approvalId: escrow.approvalId,
  };
}

export function isPayoutCurrency(value: string): value is PayoutCurrency {
  return (PAYOUT_CURRENCIES as readonly string[]).includes(value);
}
