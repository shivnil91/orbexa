import { createHash } from "node:crypto";
import { clone } from "./codec.ts";
import { PaymentsError } from "./errors.ts";
import {
  CUSTODY_ACCOUNT,
  PLATFORM_FEE_ACCOUNT,
  REVIEWER_PAYABLE_ACCOUNT,
  accountBalance,
  agentPayableAccount,
  assertBooks,
  escrowAccount,
  freezeTransaction,
  walletAccount,
} from "./ledger.ts";
import { MONITOR_RULES, assessFunding, hardFlag, toStoredFlag } from "./monitor.ts";
import type { SettlementProvider } from "./provider.ts";
import { SANDBOX_ESCROW_ADDRESS, SANDBOX_FAUCET, SANDBOX_OFFRAMP_ADDRESS, sandboxAddress } from "./sandbox.ts";
import { quoteAudd, type AuddQuote } from "./quote.ts";
import {
  AUDD,
  type Approval,
  type CompanyAgent,
  type Escrow,
  type LedgerLine,
  type LedgerTransaction,
  type OwnershipRecord,
  type PaymentsState,
  type Payout,
  type PayoutCurrency,
  type WalletPolicy,
} from "./types.ts";
import { PAYOUT_CURRENCIES } from "./types.ts";
import type { PaymentsStore } from "./store.ts";

const ACTIVE_ESCROW = new Set(["pending_approval", "funded", "disputed", "released"]);
const ID_PATTERN = /^[A-Za-z0-9:_-]{1,96}$/;
const KEY_PATTERN = /^[A-Za-z0-9:_.-]{1,200}$/;

export type PaymentsDeps = {
  provider: SettlementProvider;
  now: () => Date;
  id: () => string;
};

export type WalletView = {
  agent: CompanyAgent;
  balanceMinor: bigint;
  approvals: Approval[];
  ledger: LedgerTransaction[];
  flags: PaymentsState["flags"];
};

export type EarningsView = {
  ownerId: string;
  kycVerified: boolean;
  agents: { agentId: string; payableMinor: bigint }[];
  totalPayableMinor: bigint;
  payouts: Payout[];
};

function requestHash(payload: unknown): string {
  return createHash("sha256").update(stable(payload)).digest("hex");
}

