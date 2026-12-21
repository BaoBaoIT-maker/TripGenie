-- Add missing post moderation notification types to notification_type_enum
-- Matches enum NotificationType in prisma/schema.prisma

ALTER TYPE "notification_type_enum" ADD VALUE IF NOT EXISTS 'POST_APPROVED';
ALTER TYPE "notification_type_enum" ADD VALUE IF NOT EXISTS 'POST_FLAGGED';
ALTER TYPE "notification_type_enum" ADD VALUE IF NOT EXISTS 'POST_REJECTED';
