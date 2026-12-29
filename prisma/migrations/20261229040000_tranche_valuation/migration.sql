-- AlterTable
ALTER TABLE "Valuation" ADD COLUMN "trancheId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Valuation_trancheId_key" ON "Valuation"("trancheId");

-- AddForeignKey
ALTER TABLE "Valuation" ADD CONSTRAINT "Valuation_trancheId_fkey" FOREIGN KEY ("trancheId") REFERENCES "ClaimTranche"("id") ON DELETE CASCADE ON UPDATE CASCADE;
