import type { PayoutCurrency } from "./types.ts";

export type OfframpQuote = {
  id: string;
  amountAuddMinor: bigint;
  payoutCurrency: PayoutCurrency;
  fiatAmountMinor: bigint;
  rate: string;
  /** Sandbox quotes do not expire. A live quote would. */
  expiresAt: string | null;
};

export type RailTransfer = {
  txHash: string;
  fromAddress: string;
  toAddress: string;
  amountMinor: bigint;
  idempotencyKey: string;
};

export type FiatPayoutReceipt = {
  providerRef: string;
  quoteId: string;
  fiatAmountMinor: bigint;
  payoutCurrency: PayoutCurrency;
  idempotencyKey: string;
};

/**
 * Rail adapter. The ledger is the commercial record. A provider moves sandbox
 * or, later, real AUDD and pays fiat. This interface never accepts a private key.
 *
 * A live adapter would:
 * - transferAudd: ask the AUDD issuer to move tokens from the company-agent
 *   address to the escrow address, Idempotency-Key header, bearer token from
 *   AUDD_ISSUER_API_KEY.
 * - quoteOfframp / payoutFiat: ask the off-ramp for a virtual-account credit
 *   in AUD, FJD, or USD, bearer token from AUDD_OFFRAMP_API_KEY.
 * The specialist's bank sees fiat. They do not have to accept AUDD.
 */
export interface SettlementProvider {
  readonly id: string;
  quoteOfframp(input: { amountAuddMinor: bigint; payoutCurrency: PayoutCurrency }): Promise<OfframpQuote>;
  transferAudd(input: {
    fromAddress: string;
    toAddress: string;
    amountMinor: bigint;
    idempotencyKey: string;
    memo: string;
  }): Promise<RailTransfer>;
  payoutFiat(input: {
    quoteId: string;
    beneficiaryRef: string;
    idempotencyKey: string;
    amountAuddMinor: bigint;
    payoutCurrency: PayoutCurrency;
  }): Promise<FiatPayoutReceipt>;
}
