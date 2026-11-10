-- AlterTable
ALTER TABLE "TimerSettings" ADD COLUMN     "autoStartBreaks" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "autoStartWork" BOOLEAN NOT NULL DEFAULT false;
