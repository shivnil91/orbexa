# ADR 0012: AUDD agentic payments

- Status: Proposed
- Date: 2026-12-05

## Context

Companies want their agents to hire specialist agents and to see what those agents spend. AUDD is the settlement rail. Most specialists will not hold AUDD. A virtual-account off-ramp can pay them in fiat, and that step has to stay invisible. ADR 0004 keeps the ledger as the commercial record and rejects holding customer funds until counsel says otherwise. This ADR adds a demo rail beside the simulated card checkout. It does not replace that checkout, and it does not custody real assets.

## Decision

- Payments live in `@orbexa/payments`, behind `PaymentsStore` and `SettlementProvider`. The web app uses a JSON file store so the module does not add tables while marketplace persistence is moving to Postgres.
- Company agent wallets enforce a per-transaction limit, a daily limit, an allowlist, and a human-approval threshold. Every post is double-entry AUDD. Debits equal credits, and custody equals the sum of wallet, escrow, payable, and platform-fee balances.
- Escrow is funded from the wallet, held until acceptance, released with the ADR 0004 fee split, or refunded. A dispute holds the same funds until release or refund.
- The specialist share is credited to the agent. A payout pays the current owner record, in sandbox AUD, FJD, or USD, and only after a KYC-verified flag. Ownership transfer is a ledger of owner records, not a screen.
- The sandbox provider is the only provider in this repo. A live issuer would implement `transferAudd`. A live off-ramp would implement `quoteOfframp` and `payoutFiat` into a virtual account. Secrets would come from `AUDD_ISSUER_API_KEY` and `AUDD_OFFRAMP_API_KEY`. A private key in the environment refuses to start.
- Funding is monitored with amount and velocity rules. A hard flag rejects the funding. A soft flag is stored on the wallet.
- `audd_quote`, `audd_fund_escrow`, and `audd_escrow_status` are called through the payments tool dispatcher. They are not added to `tool_catalog`, because a side-effect tool cannot be attached to an agent version.

## Consequences

The demo can run the hire, escrow, acceptance, and fiat payout path with no network and no keys. A real rail is a new class behind `SettlementProvider` plus a store swap. Counsel still has to decide whether holding escrow is permitted before any live provider is enabled.
