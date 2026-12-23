-- CreateTable
CREATE TABLE "StoreVisit" (
    "id" SERIAL NOT NULL,
    "storeId" TEXT NOT NULL,
    "productId" TEXT,
    "visitorId" TEXT NOT NULL,
    "day" DATE NOT NULL,

    CONSTRAINT "StoreVisit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoreVisit_storeId_day_idx" ON "StoreVisit"("storeId", "day");
-- The same visitor counts once a day for each page.
CREATE UNIQUE INDEX "StoreVisit_once_a_day_key"
ON "StoreVisit"("storeId", "day", "visitorId", COALESCE("productId", ''));

-- AddForeignKey
ALTER TABLE "StoreVisit" ADD CONSTRAINT "StoreVisit_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
