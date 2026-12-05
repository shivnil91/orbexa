import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PaymentsError } from "./errors.ts";
import { accountBalance, PLATFORM_FEE_ACCOUNT, agentPayableAccount, walletAccount } from "./ledger.ts";
import { quoteAudd } from "./quote.ts";
import {
  SandboxSettlementProvider,
  assertNoCustodySecret,
  createSettlementProvider,
} from "./sandbox.ts";
import { PaymentsService } from "./service.ts";
import { FilePaymentsStore, MemoryPaymentsStore } from "./store.ts";
import { AUDD_TOOL_CATALOG, callAuddTool } from "./tools.ts";
import type { WalletPolicy } from "./types.ts";

const OPEN: WalletPolicy = {
  perTransactionLimitMinor: 5_000_000n,
  dailyLimitMinor: 5_000_000n,
  approvalThresholdMinor: 9_000_000n,
  allowlist: [],
};

function harness(policy: WalletPolicy = OPEN) {
  let now = Date.parse("2026-12-05T00:00:00.000Z");
  let n = 0;
  const store = new MemoryPaymentsStore();
  const service = new PaymentsService(store, {
    provider: new SandboxSettlementProvider(),
    now: () => new Date(now),
    id: () => `id-${++n}`,
  });
  return {
    service,
    store,
    policy,
    at(iso: string) {
      now = Date.parse(iso);
    },
  };
}

async function openAndFund(service: PaymentsService, policy: WalletPolicy, deposit: bigint) {
  const agent = await service.openCompanyAgent({
    id: "company-agent:co",
    companyId: "company-1",
    name: "Harbour hiring agent",
    policy,
    idempotencyKey: "open-co",
  });
  await service.deposit({
    agentId: agent.id,
    actorId: "company-1",
    amountMinor: deposit,
    idempotencyKey: "deposit-co",
  });
  return agent;
}

async function fund(service: PaymentsService, input: {
  hireId: string;
  amount?: bigint;
  currency?: string;
  review?: bigint;
  bps?: number;
  specialist?: string;
  owner?: string;
  key?: string;
}) {
  return service.fundEscrow({
    companyAgentId: "company-agent:co",
    actorId: "company-1",
    hireId: input.hireId,
    specialistAgentId: input.specialist ?? "specialist:ada",
    specialistOwnerId: input.owner ?? "owner-ada",
    listingAmountMinor: input.amount ?? 10_000n,
    listingCurrency: input.currency ?? "AUD",
    reviewFeeMinor: input.review ?? 0n,
    platformFeeBps: input.bps ?? 2000,
    idempotencyKey: input.key ?? `fund-${input.hireId}`,
  });
}

test("fee math takes the review fee first and leaves the truncated remainder with the specialist", () => {
  const aud = quoteAudd({ listingAmountMinor: 10_000n, listingCurrency: "AUD", reviewFeeMinor: 1_500n, platformFeeBps: 1500 });
  assert.equal(aud.reviewFeeMinor, 1_500n);
  assert.equal(aud.platformFeeMinor, 1_275n);
  assert.equal(aud.specialistMinor, 7_225n);
  assert.equal(aud.platformFeeMinor + aud.specialistMinor + aud.reviewFeeMinor, aud.amountMinor);

  const usd = quoteAudd({ listingAmountMinor: 10_000n, listingCurrency: "usd", reviewFeeMinor: 0n, platformFeeBps: 2000 });
  assert.equal(usd.amountMinor, 15_000n);
  assert.equal(usd.platformFeeMinor, 3_000n);
  assert.equal(usd.specialistMinor, 12_000n);
  assert.equal(usd.rate, "1 USD = 1.50 AUDD (sandbox)");
});

