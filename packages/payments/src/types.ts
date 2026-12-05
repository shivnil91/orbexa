export const AUDD = "AUDD" as const;

export const PAYOUT_CURRENCIES = ["AUD", "FJD", "USD"] as const;

export type PayoutCurrency = (typeof PAYOUT_CURRENCIES)[number];

export type WalletPolicy = {
  perTransactionLimitMinor: bigint;
  dailyLimitMinor: bigint;
  /** Amounts at or above this value wait for a person. Zero means every payment waits. */
  approvalThresholdMinor: bigint;
  /** Empty allows any specialist agent. A non-empty list is exhaustive. */
  allowlist: string[];
};

export const DEMO_WALLET_POLICY: WalletPolicy = {
  perTransactionLimitMinor: 500_000n,
  dailyLimitMinor: 2_000_000n,
  approvalThresholdMinor: 100_000n,
  allowlist: [],
};

export type CompanyAgent = {
  id: string;
  companyId: string;
  name: string;
  /** Sandbox address label. Not a key and not an on-chain account this process can sign for. */
  address: string;
  policy: WalletPolicy;
  createdAt: string;
};

export type OwnershipRecord = {
  id: string;
  agentId: string;
  ownerId: string;
  at: string;
  reason: "registered" | "transfer";
};

export type OwnerCompliance = {
  ownerId: string;
  kycVerified: boolean;
  verifiedAt: string | null;
};

export type EscrowStatus =
  | "pending_approval"
  | "funded"
  | "disputed"
  | "released"
  | "refunded"
  | "cancelled";

export type Escrow = {
  id: string;
  hireId: string;
  companyAgentId: string;
  specialistAgentId: string;
  amountMinor: bigint;
  currency: typeof AUDD;
  platformFeeBps: number;
  reviewFeeMinor: bigint;
  platformFeeMinor: bigint;
  specialistMinor: bigint;
  status: EscrowStatus;
  approvalId: string | null;
  flagIds: string[];
  quoteRate: string;
  createdAt: string;
  updatedAt: string;
};

export type ApprovalStatus = "pending" | "approved" | "denied";

export type Approval = {
  id: string;
  escrowId: string;
  companyAgentId: string;
  companyId: string;
  amountMinor: bigint;
  status: ApprovalStatus;
  requestedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
};

export type PayoutStatus = "held_kyc" | "settled" | "cancelled";

export type Payout = {
  id: string;
  agentId: string;
  /** Owner resolved when the payout was requested. Settled rows keep that payee. */
  ownerId: string;
  amountAuddMinor: bigint;
  payoutCurrency: PayoutCurrency;
  fiatAmountMinor: bigint;
  rate: string;
  quoteId: string;
  status: PayoutStatus;
  providerRef: string | null;
  createdAt: string;
  settledAt: string | null;
};

export type LedgerKind = "deposit" | "escrow_fund" | "escrow_release" | "escrow_refund" | "payout";

export type LedgerLine = {
  account: string;
  direction: "debit" | "credit";
  amountMinor: bigint;
  currency: typeof AUDD;
};

export type LedgerTransaction = {
  id: string;
  at: string;
  kind: LedgerKind;
  hireId: string | null;
  agentId: string | null;
  lines: LedgerLine[];
  memo: string;
  providerRef: string | null;
};

export type AuditEvent = {
  id: string;
  at: string;
  actorId: string;
  action: string;
  targetId: string;
  detail: string;
};

export type MonitorRule = "large_amount" | "velocity" | "amount_ceiling";

export type MonitorFlag = {
  id: string;
  at: string;
  rule: MonitorRule;
  severity: "soft" | "hard";
  subjectId: string;
  detail: string;
};

export type ChainTransfer = {
  id: string;
  kind: "deposit" | "transfer" | "payout";
  txHash: string;
  fromAddress: string;
  toAddress: string;
  amountMinor: bigint;
  idempotencyKey: string;
  at: string;
};

export type IdempotencyRecord = {
  key: string;
  hash: string;
  result: unknown;
};

export type PaymentsState = {
  agents: CompanyAgent[];
  ownership: OwnershipRecord[];
  compliance: OwnerCompliance[];
  escrows: Escrow[];
  approvals: Approval[];
  payouts: Payout[];
  ledger: LedgerTransaction[];
  audit: AuditEvent[];
  flags: MonitorFlag[];
  transfers: ChainTransfer[];
  idempotency: IdempotencyRecord[];
};

export function emptyPaymentsState(): PaymentsState {
  return {
    agents: [],
    ownership: [],
    compliance: [],
    escrows: [],
    approvals: [],
    payouts: [],
    ledger: [],
    audit: [],
    flags: [],
    transfers: [],
    idempotency: [],
  };
}
