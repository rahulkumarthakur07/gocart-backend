-- Links a store shares, who opened them, and the orders that came from them.
CREATE TYPE "ShareLinkKind" AS ENUM ('STORE', 'PRODUCT');

CREATE TABLE "ShareLink" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "ShareLinkKind" NOT NULL,
    "productId" TEXT,
    "name" TEXT NOT NULL,
    "note" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShareLink_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ShareLinkClick" (
    "id" SERIAL NOT NULL,
    "linkId" TEXT NOT NULL,
    "visitorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "day" DATE NOT NULL,

    CONSTRAINT "ShareLinkClick_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Order" ADD COLUMN "shareLinkId" TEXT;

CREATE UNIQUE INDEX "ShareLink_code_key" ON "ShareLink"("code");
CREATE INDEX "ShareLink_storeId_createdAt_idx" ON "ShareLink"("storeId", "createdAt");
CREATE INDEX "ShareLink_productId_idx" ON "ShareLink"("productId");
CREATE INDEX "ShareLinkClick_linkId_day_idx" ON "ShareLinkClick"("linkId", "day");
CREATE INDEX "ShareLinkClick_linkId_visitorId_day_idx" ON "ShareLinkClick"("linkId", "visitorId", "day");
CREATE INDEX "Order_shareLinkId_idx" ON "Order"("shareLinkId");

ALTER TABLE "ShareLink" ADD CONSTRAINT "ShareLink_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ShareLink" ADD CONSTRAINT "ShareLink_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ShareLinkClick" ADD CONSTRAINT "ShareLinkClick_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ShareLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Order" ADD CONSTRAINT "Order_shareLinkId_fkey" FOREIGN KEY ("shareLinkId") REFERENCES "ShareLink"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Plan" ADD COLUMN "maxShareLinks" INTEGER,
ADD COLUMN "shareLinkStats" BOOLEAN NOT NULL DEFAULT true;

-- Starter gets 5, Business and any plan above it no limit, and every other plan 50.
UPDATE "Plan" SET "maxShareLinks" = CASE WHEN "id" = 'starter' THEN 5 ELSE 50 END
WHERE "id" = 'starter'
   OR "sortOrder" < COALESCE((SELECT "sortOrder" FROM "Plan" WHERE "id" = 'business'), 2147483647);
