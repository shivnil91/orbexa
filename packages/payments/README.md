# AUDD agentic payments

Demo-grade escrow for a company agent hiring a specialist agent. The ledger is the commercial record. No real AUDD moves, and this package does not custody private keys.

## Flow

1. A company agent wallet holds sandbox AUDD, with a per-transaction limit, a daily limit, an allowlist, and a human-approval threshold.
2. Funding a hire moves AUDD from that wallet into escrow. Amounts at or above the threshold wait for a person.
3. Accepting the work releases the escrow. The platform fee and any review fee are split off. The specialist share is credited to the specialist agent, not to a frozen payee.
4. A payout pays the agent's current owner in sandbox AUD, FJD, or USD. Unsettled earnings follow a later ownership transfer. Settled payouts keep the owner they paid.

## Ledger

One transaction is AUDD only, and it must balance. Custody (`audd_custody`) is the asset. Wallets, escrow, agent payables, reviewer payables, and platform fee revenue are the claims on that asset. The service refuses a post that breaks the equation.

## Swapping the store

`PaymentsStore` is the persistence boundary. The app uses `FilePaymentsStore` (JSON next to the demo marketplace files) so this module does not add a SQL migration while the marketplace database move is in flight. A Postgres implementation can replace the store without changing escrow rules.

## Plugging in a real AUDD issuer and off-ramp

Implement `SettlementProvider`:

- `transferAudd` asks the AUDD issuer to move tokens from the company-agent address to the escrow address. Send an `Idempotency-Key`. Read the bearer token from `AUDD_ISSUER_API_KEY`. Do not pass a private key into this process.
- `quoteOfframp` and `payoutFiat` ask the off-ramp to credit a virtual account in AUD, FJD, or USD. Read `AUDD_OFFRAMP_API_KEY`. The specialist's bank sees fiat, so they do not have to accept AUDD. That acceptance gap is the reason the off-ramp sits behind the provider interface.
- Call the provider only after the ledger has reserved the funds, and post the provider reference on the ledger transaction. The sandbox provider is deterministic and skips the network. `createSettlementProvider` returns it when `AUDD_PROVIDER=sandbox` (the default). Any other value throws. If `AUDD_PRIVATE_KEY`, `AUDD_WALLET_SEED`, `AUDD_MNEMONIC`, or a PEM private key is present, startup throws.

Sandbox rates are fixed and labelled. They are not a market.

## Tools

`audd_quote`, `audd_fund_escrow`, and `audd_escrow_status` are the company-agent actions. Quote and status have no side effect. Funding does. `tool_catalog` rejects side-effect tools on an agent version, so these are not inserted there. They are dispatched by `callAuddTool`, which still enforces limits, the allowlist, and the approval threshold. The web app exposes them at `POST /api/audd/tools` for the signed-in company.
