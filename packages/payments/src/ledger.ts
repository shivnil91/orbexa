import type { LedgerLine, LedgerTransaction } from "./types.ts";
import { AUDD } from "./types.ts";

export function walletAccount(agentId: string): string {
  return `wallet:${agentId}`;
}

export function escrowAccount(escrowId: string): string {
  return `escrow:${escrowId}`;
}

export function agentPayableAccount(agentId: string): string {
  return `agent_payable:${agentId}`;
}

export const CUSTODY_ACCOUNT = "audd_custody";
export const PLATFORM_FEE_ACCOUNT = "platform_fee_revenue";
export const REVIEWER_PAYABLE_ACCOUNT = "reviewer_payable";

export function assertTransaction(lines: LedgerLine[]): void {
  if (lines.length === 0) {
    throw new Error("ledger transaction is empty");
  }
  let debit = 0n;
  let credit = 0n;
  for (const line of lines) {
    if (line.currency !== AUDD) {
      throw new Error("a ledger transaction is single-currency");
    }
    if (line.amountMinor <= 0n) {
      throw new Error("ledger line must be positive");
    }
    if (line.direction === "debit") {
      debit += line.amountMinor;
    } else {
      credit += line.amountMinor;
    }
  }
  if (debit !== credit) {
    throw new Error("ledger transaction is not balanced");
  }
}

function nets(ledger: readonly LedgerTransaction[]): Map<string, { debit: bigint; credit: bigint }> {
  const totals = new Map<string, { debit: bigint; credit: bigint }>();
  for (const txn of ledger) {
    assertTransaction(txn.lines);
    for (const line of txn.lines) {
      const bucket = totals.get(line.account) ?? { debit: 0n, credit: 0n };
      if (line.direction === "debit") {
        bucket.debit += line.amountMinor;
      } else {
        bucket.credit += line.amountMinor;
      }
      totals.set(line.account, bucket);
    }
  }
  return totals;
}

/** Debit-normal balance for custody, credit-normal balance for every other account. */
export function accountBalance(ledger: readonly LedgerTransaction[], account: string): bigint {
  const bucket = nets(ledger).get(account) ?? { debit: 0n, credit: 0n };
  if (account === CUSTODY_ACCOUNT) {
    return bucket.debit - bucket.credit;
  }
  return bucket.credit - bucket.debit;
}

/**
 * Assets equal the sum of wallet, escrow, agent payable, reviewer payable, and platform fee balances.
 * A negative balance on any account fails the check.
 */
export function assertBooks(ledger: readonly LedgerTransaction[]): void {
  const totals = nets(ledger);
  const asset = accountBalance(ledger, CUSTODY_ACCOUNT);
  if (asset < 0n) {
    throw new Error("custody is overdrawn");
  }
  let claims = 0n;
  for (const [account, bucket] of totals) {
    if (account === CUSTODY_ACCOUNT) {
      continue;
    }
    const balance = bucket.credit - bucket.debit;
    if (balance < 0n) {
      throw new Error(`account ${account} is overdrawn`);
    }
    claims += balance;
  }
  if (asset !== claims) {
    throw new Error("ledger equation does not hold");
  }
}

export function freezeTransaction(txn: LedgerTransaction): LedgerTransaction {
  for (const line of txn.lines) {
    Object.freeze(line);
  }
  Object.freeze(txn.lines);
  return Object.freeze(txn);
}