test("per-transaction and daily limits reject a spend and leave the ledger unchanged", async () => {
  const { service } = harness({ ...OPEN, perTransactionLimitMinor: 500n, dailyLimitMinor: 800n });
  await openAndFund(service, { ...OPEN, perTransactionLimitMinor: 500n, dailyLimitMinor: 800n }, 2_000n);
  await assert.rejects(fund(service, { hireId: "hire-over", amount: 501n, bps: 0 }), /per-transaction/);
  const first = await fund(service, { hireId: "hire-a", amount: 500n, bps: 0 });
  assert.equal(first.status, "funded");
  await assert.rejects(fund(service, { hireId: "hire-b", amount: 400n, bps: 0 }), /daily limit/);
  const view = await service.walletView("company-agent:co");
  assert.equal(view?.balanceMinor, 1_500n);
  assert.equal(await service.booksBalanced(), true);
});

test("an allowlist blocks specialists that are not listed", async () => {
  const policy: WalletPolicy = { ...OPEN, allowlist: ["specialist:ok"] };
  const { service } = harness(policy);
  await openAndFund(service, policy, 5_000n);
  await assert.rejects(fund(service, { hireId: "hire-no", specialist: "specialist:no" }), /allowlist/);
  const allowed = await fund(service, { hireId: "hire-yes", specialist: "specialist:ok", amount: 1_000n, bps: 0 });
  assert.equal(allowed.status, "funded");
});

test("amounts at the approval threshold wait for a person and do not move funds until approved", async () => {
  const policy: WalletPolicy = { ...OPEN, approvalThresholdMinor: 1_000n };
  const { service } = harness(policy);
  await openAndFund(service, policy, 5_000n);
  const pending = await fund(service, { hireId: "hire-hold", amount: 1_000n, bps: 0 });
  assert.equal(pending.status, "pending_approval");
  const before = await service.walletView("company-agent:co");
  assert.equal(before?.balanceMinor, 5_000n);
  assert.equal(before?.approvals.length, 1);
  assert.equal(before?.ledger.length, 1);

  const denied = await fund(service, { hireId: "hire-deny", amount: 1_000n, bps: 0, key: "fund-deny" });
  const cancelled = await service.decideApproval({
    approvalId: denied.approvalId ?? "",
    actorId: "company-1",
    decision: "deny",
    idempotencyKey: "deny-1",
  });
  assert.equal(cancelled.status, "cancelled");

  const funded = await service.decideApproval({
    approvalId: pending.approvalId ?? "",
    actorId: "company-1",
    decision: "approve",
    idempotencyKey: "approve-1",
  });
  assert.equal(funded.status, "funded");
  const after = await service.walletView("company-agent:co");
  assert.equal(after?.balanceMinor, 4_000n);
  assert.equal(after?.approvals.length, 0);
  await assert.rejects(
    service.decideApproval({ approvalId: pending.approvalId ?? "", actorId: "stranger", decision: "approve", idempotencyKey: "approve-x" }),
    (error: unknown) => error instanceof PaymentsError && error.code === "forbidden",
  );
});

test("escrow moves from funded to disputed, refunded, or released, and rejects the other jumps", async () => {
  const { service, store } = harness();
  await openAndFund(service, OPEN, 50_000n);
  const held = await fund(service, { hireId: "hire-dispute", amount: 4_000n, bps: 0 });
  assert.equal(held.status, "funded");
  const disputed = await service.dispute({ hireId: "hire-dispute", actorId: "company-1", idempotencyKey: "dispute-1" });
  assert.equal(disputed.status, "disputed");
  const refunded = await service.refund({ hireId: "hire-dispute", actorId: "company-1", idempotencyKey: "refund-1" });
  assert.equal(refunded.status, "refunded");
  await assert.rejects(service.release({ hireId: "hire-dispute", actorId: "company-1", idempotencyKey: "release-no" }), /cannot release/);
  const view = await service.walletView("company-agent:co");
  assert.equal(view?.balanceMinor, 50_000n);

  const paid = await fund(service, { hireId: "hire-pay", amount: 10_000n, review: 1_500n, bps: 1500 });
  assert.equal(paid.platformFeeMinor + paid.specialistMinor + paid.reviewFeeMinor, paid.amountMinor);
  const released = await service.release({ hireId: "hire-pay", actorId: "company-1", idempotencyKey: "release-1" });
  assert.equal(released.status, "released");
  await assert.rejects(service.refund({ hireId: "hire-pay", actorId: "company-1", idempotencyKey: "refund-no" }), /cannot refund/);
  await assert.rejects(service.dispute({ hireId: "hire-pay", actorId: "company-1", idempotencyKey: "dispute-no" }), /cannot dispute/);

  const state = await store.read();
  assert.equal(accountBalance(state.ledger, PLATFORM_FEE_ACCOUNT), paid.platformFeeMinor);
  assert.equal(accountBalance(state.ledger, agentPayableAccount("specialist:ada")), paid.specialistMinor);
  assert.equal(accountBalance(state.ledger, "reviewer_payable"), paid.reviewFeeMinor);
  assert.equal(accountBalance(state.ledger, "audd_custody"), 50_000n);
  assert.equal(await service.booksBalanced(), true);
});

