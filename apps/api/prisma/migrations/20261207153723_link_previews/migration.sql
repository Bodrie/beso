-- CreateEnum
CREATE TYPE "link_preview_status" AS ENUM ('pending', 'ready', 'failed');

-- AlterTable
ALTER TABLE "posts" ADD COLUMN     "link_preview_id" UUID;

-- CreateTable
CREATE TABLE "link_previews" (
    "id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "status" "link_preview_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "checked_at" TIMESTAMPTZ(3),
    "site" TEXT,
    "title" TEXT,
    "description" TEXT,
    "image_key" TEXT,
    "image_width" INTEGER,
    "image_height" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "link_previews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "link_previews_url_key" ON "link_previews"("url");

-- CreateIndex
CREATE INDEX "link_previews_status_checked_at_idx" ON "link_previews"("status", "checked_at");

-- CreateIndex
CREATE INDEX "posts_link_preview_id_idx" ON "posts"("link_preview_id");

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_link_preview_id_fkey" FOREIGN KEY ("link_preview_id") REFERENCES "link_previews"("id") ON DELETE SET NULL ON UPDATE CASCADE;
