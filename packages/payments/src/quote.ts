import { splitServiceAmount } from "@orbexa/db/money.ts";
import { PaymentsError } from "./errors.ts";
import { AUDD, type PayoutCurrency } from "./types.ts";

export type ListingRate = { numerator: bigint; denominator: bigint; label: string };

/** Sandbox pegs. Not a market. AUDD is treated as one Australian dollar. */
export const SANDBOX_LISTING_RATES: Record<string, ListingRate> = {
  USD: { numerator: 3n, denominator: 2n, label: "1 USD = 1.50 AUDD (sandbox)" },
  AUD: { numerator: 1n, denominator: 1n, label: "1 AUD = 1 AUDD (sandbox)" },
  AUDD: { numerator: 1n, denominator: 1n, label: "1 AUDD = 1 AUDD" },
};

export const SANDBOX_OFFRAMP_RATES: Record<PayoutCurrency, { numerator: bigint; denominator: bigint; label: string }> = {
  AUD: { numerator: 1n, denominator: 1n, label: "1 AUDD = 1.00 AUD (sandbox)" },
  USD: { numerator: 2n, denominator: 3n, label: "1 AUDD = 0.666666 USD (sandbox)" },
  FJD: { numerator: 3n, denominator: 2n, label: "1 AUDD = 1.50 FJD (sandbox)" },
};

export type AuddQuote = {
  listingAmountMinor: bigint;
  listingCurrency: string;
  amountMinor: bigint;
  currency: typeof AUDD;
  reviewFeeMinor: bigint;
  platformFeeMinor: bigint;
  specialistMinor: bigint;
  platformFeeBps: number;
  rate: string;
};

export function convertMinor(amountMinor: bigint, rate: { numerator: bigint; denominator: bigint }): bigint {
  if (amountMinor < 0n) {
    throw new PaymentsError("amount", "amount must be zero or positive");
  }
  return (amountMinor * rate.numerator) / rate.denominator;
}

/**
 * Review fee is converted first, then removed. Platform fee is the truncated
 * basis-point share of what remains. The specialist keeps the remainder.
 * Same rounding rule as ADR 0004.
 */
export function quoteAudd(input: {
  listingAmountMinor: bigint;
  listingCurrency: string;
  reviewFeeMinor: bigint;
  platformFeeBps: number;
}): AuddQuote {
  const currency = input.listingCurrency.toUpperCase();
  const rate = SANDBOX_LISTING_RATES[currency];
  if (!rate) {
    throw new PaymentsError("unsupported_currency", "listing currency has no sandbox AUDD rate");
  }
  if (input.listingAmountMinor <= 0n) {
    throw new PaymentsError("amount", "listing amount must be positive");
  }
  if (input.reviewFeeMinor < 0n) {
    throw new PaymentsError("amount", "review fee must be zero or positive");
  }
  const amountMinor = convertMinor(input.listingAmountMinor, rate);
  const reviewFeeMinor = convertMinor(input.reviewFeeMinor, rate);
  if (amountMinor <= 0n) {
    throw new PaymentsError("amount", "AUDD amount must be positive");
  }
  let split;
  try {
    split = splitServiceAmount(amountMinor, reviewFeeMinor, input.platformFeeBps);
  } catch (error) {
    const message = error instanceof Error ? error.message : "fee split failed";
    throw new PaymentsError("amount", message);
  }
  return {
    listingAmountMinor: input.listingAmountMinor,
    listingCurrency: currency,
    amountMinor,
    currency: AUDD,
    reviewFeeMinor: split.reviewFeeMinor,
    platformFeeMinor: split.platformFeeMinor,
    specialistMinor: split.creatorRoyaltyMinor,
    platformFeeBps: input.platformFeeBps,
    rate: rate.label,
  };
}

export function quoteFiat(amountAuddMinor: bigint, currency: PayoutCurrency): {
  fiatAmountMinor: bigint;
  rate: string;
} {
  const rate = SANDBOX_OFFRAMP_RATES[currency];
  const fiatAmountMinor = convertMinor(amountAuddMinor, rate);
  if (fiatAmountMinor <= 0n) {
    throw new PaymentsError("amount", "fiat payout rounded to zero");
  }
  return { fiatAmountMinor, rate: rate.label };
}