test("payouts settle to the current owner in fiat after sandbox KYC, and a transfer moves unclaimed earnings", async () => {
  const { service } = harness();
  await openAndFund(service, OPEN, 20_000n);
  await fund(service, { hireId: "hire-royalty", amount: 10_000n, bps: 2000, owner: "owner-ada" });
  await service.release({ hireId: "hire-royalty", actorId: "company-1", idempotencyKey: "release-royalty" });

  const held = await service.requestPayout({
    agentId: "specialist:ada",
    actorId: "owner-ada",
    amountMinor: 8_000n,
    payoutCurrency: "FJD",
    idempotencyKey: "payout-hold",
  });
  assert.equal(held.status, "held_kyc");
  assert.equal(held.ownerId, "owner-ada");
  assert.equal(held.fiatAmountMinor, 12_000n);

  await service.transferOwnership({
    agentId: "specialist:ada",
    newOwnerId: "owner-bea",
    actorId: "owner-ada",
    idempotencyKey: "transfer-1",
  });
  await assert.rejects(
    service.requestPayout({
      agentId: "specialist:ada",
      actorId: "owner-ada",
      amountMinor: 1_000n,
      payoutCurrency: "AUD",
      idempotencyKey: "payout-old",
    }),
    /current owner/,
  );

  const earnings = await service.earningsView("owner-bea");
  assert.equal(earnings.totalPayableMinor, 8_000n);
  assert.equal(earnings.kycVerified, false);
  const waiting = await service.requestPayout({
    agentId: "specialist:ada",
    actorId: "owner-bea",
    amountMinor: 8_000n,
    payoutCurrency: "USD",
    idempotencyKey: "payout-bea",
  });
  assert.equal(waiting.status, "held_kyc");
  assert.equal(waiting.ownerId, "owner-bea");

  const verified = await service.setKyc({
    ownerId: "owner-bea",
    actorId: "owner-bea",
    verified: true,
    idempotencyKey: "kyc-bea",
  });
  assert.equal(verified.settled.length, 1);
  assert.equal(verified.settled[0]?.status, "settled");
  assert.equal(verified.settled[0]?.payoutCurrency, "USD");
  assert.equal(verified.settled[0]?.fiatAmountMinor, 5_333n);
  assert.match(verified.settled[0]?.providerRef ?? "", /^sandbox_payout_/);
  const after = await service.earningsView("owner-bea");
  assert.equal(after.totalPayableMinor, 0n);
  assert.equal(await service.booksBalanced(), true);
});

