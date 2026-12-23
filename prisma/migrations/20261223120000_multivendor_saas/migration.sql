-- CreateEnum
CREATE TYPE "OfferType" AS ENUM ('PERCENT', 'FIXED');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('trialing', 'active', 'past_due', 'canceled');

-- AlterEnum
ALTER TYPE "OrderStatus" ADD VALUE 'CANCELLED';

-- AlterTable
ALTER TABLE "Product"
ADD COLUMN     "lowStockThreshold" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "published" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "quantity" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sku" TEXT;

-- Backfill: the old schema only knew in stock / not in stock. 20 is a placeholder,
-- so vendors must set real counts after this runs on a database with live products.
UPDATE "Product" SET "quantity" = CASE WHEN "inStock" THEN 20 ELSE 0 END;
ALTER TABLE "Product" DROP COLUMN "inStock";
ALTER TABLE "Product" ADD CONSTRAINT "Product_quantity_nonnegative" CHECK ("quantity" >= 0);

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "couponDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "offerDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "offers" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "subtotal" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "offer" JSONB,
ADD COLUMN     "originalPrice" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "Offer" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "productId" TEXT,
    "name" TEXT NOT NULL,
    "type" "OfferType" NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "maxUses" INTEGER,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Offer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Plan" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "maxProducts" INTEGER,
    "maxActiveOffers" INTEGER,
    "maxStaff" INTEGER NOT NULL DEFAULT 1,
    "inventoryAlerts" BOOLEAN NOT NULL DEFAULT false,
    "salesReports" BOOLEAN NOT NULL DEFAULT false,
    "advancedReports" BOOLEAN NOT NULL DEFAULT false,
    "priorityListing" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'active',
    "currentPeriodEnd" TIMESTAMP(3),
    "requestedPlanId" TEXT,
    "requestedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Offer_storeId_isActive_idx" ON "Offer"("storeId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_storeId_key" ON "Subscription"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "Product_storeId_sku_key" ON "Product"("storeId", "sku");

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_requestedPlanId_fkey" FOREIGN KEY ("requestedPlanId") REFERENCES "Plan"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill order totals: before offers existed, the only discount was the coupon.
UPDATE "OrderItem" SET "originalPrice" = "price";
UPDATE "Order" o
SET "subtotal" = i.sum, "couponDiscount" = GREATEST(0, ROUND((i.sum - o."total")::numeric, 2)::double precision)
FROM (SELECT "orderId", SUM("price" * "quantity") AS sum FROM "OrderItem" GROUP BY "orderId") i
WHERE i."orderId" = o."id";

-- Reference data: the plans must exist before any store can subscribe.
INSERT INTO "Plan" ("id", "name", "description", "price", "sortOrder", "maxProducts", "maxActiveOffers", "maxStaff", "inventoryAlerts", "salesReports", "advancedReports", "priorityListing") VALUES
('starter', 'Starter', 'Open your store and start selling.', 0, 1, 20, 1, 1, false, false, false, false),
('growth', 'Growth', 'For stores with a growing catalog.', 19, 2, 200, 20, 1, true, true, false, false),
('business', 'Business', 'For high-volume sellers.', 49, 3, NULL, NULL, 1, true, true, true, true);

-- Every existing store starts on Starter.
INSERT INTO "Subscription" ("id", "storeId", "planId", "status", "updatedAt")
SELECT 'sub_' || "id", "id", 'starter', 'active', CURRENT_TIMESTAMP FROM "Store";
