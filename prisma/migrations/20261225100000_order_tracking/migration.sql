-- Who carries the parcel, and where to follow it. All optional.
ALTER TABLE "Order" ADD COLUMN "courier" TEXT, ADD COLUMN "trackingNumber" TEXT, ADD COLUMN "trackingUrl" TEXT;
