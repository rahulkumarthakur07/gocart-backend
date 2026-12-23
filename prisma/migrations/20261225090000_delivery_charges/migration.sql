-- What a store charges for delivery, and from which order value it is free. 0 is always free,
-- which is what every store did so far. An order keeps the fee it was placed with.
ALTER TABLE "Store" ADD COLUMN "deliveryFee" DOUBLE PRECISION NOT NULL DEFAULT 0, ADD COLUMN "freeDeliveryFrom" DOUBLE PRECISION;
ALTER TABLE "Order" ADD COLUMN "deliveryFee" DOUBLE PRECISION NOT NULL DEFAULT 0;
