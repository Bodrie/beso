-- DropIndex
DROP INDEX "post_likes_post_id_idx";

-- DropIndex
DROP INDEX "reposts_post_id_idx";

-- CreateIndex
CREATE INDEX "post_likes_post_id_created_at_user_id_idx" ON "post_likes"("post_id", "created_at" DESC, "user_id" DESC);

-- CreateIndex
CREATE INDEX "reposts_post_id_created_at_user_id_idx" ON "reposts"("post_id", "created_at" DESC, "user_id" DESC);
