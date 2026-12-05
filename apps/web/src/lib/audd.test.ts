import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { auddPayments, decideHireApproval, depositForCompany, earningsFor, ensureCompanyAgent, fundHireCheckout, releaseHireIfFunded } from "./audd.ts";
import { createJob, readJob } from "./jobs.ts";
import { EXAMPLE_SELLER_ID } from "./marketplace.ts";

describe("audd hire bridge", { concurrency: false }, () => {
  test("a funded hire releases the specialist share to the current owner", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "orbexa-audd-web-"));
    const previousJobs = process.env.ORBEXA_JOB_DIR;
    const previousAudd = process.env.ORBEXA_AUDD_DIR;
    process.env.ORBEXA_JOB_DIR = directory;
    process.env.ORBEXA_AUDD_DIR = directory;
    try {
      const userId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      const job = await createJob({
        locale: "en",
        slug: "hospital-beds",
        tier: "autonomous",
        intake: { opportunity_name: "Fictional beds" },
        tenantId: userId,
      });
      await ensureCompanyAgent(userId, "Harbour hiring agent");
      await depositForCompany(userId, 200_000n, "dep-web");
      const pending = await fundHireCheckout(job, userId, "fund-web");
      assert.equal(pending.escrow.status, "pending_approval");
      assert.equal((await readJob(job.id))?.status, "checkout");
      const approved = await decideHireApproval(userId, pending.escrow.approvalId ?? "", "approve");
      assert.equal(approved.status, "funded");
      assert.equal((await readJob(job.id))?.status, "queued");
      await releaseHireIfFunded(job.id, userId);
      const earnings = await earningsFor(job.sellerId && job.sellerId.length > 0 ? job.sellerId : EXAMPLE_SELLER_ID);
      assert.equal(earnings.totalPayableMinor, approved.specialistMinor);
      assert.equal(approved.platformFeeMinor + approved.specialistMinor + approved.reviewFeeMinor, approved.amountMinor);
      assert.equal(await auddPayments().booksBalanced(), true);
      const released = await auddPayments().escrowForHire(job.id);
      assert.equal(released?.status, "released");
    } finally {
      if (previousJobs === undefined) {
        delete process.env.ORBEXA_JOB_DIR;
      } else {
        process.env.ORBEXA_JOB_DIR = previousJobs;
      }
      if (previousAudd === undefined) {
        delete process.env.ORBEXA_AUDD_DIR;
      } else {
        process.env.ORBEXA_AUDD_DIR = previousAudd;
      }
      await rm(directory, { recursive: true, force: true });
    }
  });
});
