-- Soft-delete customer accounts: add DELETED to UserStatus (flow override → soft delete).
ALTER TYPE "UserStatus" ADD VALUE IF NOT EXISTS 'DELETED';
