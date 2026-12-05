import { emptyPaymentsState, type PaymentsState } from "./types.ts";

type Json = null | string | number | boolean | Json[] | { [key: string]: Json };

function encodeValue(value: unknown): Json {
  if (typeof value === "bigint") {
    return { $bigint: value.toString() };
  }
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => encodeValue(item));
  }
  if (typeof value === "object") {
    const out: { [key: string]: Json } = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = encodeValue(item);
    }
    return out;
  }
  throw new Error("payments state has a value that cannot be stored");
}

function decodeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => decodeValue(item));
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.$bigint === "string" && Object.keys(record).length === 1) {
      if (!/^-?\d+$/.test(record.$bigint)) {
        throw new Error("payments state has a bad amount");
      }
      return BigInt(record.$bigint);
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) {
      out[key] = decodeValue(item);
    }
    return out;
  }
  return value;
}

export function clone<T>(value: T): T {
  return decodeValue(encodeValue(value)) as T;
}

export function encodePaymentsState(state: PaymentsState): string {
  return JSON.stringify(encodeValue(state));
}

export function decodePaymentsState(raw: string): PaymentsState {
  const parsed = decodeValue(JSON.parse(raw));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("payments state is unreadable");
  }
  const record = parsed as Partial<PaymentsState>;
  const empty = emptyPaymentsState();
  return {
    agents: Array.isArray(record.agents) ? record.agents : empty.agents,
    ownership: Array.isArray(record.ownership) ? record.ownership : empty.ownership,
    compliance: Array.isArray(record.compliance) ? record.compliance : empty.compliance,
    escrows: Array.isArray(record.escrows) ? record.escrows : empty.escrows,
    approvals: Array.isArray(record.approvals) ? record.approvals : empty.approvals,
    payouts: Array.isArray(record.payouts) ? record.payouts : empty.payouts,
    ledger: Array.isArray(record.ledger) ? record.ledger : empty.ledger,
    audit: Array.isArray(record.audit) ? record.audit : empty.audit,
    flags: Array.isArray(record.flags) ? record.flags : empty.flags,
    transfers: Array.isArray(record.transfers) ? record.transfers : empty.transfers,
    idempotency: Array.isArray(record.idempotency) ? record.idempotency : empty.idempotency,
  };
}
