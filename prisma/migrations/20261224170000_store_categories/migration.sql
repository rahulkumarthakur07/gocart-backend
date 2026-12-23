-- Stores can have categories of their own, and an image for each category they use.
-- Every category that exists so far stays open to all stores.
ALTER TABLE "Category" ADD COLUMN "isShared" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "StoreCategory" (
    "storeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "image" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreCategory_pkey" PRIMARY KEY ("storeId", "name")
);

CREATE INDEX "StoreCategory_name_idx" ON "StoreCategory"("name");

ALTER TABLE "StoreCategory" ADD CONSTRAINT "StoreCategory_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StoreCategory" ADD CONSTRAINT "StoreCategory_name_fkey" FOREIGN KEY ("name") REFERENCES "Category"("name") ON DELETE CASCADE ON UPDATE CASCADE;
