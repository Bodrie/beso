-- CreateEnum
CREATE TYPE "game_type" AS ENUM ('chess');

-- CreateEnum
CREATE TYPE "game_status" AS ENUM ('invited', 'active', 'finished', 'declined', 'cancelled');

-- CreateEnum
CREATE TYPE "game_mode" AS ENUM ('correspondence', 'live');

-- CreateEnum
CREATE TYPE "game_visibility" AS ENUM ('public', 'followers', 'players');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "activity_type" ADD VALUE 'GAME_WON';
ALTER TYPE "activity_type" ADD VALUE 'GAME_DRAWN';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "notification_type" ADD VALUE 'GAME_INVITED';
ALTER TYPE "notification_type" ADD VALUE 'GAME_ACCEPTED';
ALTER TYPE "notification_type" ADD VALUE 'GAME_TURN';
ALTER TYPE "notification_type" ADD VALUE 'GAME_ENDED';

-- AlterTable
ALTER TABLE "activities" ADD COLUMN     "game_id" UUID;

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "game_id" UUID;

-- CreateTable
CREATE TABLE "games" (
    "id" UUID NOT NULL,
    "type" "game_type" NOT NULL,
    "status" "game_status" NOT NULL DEFAULT 'invited',
    "mode" "game_mode" NOT NULL,
    "base_seconds" INTEGER NOT NULL,
    "increment_seconds" INTEGER NOT NULL DEFAULT 0,
    "visibility" "game_visibility" NOT NULL DEFAULT 'followers',
    "created_by_id" UUID NOT NULL,
    "first_player_id" UUID NOT NULL,
    "second_player_id" UUID NOT NULL,
    "position" TEXT NOT NULL,
    "move_count" INTEGER NOT NULL DEFAULT 0,
    "turn_seat" SMALLINT,
    "deadline_at" TIMESTAMPTZ(3),
    "first_clock_ms" INTEGER,
    "second_clock_ms" INTEGER,
    "draw_offered_by_seat" SMALLINT,
    "winner_id" UUID,
    "end_reason" TEXT,
    "rematch_of_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "last_move_at" TIMESTAMPTZ(3),

    CONSTRAINT "games_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game_moves" (
    "game_id" UUID NOT NULL,
    "ply" INTEGER NOT NULL,
    "seat" SMALLINT NOT NULL,
    "notation" TEXT NOT NULL,
    "spent_ms" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "game_moves_pkey" PRIMARY KEY ("game_id","ply")
);

-- CreateTable
CREATE TABLE "game_watchers" (
    "game_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "game_watchers_pkey" PRIMARY KEY ("game_id","user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "games_rematch_of_id_key" ON "games"("rematch_of_id");

-- CreateIndex
CREATE INDEX "games_first_player_id_status_idx" ON "games"("first_player_id", "status");

-- CreateIndex
CREATE INDEX "games_second_player_id_status_idx" ON "games"("second_player_id", "status");

-- CreateIndex
CREATE INDEX "games_status_deadline_at_idx" ON "games"("status", "deadline_at");

-- CreateIndex
CREATE INDEX "games_status_last_move_at_idx" ON "games"("status", "last_move_at" DESC);

-- CreateIndex
CREATE INDEX "games_winner_id_idx" ON "games"("winner_id");

-- CreateIndex
CREATE INDEX "game_watchers_user_id_idx" ON "game_watchers"("user_id");

-- AddForeignKey
ALTER TABLE "games" ADD CONSTRAINT "games_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "games" ADD CONSTRAINT "games_first_player_id_fkey" FOREIGN KEY ("first_player_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "games" ADD CONSTRAINT "games_second_player_id_fkey" FOREIGN KEY ("second_player_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "games" ADD CONSTRAINT "games_winner_id_fkey" FOREIGN KEY ("winner_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "games" ADD CONSTRAINT "games_rematch_of_id_fkey" FOREIGN KEY ("rematch_of_id") REFERENCES "games"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_moves" ADD CONSTRAINT "game_moves_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "games"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_watchers" ADD CONSTRAINT "game_watchers_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "games"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_watchers" ADD CONSTRAINT "game_watchers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activities" ADD CONSTRAINT "activities_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "games"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "games"("id") ON DELETE CASCADE ON UPDATE CASCADE;
