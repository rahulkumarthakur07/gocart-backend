-- AI assistants that connect to a store, see backend/src/lib/mcp.
-- CreateEnum
CREATE TYPE "McpTokenType" AS ENUM ('KEY', 'CODE', 'ACCESS', 'REFRESH');

-- AlterTable
ALTER TABLE "Plan" ADD COLUMN     "mcpAccess" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mcpCallsPerMinute" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "mcpConnections" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "mcpReadsPerMonth" INTEGER DEFAULT 0,
ADD COLUMN     "mcpWritesPerMonth" INTEGER DEFAULT 0;

-- AlterTable
ALTER TABLE "StoreIntegration" ADD COLUMN     "readLimit" INTEGER,
ADD COLUMN     "writeLimit" INTEGER;

-- CreateTable
CREATE TABLE "McpSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "McpSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpConnection" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "clientId" TEXT,
    "scopes" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "McpConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpToken" (
    "hash" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "type" "McpTokenType" NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),
    "challenge" TEXT,
    "redirectUri" TEXT,

    CONSTRAINT "McpToken_pkey" PRIMARY KEY ("hash")
);

-- CreateTable
CREATE TABLE "McpAuthRequest" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "state" TEXT,
    "challenge" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "McpAuthRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpUsage" (
    "storeId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "reads" INTEGER NOT NULL DEFAULT 0,
    "writes" INTEGER NOT NULL DEFAULT 0,
    "readsNoticed" INTEGER NOT NULL DEFAULT 0,
    "writesNoticed" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "McpUsage_pkey" PRIMARY KEY ("storeId","month")
);

-- CreateTable
CREATE TABLE "McpCall" (
    "id" SERIAL NOT NULL,
    "storeId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "isWrite" BOOLEAN NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "targetId" TEXT,
    "summary" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpCall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "McpConnection_storeId_createdAt_idx" ON "McpConnection"("storeId", "createdAt");

-- CreateIndex
CREATE INDEX "McpToken_connectionId_idx" ON "McpToken"("connectionId");

-- CreateIndex
CREATE INDEX "McpAuthRequest_expiresAt_idx" ON "McpAuthRequest"("expiresAt");

-- CreateIndex
CREATE INDEX "McpCall_storeId_createdAt_idx" ON "McpCall"("storeId", "createdAt");

-- CreateIndex
CREATE INDEX "McpCall_createdAt_idx" ON "McpCall"("createdAt");

-- AddForeignKey
ALTER TABLE "McpConnection" ADD CONSTRAINT "McpConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpToken" ADD CONSTRAINT "McpToken_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "McpConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpUsage" ADD CONSTRAINT "McpUsage_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpCall" ADD CONSTRAINT "McpCall_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpCall" ADD CONSTRAINT "McpCall_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "McpConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Growth and Business start with AI. Admins can change this under Plans.
UPDATE "Plan" SET "mcpAccess" = true, "mcpReadsPerMonth" = 2000, "mcpWritesPerMonth" = 300, "mcpCallsPerMinute" = 30, "mcpConnections" = 2 WHERE "id" = 'growth';
UPDATE "Plan" SET "mcpAccess" = true, "mcpReadsPerMonth" = 20000, "mcpWritesPerMonth" = 3000, "mcpCallsPerMinute" = 60, "mcpConnections" = 10 WHERE "id" = 'business';
INSERT INTO "PlanIntegration" ("planId", "key") VALUES ('growth', 'mcp'), ('business', 'mcp') ON CONFLICT DO NOTHING;
