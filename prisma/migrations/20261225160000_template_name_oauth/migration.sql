-- A store's own template name, and AI apps that register themselves without a secret.
ALTER TABLE "Store" ADD COLUMN "siteTemplateName" TEXT NOT NULL DEFAULT 'Template';

CREATE TABLE "McpOAuthClient" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "redirectUris" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpOAuthClient_pkey" PRIMARY KEY ("id")
);
