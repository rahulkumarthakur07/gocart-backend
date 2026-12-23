-- Shoppers see Store.siteLiveNumber. Null is the standard page. History stays.
ALTER TABLE "Store" ADD COLUMN "siteLiveNumber" INTEGER;

UPDATE "Store" AS s
SET "siteLiveNumber" = v.number
FROM (
  SELECT "storeId", MAX("number") AS number
  FROM "StoreSiteVersion"
  GROUP BY "storeId"
) AS v
WHERE s.id = v."storeId";

CREATE TABLE "StoreSitePublishAsk" (
    "storeId" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "askedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreSitePublishAsk_pkey" PRIMARY KEY ("storeId")
);

ALTER TABLE "StoreSitePublishAsk" ADD CONSTRAINT "StoreSitePublishAsk_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
