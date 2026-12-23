-- CreateEnum
CREATE TYPE "StaffRole" AS ENUM ('MANAGER', 'INVENTORY', 'ORDERS', 'SUPPORT');

-- AlterTable
ALTER TABLE "Rating" ADD COLUMN     "repliedAt" TIMESTAMP(3),
ADD COLUMN     "reply" TEXT;

-- CreateTable
CREATE TABLE "StaffMember" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "userId" TEXT,
    "email" TEXT NOT NULL,
    "role" "StaffRole" NOT NULL,
    "permissions" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "joinedAt" TIMESTAMP(3),

    CONSTRAINT "StaffMember_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StaffMember_userId_key" ON "StaffMember"("userId");

-- CreateIndex
CREATE INDEX "StaffMember_email_idx" ON "StaffMember"("email");

-- CreateIndex
CREATE UNIQUE INDEX "StaffMember_storeId_email_key" ON "StaffMember"("storeId", "email");

-- AddForeignKey
ALTER TABLE "StaffMember" ADD CONSTRAINT "StaffMember_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffMember" ADD CONSTRAINT "StaffMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Paid plans include more staff. Only the old placeholder of 1 is replaced.
UPDATE "Plan" SET "maxStaff" = 5 WHERE "id" = 'growth' AND "maxStaff" = 1;
UPDATE "Plan" SET "maxStaff" = 25 WHERE "id" = 'business' AND "maxStaff" = 1;
