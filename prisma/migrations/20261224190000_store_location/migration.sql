-- Where the store is on the map, if the owner picked it.
ALTER TABLE "Store" ADD COLUMN "latitude" DOUBLE PRECISION, ADD COLUMN "longitude" DOUBLE PRECISION;
