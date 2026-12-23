-- Integrations that a store sets up itself, such as WhatsApp. See backend/src/lib/chat.js.
ALTER TABLE "StoreIntegration" ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "settings" JSONB NOT NULL DEFAULT '{}';