test("a repeated idempotency key posts once, and a different payload is refused", async () => {
  const { service, store } = harness();
  await openAndFund(service, OPEN, 1_000n);
  const again = await service.deposit({
    agentId: "company-agent:co",
    actorId: "company-1",
    amountMinor: 1_000n,
    idempotencyKey: "deposit-co",
  });
  assert.equal(again.balanceMinor, 1_000n);
  await assert.rejects(
    service.deposit({ agentId: "company-agent:co", actorId: "company-1", amountMinor: 2_000n, idempotencyKey: "deposit-co" }),
    /different payload/,
  );
  const state = await store.read();
  assert.equal(state.ledger.length, 1);
  assert.equal(state.ledger[0]?.lines[0]?.amountMinor, 1_000n);
});

test("hard monitoring rules block the funding and keep a flag", async () => {
  const { service } = harness();
  await openAndFund(service, OPEN, 3_000_000n);
  await assert.rejects(fund(service, { hireId: "hire-ceiling", amount: 2_000_000n, bps: 0 }), /ceiling/);
  const view = await service.walletView("company-agent:co");
  assert.equal(view?.balanceMinor, 3_000_000n);
  assert.equal(view?.flags.some((flag) => flag.rule === "amount_ceiling" && flag.severity === "hard"), true);
  assert.equal(await service.escrowForHire("hire-ceiling"), null);

  const large = await fund(service, { hireId: "hire-large", amount: 500_000n, bps: 0, key: "fund-large" });
  assert.equal(large.status, "funded");
  assert.equal(large.flagIds.length > 0, true);
  const largeView = await service.walletView("company-agent:co");
  assert.equal(largeView?.flags.some((flag) => flag.rule === "large_amount" && flag.severity === "soft"), true);

  for (let index = 1; index <= 18; index += 1) {
    await fund(service, { hireId: `hire-v-${index}`, amount: 100n, bps: 0, key: `vel-${index}` });
  }
  const flagged = await service.walletView("company-agent:co");
  assert.equal(flagged?.flags.some((flag) => flag.rule === "velocity" && flag.severity === "soft"), true);
  await assert.rejects(fund(service, { hireId: "hire-v-20", amount: 100n, bps: 0, key: "vel-20" }), /too many escrow/);
});

test("sandbox receipts are deterministic and the process refuses key material", async () => {
  const provider = new SandboxSettlementProvider();
  const first = await provider.transferAudd({
    fromAddress: "audd_sandbox_faucet",
    toAddress: "audd_sandbox_escrow",
    amountMinor: 100n,
    idempotencyKey: "same",
    memo: "demo",
  });
  const second = await provider.transferAudd({
    fromAddress: "audd_sandbox_faucet",
    toAddress: "audd_sandbox_escrow",
    amountMinor: 100n,
    idempotencyKey: "same",
    memo: "demo",
  });
  assert.equal(first.txHash, second.txHash);
  assert.match(first.txHash, /^sandbox_tx_/);
  assert.equal(/private key/i.test(first.txHash + first.fromAddress + first.toAddress), false);
  const quote = await provider.quoteOfframp({ amountAuddMinor: 100n, payoutCurrency: "AUD" });
  assert.equal(quote.fiatAmountMinor, 100n);
  assert.throws(() => assertNoCustodySecret({ AUDD_PRIVATE_KEY: "secret" }), /does not custody keys/);
  assert.throws(() => createSettlementProvider({ AUDD_PROVIDER: "live" }), /not configured/);
  assert.equal(AUDD_TOOL_CATALOG.find((tool) => tool.name === "audd_fund_escrow")?.sideEffect, true);
  assert.equal(AUDD_TOOL_CATALOG.find((tool) => tool.name === "audd_quote")?.sideEffect, false);
});

