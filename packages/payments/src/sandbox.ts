import { createHash } from "node:crypto";
import { PaymentsError } from "./errors.ts";
import type { FiatPayoutReceipt, OfframpQuote, RailTransfer, SettlementProvider } from "./provider.ts";
import { quoteFiat } from "./quote.ts";
import type { PayoutCurrency } from "./types.ts";
import { PAYOUT_CURRENCIES } from "./types.ts";

export const SANDBOX_FAUCET = "audd_sandbox_faucet";
export const SANDBOX_ESCROW_ADDRESS = "audd_sandbox_escrow";
export const SANDBOX_OFFRAMP_ADDRESS = "audd_sandbox_offramp";

export function sandboxAddress(label: string): string {
  const digest = createHash("sha256").update(`orbexa-sandbox:${label}`).digest("hex").slice(0, 24);
  return `audd_sandbox_${digest}`;
}

function digest(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);
}

function assertPublicRef(value: string): void {
  if (/private key|begin [a-z ]*private key|seed phrase/i.test(value)) {
    throw new PaymentsError("provider", "sandbox provider refused key material");
  }
}

/**
 * Deterministic receipts from the idempotency key. No network, no key, no balance.
 * The ledger, not this object, decides whether a transfer is allowed.
 */
export class SandboxSettlementProvider implements SettlementProvider {
  readonly id = "sandbox";

  async quoteOfframp(input: { amountAuddMinor: bigint; payoutCurrency: PayoutCurrency }): Promise<OfframpQuote> {
    if (!PAYOUT_CURRENCIES.includes(input.payoutCurrency)) {
      throw new PaymentsError("unsupported_currency", "payout currency is not supported");
    }
    const quoted = quoteFiat(input.amountAuddMinor, input.payoutCurrency);
    const id = `sandbox_quote_${digest([input.amountAuddMinor.toString(), input.payoutCurrency])}`;
    return {
      id,
      amountAuddMinor: input.amountAuddMinor,
      payoutCurrency: input.payoutCurrency,
      fiatAmountMinor: quoted.fiatAmountMinor,
      rate: quoted.rate,
      expiresAt: null,
    };
  }

  async transferAudd(input: {
    fromAddress: string;
    toAddress: string;
    amountMinor: bigint;
    idempotencyKey: string;
    memo: string;
  }): Promise<RailTransfer> {
    assertPublicRef(input.fromAddress);
    assertPublicRef(input.toAddress);
    assertPublicRef(input.memo);
    if (input.amountMinor <= 0n) {
      throw new PaymentsError("amount", "transfer amount must be positive");
    }
    return {
      txHash: `sandbox_tx_${digest([input.idempotencyKey, input.fromAddress, input.toAddress, input.amountMinor.toString()])}`,
      fromAddress: input.fromAddress,
      toAddress: input.toAddress,
      amountMinor: input.amountMinor,
      idempotencyKey: input.idempotencyKey,
    };
  }

  async payoutFiat(input: {
    quoteId: string;
    beneficiaryRef: string;
    idempotencyKey: string;
    amountAuddMinor: bigint;
    payoutCurrency: PayoutCurrency;
  }): Promise<FiatPayoutReceipt> {
    const quote = await this.quoteOfframp({
      amountAuddMinor: input.amountAuddMinor,
      payoutCurrency: input.payoutCurrency,
    });
    if (quote.id !== input.quoteId) {
      throw new PaymentsError("provider", "off-ramp quote does not match the payout");
    }
    return {
      providerRef: `sandbox_payout_${digest([input.idempotencyKey, input.beneficiaryRef, input.quoteId])}`,
      quoteId: quote.id,
      fiatAmountMinor: quote.fiatAmountMinor,
      payoutCurrency: input.payoutCurrency,
      idempotencyKey: input.idempotencyKey,
    };
  }
}

export function assertNoCustodySecret(env: NodeJS.ProcessEnv): void {
  const named = ["AUDD_PRIVATE_KEY", "AUDD_WALLET_SEED", "AUDD_MNEMONIC"];
  for (const key of named) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) {
      throw new PaymentsError("provider", `refusing to start: ${key} is set. This demo does not custody keys.`);
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string" && /BEGIN [A-Z ]*PRIVATE KEY/.test(value)) {
      throw new PaymentsError("provider", `refusing to start: ${key} contains a private key`);
    }
  }
}

export function createSettlementProvider(env: NodeJS.ProcessEnv = process.env): SettlementProvider {
  assertNoCustodySecret(env);
  const name = env.AUDD_PROVIDER ?? "sandbox";
  if (name === "sandbox") {
    return new SandboxSettlementProvider();
  }
  throw new PaymentsError(
    "provider",
    "AUDD live provider is not configured. Set AUDD_PROVIDER=sandbox. A real issuer adapter is supplied out of process.",
  );
}
