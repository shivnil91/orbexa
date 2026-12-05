import type { MonitorFlag, MonitorRule } from "./types.ts";

export const MONITOR_RULES = {
  softAmountMinor: 500_000n,
  hardAmountMinor: 2_000_000n,
  softVelocity: 8,
  hardVelocity: 20,
  windowMs: 86_400_000,
};

export type MonitorDraft = {
  rule: MonitorRule;
  severity: "soft" | "hard";
  detail: string;
};

export function assessFunding(input: { amountMinor: bigint; fundingCount: number }): MonitorDraft[] {
  const flags: MonitorDraft[] = [];
  if (input.amountMinor >= MONITOR_RULES.hardAmountMinor) {
    flags.push({
      rule: "amount_ceiling",
      severity: "hard",
      detail: "amount is at or above the sandbox monitoring ceiling",
    });
  } else if (input.amountMinor >= MONITOR_RULES.softAmountMinor) {
    flags.push({
      rule: "large_amount",
      severity: "soft",
      detail: "amount is large enough to record",
    });
  }
  if (input.fundingCount >= MONITOR_RULES.hardVelocity) {
    flags.push({
      rule: "velocity",
      severity: "hard",
      detail: "too many escrow funding attempts in the window",
    });
  } else if (input.fundingCount >= MONITOR_RULES.softVelocity) {
    flags.push({
      rule: "velocity",
      severity: "soft",
      detail: "escrow funding is faster than the soft threshold",
    });
  }
  return flags;
}

export function hardFlag(flags: readonly MonitorDraft[]): MonitorDraft | undefined {
  return flags.find((flag) => flag.severity === "hard");
}

export function toStoredFlag(
  draft: MonitorDraft,
  id: string,
  at: string,
  subjectId: string,
): MonitorFlag {
  return { id, at, rule: draft.rule, severity: draft.severity, subjectId, detail: draft.detail };
}