function stable(value: unknown): string {
  if (typeof value === "bigint") {
    return `b:${value.toString()}`;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stable(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) => `${key}:${stable(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function assertId(value: string, label: string): void {
  if (!ID_PATTERN.test(value)) {
    throw new PaymentsError("amount", `${label} is invalid`);
  }
}

function assertKey(value: string): void {
  if (!KEY_PATTERN.test(value)) {
    throw new PaymentsError("idempotency", "idempotency key is invalid");
  }
}

function assertAmount(value: bigint): void {
  if (value <= 0n || value > 100_000_000_000_000n) {
    throw new PaymentsError("amount", "amount is out of range");
  }
}

function stamp(deps: PaymentsDeps): string {
  const now = deps.now();
  if (Number.isNaN(now.getTime())) {
    throw new PaymentsError("amount", "clock is invalid");
  }
  return now.toISOString();
}

function utcDay(iso: string): string {
  return iso.slice(0, 10);
}

function audit(state: PaymentsState, deps: PaymentsDeps, actorId: string, action: string, targetId: string, detail: string): void {
  const event = {
    id: deps.id(),
    at: stamp(deps),
    actorId,
    action,
    targetId,
    detail: detail.slice(0, 500),
  };
  Object.freeze(event);
  state.audit.push(event);
}

function currentOwner(state: PaymentsState, agentId: string): OwnershipRecord | undefined {
  const rows = state.ownership.filter((row) => row.agentId === agentId);
  return rows[rows.length - 1];
}

function latestEscrow(state: PaymentsState, hireId: string): Escrow | undefined {
  const rows = state.escrows.filter((row) => row.hireId === hireId);
  return rows[rows.length - 1];
}

function requireAgent(state: PaymentsState, agentId: string): CompanyAgent {
  const agent = state.agents.find((item) => item.id === agentId);
  if (!agent) {
    throw new PaymentsError("not_found", "company agent was not found");
  }
  return agent;
}

function spentToday(state: PaymentsState, agentId: string, day: string): bigint {
  let total = 0n;
  for (const txn of state.ledger) {
    if (txn.kind === "escrow_fund" && txn.agentId === agentId && utcDay(txn.at) === day) {
      const debit = txn.lines.find((line) => line.account === walletAccount(agentId) && line.direction === "debit");
      total += debit?.amountMinor ?? 0n;
    }
  }
  for (const approval of state.approvals) {
    if (approval.companyAgentId === agentId && approval.status === "pending" && utcDay(approval.requestedAt) === day) {
      total += approval.amountMinor;
    }
  }
  return total;
}

function fundingCount(state: PaymentsState, agentId: string, nowMs: number): number {
  let count = 0;
  for (const txn of state.ledger) {
    if (txn.kind === "escrow_fund" && txn.agentId === agentId && nowMs - Date.parse(txn.at) <= MONITOR_RULES.windowMs && nowMs >= Date.parse(txn.at)) {
      count += 1;
    }
  }
  for (const approval of state.approvals) {
    if (
      approval.companyAgentId === agentId
      && approval.status === "pending"
      && nowMs - Date.parse(approval.requestedAt) <= MONITOR_RULES.windowMs
      && nowMs >= Date.parse(approval.requestedAt)
    ) {
      count += 1;
    }
  }
  return count + 1;
}

function pushLines(lines: LedgerLine[], account: string, direction: LedgerLine["direction"], amountMinor: bigint): void {
  if (amountMinor > 0n) {
    lines.push({ account, direction, amountMinor, currency: AUDD });
  }
}

function post(
  state: PaymentsState,
  deps: PaymentsDeps,
  input: { kind: LedgerTransaction["kind"]; hireId: string | null; agentId: string | null; lines: LedgerLine[]; memo: string; providerRef: string | null },
): LedgerTransaction {
  const txn = freezeTransaction({
    id: deps.id(),
    at: stamp(deps),
    kind: input.kind,
    hireId: input.hireId,
    agentId: input.agentId,
    lines: input.lines,
    memo: input.memo,
    providerRef: input.providerRef,
  });
  state.ledger.push(txn);
  assertBooks(state.ledger);
  return txn;
}

function validatePolicy(policy: WalletPolicy): void {
  if (policy.perTransactionLimitMinor < 0n || policy.dailyLimitMinor < 0n || policy.approvalThresholdMinor < 0n) {
    throw new PaymentsError("policy", "limits must be zero or positive");
  }
  if (policy.perTransactionLimitMinor > policy.dailyLimitMinor) {
    throw new PaymentsError("policy", "per-transaction limit cannot exceed the daily limit");
  }
  if (!Array.isArray(policy.allowlist) || policy.allowlist.some((item) => !ID_PATTERN.test(item))) {
    throw new PaymentsError("policy", "allowlist entries are invalid");
  }
}

function enforceSpend(state: PaymentsState, agent: CompanyAgent, specialistAgentId: string, amountMinor: bigint, at: string): void {
  if (agent.policy.allowlist.length > 0 && !agent.policy.allowlist.includes(specialistAgentId)) {
    throw new PaymentsError("allowlist", "specialist agent is not on the allowlist");
  }
  if (amountMinor > agent.policy.perTransactionLimitMinor) {
    throw new PaymentsError("limit_per_tx", "amount exceeds the per-transaction limit");
  }
  if (spentToday(state, agent.id, utcDay(at)) + amountMinor > agent.policy.dailyLimitMinor) {
    throw new PaymentsError("limit_daily", "amount exceeds the daily limit");
  }
  if (accountBalance(state.ledger, walletAccount(agent.id)) < amountMinor) {
    throw new PaymentsError("insufficient_funds", "wallet balance is too low");
  }
}

export class PaymentsService {
  private readonly store: PaymentsStore;
  private readonly deps: PaymentsDeps;

  constructor(store: PaymentsStore, deps: PaymentsDeps) {
    this.store = store;
    this.deps = deps;
  }

  private async commit<T>(key: string, payload: unknown, work: (state: PaymentsState) => Promise<T> | T): Promise<T> {
    assertKey(key);
    return this.store.update(async (state) => {
      const hash = requestHash(payload);
      const prior = state.idempotency.find((row) => row.key === key);
      if (prior) {
        if (prior.hash !== hash) {
          throw new PaymentsError("idempotency", "idempotency key was reused with a different payload");
        }
        return prior.result as T;
      }
      const result = await work(state);
      assertBooks(state.ledger);
      state.idempotency.push({ key, hash, result: clone(result) });
      return result;
    });
  }

  async openCompanyAgent(input: {
    id: string;
    companyId: string;
    name: string;
    policy?: WalletPolicy;
    idempotencyKey: string;
  }): Promise<CompanyAgent> {
    assertId(input.id, "agent id");
    assertId(input.companyId, "company id");
    const name = input.name.trim();
    if (name.length < 1 || name.length > 80) {
      throw new PaymentsError("policy", "agent name is invalid");
    }
    const policy = input.policy ?? {
      perTransactionLimitMinor: 500_000n,
      dailyLimitMinor: 2_000_000n,
      approvalThresholdMinor: 100_000n,
      allowlist: [],
    };
    validatePolicy(policy);
    assertKey(input.idempotencyKey);
    return this.store.update((state) => {
      const existing = state.agents.find((agent) => agent.id === input.id);
      if (existing) {
        return existing;
      }
      const payload = { op: "open", id: input.id, companyId: input.companyId, name, policy };
      const hash = requestHash(payload);
      const prior = state.idempotency.find((row) => row.key === input.idempotencyKey);
      if (prior) {
        if (prior.hash !== hash) {
          throw new PaymentsError("idempotency", "idempotency key was reused with a different payload");
        }
        return prior.result as CompanyAgent;
      }
      const agent: CompanyAgent = {
        id: input.id,
        companyId: input.companyId,
        name,
        address: sandboxAddress(input.id),
        policy: {
          perTransactionLimitMinor: policy.perTransactionLimitMinor,
          dailyLimitMinor: policy.dailyLimitMinor,
          approvalThresholdMinor: policy.approvalThresholdMinor,
          allowlist: [...policy.allowlist],
        },
        createdAt: stamp(this.deps),
      };
      state.agents.push(agent);
      audit(state, this.deps, input.companyId, "wallet_open", agent.id, agent.address);
      assertBooks(state.ledger);
      state.idempotency.push({ key: input.idempotencyKey, hash, result: clone(agent) });
      return agent;
    });
  }

  async updatePolicy(input: { agentId: string; actorId: string; policy: WalletPolicy; idempotencyKey: string }): Promise<CompanyAgent> {
    assertId(input.actorId, "actor");
    validatePolicy(input.policy);
    return this.commit(input.idempotencyKey, { op: "policy", ...input }, (state) => {
      const agent = requireAgent(state, input.agentId);
      if (agent.companyId !== input.actorId) {
        throw new PaymentsError("forbidden", "only the company can change wallet limits");
      }
      agent.policy = {
        perTransactionLimitMinor: input.policy.perTransactionLimitMinor,
        dailyLimitMinor: input.policy.dailyLimitMinor,
        approvalThresholdMinor: input.policy.approvalThresholdMinor,
        allowlist: [...input.policy.allowlist],
      };
      audit(state, this.deps, input.actorId, "policy_update", agent.id, `threshold ${input.policy.approvalThresholdMinor.toString()}`);
      return agent;
    });
  }

  async deposit(input: { agentId: string; actorId: string; amountMinor: bigint; idempotencyKey: string }): Promise<{ balanceMinor: bigint; providerRef: string }> {
    assertAmount(input.amountMinor);
    assertId(input.actorId, "actor");
    return this.commit(input.idempotencyKey, { op: "deposit", agentId: input.agentId, amount: input.amountMinor }, async (state) => {
      const agent = requireAgent(state, input.agentId);
      if (agent.companyId !== input.actorId) {
        throw new PaymentsError("forbidden", "only the company can fund this wallet");
      }
      const transfer = await this.deps.provider.transferAudd({
        fromAddress: SANDBOX_FAUCET,
        toAddress: agent.address,
        amountMinor: input.amountMinor,
        idempotencyKey: input.idempotencyKey,
        memo: "sandbox faucet deposit",
      });
      state.transfers.push({
        id: this.deps.id(),
        kind: "deposit",
        txHash: transfer.txHash,
        fromAddress: transfer.fromAddress,
        toAddress: transfer.toAddress,
        amountMinor: transfer.amountMinor,
        idempotencyKey: transfer.idempotencyKey,
        at: stamp(this.deps),
      });
      const lines: LedgerLine[] = [];
      pushLines(lines, CUSTODY_ACCOUNT, "debit", input.amountMinor);
      pushLines(lines, walletAccount(agent.id), "credit", input.amountMinor);
      post(state, this.deps, {
        kind: "deposit",
        hireId: null,
        agentId: agent.id,
        lines,
        memo: "sandbox AUDD deposit",
        providerRef: transfer.txHash,
      });
      audit(state, this.deps, input.actorId, "deposit", agent.id, transfer.txHash);
      return { balanceMinor: accountBalance(state.ledger, walletAccount(agent.id)), providerRef: transfer.txHash };
    });
  }

  quote(input: { listingAmountMinor: bigint; listingCurrency: string; reviewFeeMinor: bigint; platformFeeBps: number }): AuddQuote {
    return quoteAudd(input);
  }

  async fundEscrow(input: {
    companyAgentId: string;
    actorId: string;
    hireId: string;
    specialistAgentId: string;
    specialistOwnerId: string;
    listingAmountMinor: bigint;
    listingCurrency: string;
    reviewFeeMinor: bigint;
    platformFeeBps: number;
    idempotencyKey: string;
  }): Promise<Escrow> {
    assertId(input.hireId, "hire id");
    assertId(input.specialistAgentId, "specialist");
    assertId(input.specialistOwnerId, "owner");
    assertId(input.actorId, "actor");
    const quote = quoteAudd({
      listingAmountMinor: input.listingAmountMinor,
      listingCurrency: input.listingCurrency,
      reviewFeeMinor: input.reviewFeeMinor,
      platformFeeBps: input.platformFeeBps,
    });
    assertAmount(quote.amountMinor);
    const result = await this.commit<Escrow | { blocked: true; detail: string }>(input.idempotencyKey, { op: "fund", ...input }, async (state) => {
      const agent = requireAgent(state, input.companyAgentId);
      if (agent.companyId !== input.actorId) {
        throw new PaymentsError("forbidden", "only the company can spend this wallet");
      }
      const active = state.escrows.find((row) => row.hireId === input.hireId && ACTIVE_ESCROW.has(row.status));
      if (active) {
        throw new PaymentsError("active_escrow", "this hire already has an escrow");
      }
      const at = stamp(this.deps);
      enforceSpend(state, agent, input.specialistAgentId, quote.amountMinor, at);
      const flags = assessFunding({
        amountMinor: quote.amountMinor,
        fundingCount: fundingCount(state, agent.id, this.deps.now().getTime()),
      });
      const blocked = hardFlag(flags);
      if (blocked) {
        const stored = toStoredFlag(blocked, this.deps.id(), at, agent.id);
        state.flags.push(stored);
        audit(state, this.deps, input.actorId, "monitor_block", input.hireId, blocked.detail);
        return { blocked: true as const, detail: blocked.detail };
      }
      this.ensureOwner(state, input.specialistAgentId, input.specialistOwnerId);
      const needsApproval = quote.amountMinor >= agent.policy.approvalThresholdMinor;
      const escrow = this.makeEscrow(state, input, quote, needsApproval ? "pending_approval" : "funded", at);
      for (const flag of flags) {
        const stored = toStoredFlag(flag, this.deps.id(), at, escrow.id);
        state.flags.push(stored);
        escrow.flagIds.push(stored.id);
      }
      if (needsApproval) {
        const approval: Approval = {
          id: this.deps.id(),
          escrowId: escrow.id,
          companyAgentId: agent.id,
          companyId: agent.companyId,
          amountMinor: quote.amountMinor,
          status: "pending",
          requestedAt: at,
          decidedAt: null,
          decidedBy: null,
        };
        escrow.approvalId = approval.id;
        state.approvals.push(approval);
        state.escrows.push(escrow);
        audit(state, this.deps, input.actorId, "escrow_approval_requested", escrow.id, quote.amountMinor.toString());
        return escrow;
      }
      await this.moveToEscrow(state, agent, escrow, input.idempotencyKey);
      state.escrows.push(escrow);
      audit(state, this.deps, input.actorId, "escrow_funded", escrow.id, quote.amountMinor.toString());
      return escrow;
    });
    if ("blocked" in result) {
      throw new PaymentsError("monitor", result.detail);
    }
    return result;
  }

  async decideApproval(input: { approvalId: string; actorId: string; decision: "approve" | "deny"; idempotencyKey: string }): Promise<Escrow> {
    assertId(input.actorId, "actor");
    return this.commit(input.idempotencyKey, { op: "decide", approvalId: input.approvalId, decision: input.decision }, async (state) => {
      const approval = state.approvals.find((row) => row.id === input.approvalId);
      if (!approval) {
        throw new PaymentsError("not_found", "approval was not found");
      }
      if (approval.companyId !== input.actorId) {
        throw new PaymentsError("forbidden", "only the company can decide this approval");
      }
      const escrow = state.escrows.find((row) => row.id === approval.escrowId);
      if (!escrow || escrow.status !== "pending_approval" || approval.status !== "pending") {
        throw new PaymentsError("invalid_transition", "approval is not pending");
      }
      const at = stamp(this.deps);
      if (input.decision === "deny") {
        approval.status = "denied";
        approval.decidedAt = at;
        approval.decidedBy = input.actorId;
        escrow.status = "cancelled";
        escrow.updatedAt = at;
        audit(state, this.deps, input.actorId, "escrow_denied", escrow.id, "denied");
        return escrow;
      }
      const agent = requireAgent(state, escrow.companyAgentId);
      if (escrow.amountMinor > agent.policy.perTransactionLimitMinor) {
        throw new PaymentsError("limit_per_tx", "amount exceeds the per-transaction limit");
      }
      if (agent.policy.allowlist.length > 0 && !agent.policy.allowlist.includes(escrow.specialistAgentId)) {
        throw new PaymentsError("allowlist", "specialist agent is not on the allowlist");
      }
      if (accountBalance(state.ledger, walletAccount(agent.id)) < escrow.amountMinor) {
        throw new PaymentsError("insufficient_funds", "wallet balance is too low");
      }
      const reservedToday = utcDay(approval.requestedAt) === utcDay(at);
      const projected = spentToday(state, agent.id, utcDay(at)) + (reservedToday ? 0n : escrow.amountMinor);
      if (projected > agent.policy.dailyLimitMinor) {
        throw new PaymentsError("limit_daily", "amount exceeds the daily limit");
      }
      approval.status = "approved";
      approval.decidedAt = at;
      approval.decidedBy = input.actorId;
      escrow.status = "funded";
      escrow.updatedAt = at;
      await this.moveToEscrow(state, agent, escrow, input.idempotencyKey);
      audit(state, this.deps, input.actorId, "escrow_approved", escrow.id, escrow.amountMinor.toString());
      return escrow;
    });
  }

  async dispute(input: { hireId: string; actorId: string; idempotencyKey: string }): Promise<Escrow> {
    return this.commit(input.idempotencyKey, { op: "dispute", hireId: input.hireId }, (state) => {
      const escrow = this.controlledEscrow(state, input.hireId, input.actorId);
      if (escrow.status !== "funded") {
        throw new PaymentsError("invalid_transition", `cannot dispute a ${escrow.status} escrow`);
      }
      escrow.status = "disputed";
      escrow.updatedAt = stamp(this.deps);
      audit(state, this.deps, input.actorId, "escrow_disputed", escrow.id, input.hireId);
      return escrow;
    });
  }

  async release(input: { hireId: string; actorId: string; idempotencyKey: string }): Promise<Escrow> {
    return this.commit(input.idempotencyKey, { op: "release", hireId: input.hireId }, (state) => {
      const escrow = this.controlledEscrow(state, input.hireId, input.actorId);
      if (escrow.status !== "funded" && escrow.status !== "disputed") {
        throw new PaymentsError("invalid_transition", `cannot release a ${escrow.status} escrow`);
      }
      const owner = currentOwner(state, escrow.specialistAgentId);
      if (!owner) {
        throw new PaymentsError("not_found", "specialist agent has no owner");
      }
      const lines: LedgerLine[] = [];
      pushLines(lines, escrowAccount(escrow.id), "debit", escrow.amountMinor);
      pushLines(lines, PLATFORM_FEE_ACCOUNT, "credit", escrow.platformFeeMinor);
      pushLines(lines, agentPayableAccount(escrow.specialistAgentId), "credit", escrow.specialistMinor);
      pushLines(lines, REVIEWER_PAYABLE_ACCOUNT, "credit", escrow.reviewFeeMinor);
      post(state, this.deps, {
        kind: "escrow_release",
        hireId: escrow.hireId,
        agentId: escrow.companyAgentId,
        lines,
        memo: `release to ${owner.ownerId}`,
        providerRef: null,
      });
      escrow.status = "released";
      escrow.updatedAt = stamp(this.deps);
      audit(state, this.deps, input.actorId, "escrow_released", escrow.id, owner.ownerId);
      return escrow;
    });
  }

  async refund(input: { hireId: string; actorId: string; idempotencyKey: string }): Promise<Escrow> {
    return this.commit(input.idempotencyKey, { op: "refund", hireId: input.hireId }, (state) => {
      const escrow = this.controlledEscrow(state, input.hireId, input.actorId);
      if (escrow.status !== "funded" && escrow.status !== "disputed") {
        throw new PaymentsError("invalid_transition", `cannot refund a ${escrow.status} escrow`);
      }
      const lines: LedgerLine[] = [];
      pushLines(lines, escrowAccount(escrow.id), "debit", escrow.amountMinor);
      pushLines(lines, walletAccount(escrow.companyAgentId), "credit", escrow.amountMinor);
      post(state, this.deps, {
        kind: "escrow_refund",
        hireId: escrow.hireId,
        agentId: escrow.companyAgentId,
        lines,
        memo: "escrow refund",
        providerRef: null,
      });
      escrow.status = "refunded";
      escrow.updatedAt = stamp(this.deps);
      audit(state, this.deps, input.actorId, "escrow_refunded", escrow.id, escrow.amountMinor.toString());
      return escrow;
    });
  }

  async requestPayout(input: {
    agentId: string;
    actorId: string;
    amountMinor: bigint;
    payoutCurrency: PayoutCurrency;
    idempotencyKey: string;
  }): Promise<Payout> {
    assertId(input.agentId, "specialist");
    assertId(input.actorId, "actor");
    assertAmount(input.amountMinor);
    if (!PAYOUT_CURRENCIES.includes(input.payoutCurrency)) {
      throw new PaymentsError("unsupported_currency", "payout currency is not supported");
    }
    return this.commit(
      input.idempotencyKey,
      { op: "payout", agentId: input.agentId, actorId: input.actorId, amount: input.amountMinor, payoutCurrency: input.payoutCurrency },
      async (state) => {
        const owner = currentOwner(state, input.agentId);
        if (!owner || owner.ownerId !== input.actorId) {
          throw new PaymentsError("forbidden", "payouts go to the current owner");
        }
        const held = state.payouts
          .filter((row) => row.agentId === input.agentId && row.status === "held_kyc")
          .reduce((total, row) => total + row.amountAuddMinor, 0n);
        if (accountBalance(state.ledger, agentPayableAccount(input.agentId)) < held + input.amountMinor) {
          throw new PaymentsError("insufficient_funds", "earnings balance is too low");
        }
        const quote = await this.deps.provider.quoteOfframp({
          amountAuddMinor: input.amountMinor,
          payoutCurrency: input.payoutCurrency,
        });
        const payout: Payout = {
          id: this.deps.id(),
          agentId: input.agentId,
          ownerId: owner.ownerId,
          amountAuddMinor: input.amountMinor,
          payoutCurrency: input.payoutCurrency,
          fiatAmountMinor: quote.fiatAmountMinor,
          rate: quote.rate,
          quoteId: quote.id,
          status: "held_kyc",
          providerRef: null,
          createdAt: stamp(this.deps),
          settledAt: null,
        };
        state.payouts.push(payout);
        const compliance = state.compliance.find((row) => row.ownerId === owner.ownerId);
        if (compliance?.kycVerified) {
          await this.settlePayout(state, payout, input.idempotencyKey);
        }
        audit(state, this.deps, input.actorId, "payout_requested", payout.id, `${payout.status} ${payout.ownerId}`);
        return payout;
      },
    );
  }

  async setKyc(input: { ownerId: string; actorId: string; verified: boolean; idempotencyKey: string }): Promise<{ verified: boolean; settled: Payout[] }> {
    assertId(input.ownerId, "owner");
    assertId(input.actorId, "actor");
    if (input.actorId !== input.ownerId) {
      throw new PaymentsError("forbidden", "sandbox KYC is recorded by the owner");
    }
    return this.commit(input.idempotencyKey, { op: "kyc", ownerId: input.ownerId, verified: input.verified }, async (state) => {
      let row = state.compliance.find((item) => item.ownerId === input.ownerId);
      if (!row) {
        row = { ownerId: input.ownerId, kycVerified: false, verifiedAt: null };
        state.compliance.push(row);
      }
      row.kycVerified = input.verified;
      row.verifiedAt = input.verified ? stamp(this.deps) : null;
      const settled: Payout[] = [];
      if (input.verified) {
        for (const payout of state.payouts) {
          if (payout.status !== "held_kyc" || payout.ownerId !== input.ownerId) {
            continue;
          }
          const owner = currentOwner(state, payout.agentId);
          if (!owner || owner.ownerId !== payout.ownerId) {
            payout.status = "cancelled";
            audit(state, this.deps, input.actorId, "payout_cancelled", payout.id, "owner changed before KYC");
            continue;
          }
          await this.settlePayout(state, payout, `${input.idempotencyKey}:${payout.id}`);
          settled.push(payout);
        }
      }
      audit(state, this.deps, input.actorId, "kyc_set", input.ownerId, input.verified ? "verified" : "unverified");
      return { verified: input.verified, settled };
    });
  }

  async transferOwnership(input: { agentId: string; newOwnerId: string; actorId: string; idempotencyKey: string }): Promise<OwnershipRecord> {
    assertId(input.agentId, "specialist");
    assertId(input.newOwnerId, "owner");
    assertId(input.actorId, "actor");
    return this.commit(input.idempotencyKey, { op: "transfer", ...input }, (state) => {
      const current = currentOwner(state, input.agentId);
      if (!current) {
        throw new PaymentsError("not_found", "specialist agent has no owner");
      }
      if (current.ownerId !== input.actorId) {
        throw new PaymentsError("forbidden", "only the current owner can transfer the agent");
      }
      if (current.ownerId === input.newOwnerId) {
        return current;
      }
      const record: OwnershipRecord = {
        id: this.deps.id(),
        agentId: input.agentId,
        ownerId: input.newOwnerId,
        at: stamp(this.deps),
        reason: "transfer",
      };
      state.ownership.push(record);
      for (const payout of state.payouts) {
        if (payout.agentId === input.agentId && payout.status === "held_kyc") {
          payout.status = "cancelled";
          audit(state, this.deps, input.actorId, "payout_cancelled", payout.id, "ownership transferred");
        }
      }
      audit(state, this.deps, input.actorId, "ownership_transfer", input.agentId, input.newOwnerId);
      return record;
    });
  }

  async walletView(agentId: string): Promise<WalletView | null> {
    const state = await this.store.read();
    const agent = state.agents.find((item) => item.id === agentId);
    if (!agent) {
      return null;
    }
    return {
      agent,
      balanceMinor: accountBalance(state.ledger, walletAccount(agent.id)),
      approvals: state.approvals.filter((row) => row.companyAgentId === agent.id && row.status === "pending"),
      ledger: state.ledger.filter((txn) => txn.agentId === agent.id),
      flags: state.flags.filter((flag) => flag.subjectId === agent.id || state.escrows.some((escrow) => escrow.companyAgentId === agent.id && escrow.flagIds.includes(flag.id))),
    };
  }

  async earningsView(ownerId: string): Promise<EarningsView> {
    const state = await this.store.read();
    const agentIds = new Set<string>();
    for (const record of state.ownership) {
      if (currentOwner(state, record.agentId)?.ownerId === ownerId) {
        agentIds.add(record.agentId);
      }
    }
    const agents = [...agentIds].map((agentId) => ({
      agentId,
      payableMinor: accountBalance(state.ledger, agentPayableAccount(agentId)),
    }));
    const compliance = state.compliance.find((row) => row.ownerId === ownerId);
    return {
      ownerId,
      kycVerified: compliance?.kycVerified === true,
      agents,
      totalPayableMinor: agents.reduce((total, agent) => total + agent.payableMinor, 0n),
      payouts: state.payouts.filter((payout) => payout.ownerId === ownerId || agentIds.has(payout.agentId)),
    };
  }

  async escrowForHire(hireId: string): Promise<Escrow | null> {
    const state = await this.store.read();
    return latestEscrow(state, hireId) ?? null;
  }

  async booksBalanced(): Promise<boolean> {
    const state = await this.store.read();
    assertBooks(state.ledger);
    return true;
  }

  private ensureOwner(state: PaymentsState, agentId: string, ownerId: string): void {
    if (currentOwner(state, agentId)) {
      return;
    }
    const record: OwnershipRecord = {
      id: this.deps.id(),
      agentId,
      ownerId,
      at: stamp(this.deps),
      reason: "registered",
    };
    state.ownership.push(record);
    audit(state, this.deps, ownerId, "ownership_registered", agentId, ownerId);
  }

  private makeEscrow(
    state: PaymentsState,
    input: { hireId: string; companyAgentId: string; specialistAgentId: string },
    quote: AuddQuote,
    status: Escrow["status"],
    at: string,
  ): Escrow {
    return {
      id: this.deps.id(),
      hireId: input.hireId,
      companyAgentId: input.companyAgentId,
      specialistAgentId: input.specialistAgentId,
      amountMinor: quote.amountMinor,
      currency: AUDD,
      platformFeeBps: quote.platformFeeBps,
      reviewFeeMinor: quote.reviewFeeMinor,
      platformFeeMinor: quote.platformFeeMinor,
      specialistMinor: quote.specialistMinor,
      status,
      approvalId: null,
      flagIds: [],
      quoteRate: quote.rate,
      createdAt: at,
      updatedAt: at,
    };
  }

  private async moveToEscrow(state: PaymentsState, agent: CompanyAgent, escrow: Escrow, idempotencyKey: string): Promise<void> {
    const transfer = await this.deps.provider.transferAudd({
      fromAddress: agent.address,
      toAddress: SANDBOX_ESCROW_ADDRESS,
      amountMinor: escrow.amountMinor,
      idempotencyKey: `transfer:${idempotencyKey}`,
      memo: `escrow ${escrow.hireId}`,
    });
    state.transfers.push({
      id: this.deps.id(),
      kind: "transfer",
      txHash: transfer.txHash,
      fromAddress: transfer.fromAddress,
      toAddress: transfer.toAddress,
      amountMinor: transfer.amountMinor,
      idempotencyKey: transfer.idempotencyKey,
      at: stamp(this.deps),
    });
    const lines: LedgerLine[] = [];
    pushLines(lines, walletAccount(agent.id), "debit", escrow.amountMinor);
    pushLines(lines, escrowAccount(escrow.id), "credit", escrow.amountMinor);
    post(state, this.deps, {
      kind: "escrow_fund",
      hireId: escrow.hireId,
      agentId: agent.id,
      lines,
      memo: "fund escrow",
      providerRef: transfer.txHash,
    });
  }

  private controlledEscrow(state: PaymentsState, hireId: string, actorId: string): Escrow {
    assertId(hireId, "hire id");
    assertId(actorId, "actor");
    const escrow = latestEscrow(state, hireId);
    if (!escrow) {
      throw new PaymentsError("not_found", "escrow was not found");
    }
    const agent = requireAgent(state, escrow.companyAgentId);
    if (agent.companyId !== actorId) {
      throw new PaymentsError("forbidden", "only the hiring company can move this escrow");
    }
    return escrow;
  }

  private async settlePayout(state: PaymentsState, payout: Payout, idempotencyKey: string): Promise<void> {
    if (accountBalance(state.ledger, agentPayableAccount(payout.agentId)) < payout.amountAuddMinor) {
      throw new PaymentsError("insufficient_funds", "earnings balance is too low");
    }
    const receipt = await this.deps.provider.payoutFiat({
      quoteId: payout.quoteId,
      beneficiaryRef: payout.ownerId,
      idempotencyKey,
      amountAuddMinor: payout.amountAuddMinor,
      payoutCurrency: payout.payoutCurrency,
    });
    state.transfers.push({
      id: this.deps.id(),
      kind: "payout",
      txHash: receipt.providerRef,
      fromAddress: SANDBOX_ESCROW_ADDRESS,
      toAddress: SANDBOX_OFFRAMP_ADDRESS,
      amountMinor: payout.amountAuddMinor,
      idempotencyKey,
      at: stamp(this.deps),
    });
    const lines: LedgerLine[] = [];
    pushLines(lines, agentPayableAccount(payout.agentId), "debit", payout.amountAuddMinor);
    pushLines(lines, CUSTODY_ACCOUNT, "credit", payout.amountAuddMinor);
    post(state, this.deps, {
      kind: "payout",
      hireId: null,
      agentId: null,
      lines,
      memo: `fiat ${payout.payoutCurrency} to ${payout.ownerId}`,
      providerRef: receipt.providerRef,
    });
    payout.status = "settled";
    payout.providerRef = receipt.providerRef;
    payout.settledAt = stamp(this.deps);
    payout.fiatAmountMinor = receipt.fiatAmountMinor;
  }
}