test("agent tools quote, fund, and read status without bypassing limits", async () => {
  const { service } = harness({ ...OPEN, perTransactionLimitMinor: 2_000n, dailyLimitMinor: 2_000n });
  await openAndFund(service, { ...OPEN, perTransactionLimitMinor: 2_000n, dailyLimitMinor: 2_000n }, 5_000n);
  const actor = { companyAgentId: "company-agent:co", companyId: "company-1" };
  const quote = await callAuddTool(service, {
    name: "audd_quote",
    actor,
    arguments: { listingAmountMinor: "1000", listingCurrency: "AUD", reviewFeeMinor: "0", platformFeeBps: 2000 },
  });
  assert.equal(quote.amountAuddMinor, "1000");
  assert.equal(quote.platformFeeMinor, "200");
  assert.equal(quote.specialistMinor, "800");
  await assert.rejects(
    callAuddTool(service, {
      name: "audd_fund_escrow",
      actor,
      arguments: {
        companyAgentId: "company-agent:co",
        hireId: "hire-tool-big",
        specialistAgentId: "specialist:ada",
        specialistOwnerId: "owner-ada",
        listingAmountMinor: "2500",
        listingCurrency: "AUD",
        reviewFeeMinor: "0",
        platformFeeBps: 0,
        idempotencyKey: "tool-big",
      },
    }),
    /per-transaction/,
  );
  const funded = await callAuddTool(service, {
    name: "audd_fund_escrow",
    actor,
    arguments: {
      companyAgentId: "company-agent:co",
      hireId: "hire-tool",
      specialistAgentId: "specialist:ada",
      specialistOwnerId: "owner-ada",
      listingAmountMinor: "1000",
      listingCurrency: "AUD",
      reviewFeeMinor: "0",
      platformFeeBps: 2000,
      idempotencyKey: "tool-fund",
    },
  });
  assert.equal(funded.status, "funded");
  const status = await callAuddTool(service, { name: "audd_escrow_status", actor, arguments: { hireId: "hire-tool" } });
  assert.equal(status.status, "funded");
  assert.equal(status.amountAuddMinor, "1000");
});

test("a tool cannot spend another wallet, and an unknown tool is rejected", async () => {
  const { service } = harness();
  await openAndFund(service, OPEN, 5_000n);
  const actor = { companyAgentId: "company-agent:co", companyId: "company-1" };
  await assert.rejects(
    callAuddTool(service, {
      name: "audd_fund_escrow",
      actor,
      arguments: {
        companyAgentId: "company-agent:other",
        hireId: "hire-tool",
        specialistAgentId: "specialist:ada",
        specialistOwnerId: "owner-ada",
        listingAmountMinor: "1000",
        listingCurrency: "AUD",
        reviewFeeMinor: "0",
        platformFeeBps: 0,
        idempotencyKey: "tool-other",
      },
    }),
    /does not belong/,
  );
  await assert.rejects(callAuddTool(service, { name: "shell", actor, arguments: {} }), /not in the payments catalog/);
  const status = await callAuddTool(service, { name: "audd_escrow_status", actor, arguments: { hireId: "missing-hire" } });
  assert.deepEqual(status, { status: "none", hireId: "missing-hire" });
});

test("the file store reloads balances and ledger lines after a new process", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "orbexa-audd-"));
  const file = path.join(dir, "audd-payments.json");
  try {
    let n = 0;
    const deps = {
      provider: new SandboxSettlementProvider(),
      now: () => new Date("2026-12-05T00:00:00.000Z"),
      id: () => `file-${++n}`,
    };
    const first = new PaymentsService(new FilePaymentsStore(() => file), deps);
    await first.openCompanyAgent({
      id: "company-agent:co",
      companyId: "company-1",
      name: "Harbour hiring agent",
      policy: OPEN,
      idempotencyKey: "open-file",
    });
    await first.deposit({ agentId: "company-agent:co", actorId: "company-1", amountMinor: 2_500n, idempotencyKey: "dep-file" });
    const second = new PaymentsService(new FilePaymentsStore(() => file), {
      ...deps,
      id: () => `reload-${++n}`,
    });
    const view = await second.walletView("company-agent:co");
    assert.equal(view?.balanceMinor, 2_500n);
    assert.equal(view?.ledger[0]?.lines[0]?.amountMinor, 2_500n);
    const state = await new FilePaymentsStore(() => file).read();
    assert.equal(accountBalance(state.ledger, walletAccount("company-agent:co")), 2_500n);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
