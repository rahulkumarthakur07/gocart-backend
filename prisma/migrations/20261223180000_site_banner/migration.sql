-- CreateTable
CREATE TABLE "SiteBanner" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "text" TEXT NOT NULL DEFAULT 'Get 20% OFF on Your First Order!',
    "href" TEXT NOT NULL DEFAULT '/shop',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteBanner_pkey" PRIMARY KEY ("id")
);

INSERT INTO "SiteBanner" ("id", "enabled", "text", "href", "updatedAt")
VALUES ('default', true, 'Get 20% OFF on Your First Order!', '/shop', CURRENT_TIMESTAMP);
