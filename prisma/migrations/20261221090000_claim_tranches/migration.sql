-- CreateTable
CREATE TABLE "ClaimTranche" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "amount" DECIMAL(23,7) NOT NULL,
    "unlockAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "balanceId" TEXT,
    "status" "LinkStatus" NOT NULL DEFAULT 'PENDING',
    "claimTxHash" TEXT,
    "claimedAt" TIMESTAMP(3),
    "reclaimTxHash" TEXT,
    "reclaimedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimTranche_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClaimTranche_balanceId_key" ON "ClaimTranche"("balanceId");

-- CreateIndex
CREATE INDEX "ClaimTranche_status_expiresAt_idx" ON "ClaimTranche"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimTranche_linkId_index_key" ON "ClaimTranche"("linkId", "index");

-- AddForeignKey
ALTER TABLE "ClaimTranche" ADD CONSTRAINT "ClaimTranche_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ClaimLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Schedule rules the application validates, held by the database too (Prisma cannot express CHECK).
ALTER TABLE "ClaimTranche" ADD CONSTRAINT "ClaimTranche_index_check" CHECK ("index" BETWEEN 1 AND 4);
ALTER TABLE "ClaimTranche" ADD CONSTRAINT "ClaimTranche_amount_check" CHECK ("amount" > 0);
ALTER TABLE "ClaimTranche" ADD CONSTRAINT "ClaimTranche_unlock_check" CHECK ("unlockAt" IS NULL OR "unlockAt" < "expiresAt");
