-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "pinned_message_id" UUID;

-- CreateIndex
CREATE INDEX "conversations_pinned_message_id_idx" ON "conversations"("pinned_message_id");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_pinned_message_id_fkey" FOREIGN KEY ("pinned_message_id") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
