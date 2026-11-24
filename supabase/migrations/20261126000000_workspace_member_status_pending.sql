-- Adds a "pending" membership status so workspaces that require admin
-- approval can hold accepted invitations until a manager activates them.
-- Kept in its own migration because ALTER TYPE ... ADD VALUE must not share
-- a transaction with statements that use the new value.
ALTER TYPE "public"."workspace_member_status" ADD VALUE IF NOT EXISTS 'pending';
