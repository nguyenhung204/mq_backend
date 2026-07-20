-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'LOCKED');

-- CreateEnum
CREATE TYPE "AuditAction" AS ENUM ('USER_REGISTERED', 'USER_LOCKED', 'USER_UNLOCKED', 'USER_DELETED', 'PROFILE_UPDATED', 'EMAIL_CHANGED', 'PASSWORD_CHANGED');

-- CreateEnum
CREATE TYPE "AuditOutcome" AS ENUM ('SUCCESS', 'FAILURE');

-- CreateEnum
CREATE TYPE "ShopStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReviewTicketType" AS ENUM ('NEW_APPLICATION', 'VIOLATION');

-- CreateEnum
CREATE TYPE "ReviewTicketStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "ShopAuditAction" AS ENUM ('APPLIED', 'RESUBMITTED', 'APPROVED', 'REJECTED', 'VIOLATION_LOCKED');

-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('PENDING', 'ACTIVE', 'REJECTED', 'HIDDEN');

-- CreateEnum
CREATE TYPE "ProductAuditAction" AS ENUM ('CREATED', 'UPDATED', 'SELLER_HIDDEN', 'RESUBMITTED', 'APPROVED', 'REJECTED', 'ADMIN_HIDDEN');

-- CreateEnum
CREATE TYPE "InventorySlipType" AS ENUM ('IN', 'ADJUST_IN', 'ADJUST_OUT');

-- CreateEnum
CREATE TYPE "InventorySlipStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'PAID', 'PROCESSING', 'SHIPPING', 'DELIVERED', 'CANCELLED', 'REFUND_APPROVED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "OrderPaymentStatus" AS ENUM ('UNPAID', 'PAID', 'REFUNDED');

-- CreateEnum
CREATE TYPE "RmaStatus" AS ENUM ('PENDING', 'REJECTED', 'REFUND_APPROVED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "CancelActorRole" AS ENUM ('BUYER', 'SELLER', 'ADMIN');

-- CreateEnum
CREATE TYPE "PromotionStatus" AS ENUM ('PENDING', 'ACTIVE', 'REJECTED');

-- CreateEnum
CREATE TYPE "PromotionScope" AS ENUM ('SHOP', 'PLATFORM');

-- CreateEnum
CREATE TYPE "PromotionType" AS ENUM ('PERCENT_OFF', 'FIXED_AMOUNT_OFF', 'SITE_WIDE');

-- CreateEnum
CREATE TYPE "BannerLanguage" AS ENUM ('VI', 'EN');

-- CreateEnum
CREATE TYPE "PayoutStatus" AS ENUM ('PENDING', 'COMPLETED', 'REJECTED', 'TRANSFER_FAILED');

-- CreateEnum
CREATE TYPE "FinancialTxnType" AS ENUM ('ORDER_PAYMENT', 'PAYOUT', 'REFUND', 'FEE', 'OTHER');

-- CreateEnum
CREATE TYPE "ReportFormat" AS ENUM ('EXCEL', 'CSV');

-- CreateEnum
CREATE TYPE "ReportJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "StaffAccountStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "StaffPermissionChangeStatus" AS ENUM ('PENDING', 'APPLIED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "AdminAuditOutcome" AS ENUM ('SUCCESS', 'FAILURE');

-- CreateEnum
CREATE TYPE "BackupType" AS ENUM ('FULL', 'PARTIAL');

-- CreateEnum
CREATE TYPE "BackupJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "DeletionRequestStatus" AS ENUM ('OPEN', 'REVIEWED', 'ESCALATED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "WalletTxDirection" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "WalletTxType" AS ENUM ('P2P', 'COMMISSION', 'WITHDRAWAL', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('PENDING', 'APPROVED', 'COMPLETED', 'REJECTED', 'PAY_FAILED');

-- CreateEnum
CREATE TYPE "CommissionCreditType" AS ENUM ('REFERRAL', 'DIFFERENTIAL', 'STREAK', 'GLOBAL_FUND', 'REFERRAL_CLAWBACK');

-- CreateEnum
CREATE TYPE "ReferralBonusStatus" AS ENUM ('CREDITED', 'CLAWED_BACK', 'SKIPPED');

-- CreateEnum
CREATE TYPE "CommissionCloseStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "GlobalFundTier" AS ENUM ('DIRECTOR', 'PRESIDENT', 'CROWN');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "fullName" TEXT,
    "avatarUrl" TEXT,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "sessionVersion" INTEGER NOT NULL DEFAULT 0,
    "phone" TEXT,
    "addressHouseDetail" TEXT,
    "anonymizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Credential" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Credential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserRole" (
    "userId" UUID NOT NULL,
    "roleId" UUID NOT NULL,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserRole_pkey" PRIMARY KEY ("userId","roleId")
);

-- CreateTable
CREATE TABLE "RefreshToken" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "action" "AuditAction" NOT NULL,
    "actorId" UUID,
    "targetUserId" UUID NOT NULL,
    "outcome" "AuditOutcome" NOT NULL,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Shop" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "nameNormalized" TEXT NOT NULL,
    "taxId" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL,
    "documentUrl" TEXT NOT NULL,
    "documentMime" TEXT,
    "status" "ShopStatus" NOT NULL DEFAULT 'PENDING',
    "rejectionReason" TEXT,
    "violationFlag" BOOLEAN NOT NULL DEFAULT false,
    "isSuspended" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),

    CONSTRAINT "Shop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminReviewTicket" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "type" "ReviewTicketType" NOT NULL,
    "status" "ReviewTicketStatus" NOT NULL DEFAULT 'OPEN',
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "lastReminderAt" TIMESTAMP(3),

    CONSTRAINT "AdminReviewTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopAuditLog" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "action" "ShopAuditAction" NOT NULL,
    "actorId" UUID NOT NULL,
    "priorStatus" "ShopStatus",
    "newStatus" "ShopStatus" NOT NULL,
    "reason" TEXT,
    "outcome" "AuditOutcome" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShopAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Category" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "parentId" UUID,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "sku" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "brand" TEXT,
    "categoryId" UUID NOT NULL,
    "price" DECIMAL(18,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'TWD',
    "stock" INTEGER NOT NULL DEFAULT 0,
    "images" JSONB NOT NULL,
    "attributes" JSONB NOT NULL,
    "status" "ProductStatus" NOT NULL DEFAULT 'PENDING',
    "rejectionReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductAuditLog" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "action" "ProductAuditAction" NOT NULL,
    "actorId" UUID NOT NULL,
    "priorStatus" "ProductStatus",
    "newStatus" "ProductStatus",
    "sensitiveFieldsChanged" JSONB,
    "reason" TEXT,
    "outcome" "AuditOutcome" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Warehouse" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "address" TEXT,
    "mapUrl" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Warehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductVariant" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "availableStock" INTEGER NOT NULL DEFAULT 0,
    "reservedStock" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventorySlip" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "warehouseId" UUID,
    "warehouseCode" TEXT,
    "type" "InventorySlipType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" "InventorySlipStatus" NOT NULL DEFAULT 'PENDING',
    "locationNote" TEXT,
    "createdBy" UUID NOT NULL,
    "approvedBy" UUID,
    "rejectedBy" UUID,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventorySlip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockLedgerEntry" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "slipId" UUID NOT NULL,
    "type" "InventorySlipType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "quantityBefore" INTEGER NOT NULL,
    "quantityAfter" INTEGER NOT NULL,
    "actorId" UUID NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "status" "OrderStatus" NOT NULL,
    "paymentStatus" "OrderPaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "merchandiseSubtotal" DECIMAL(18,2) NOT NULL,
    "shippingFee" DECIMAL(18,2) NOT NULL,
    "totalAmount" DECIMAL(18,2) NOT NULL,
    "shippingQuoteId" TEXT,
    "paymentTransactionRef" TEXT,
    "shippingAddressJson" JSONB NOT NULL,
    "deliveredAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderLine" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL(18,2) NOT NULL,
    "lineTotal" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "OrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderCancellation" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "actorId" UUID NOT NULL,
    "actorRole" "CancelActorRole" NOT NULL,
    "cancelledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "refundCalled" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "OrderCancellation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RmaRequest" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "status" "RmaStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT NOT NULL,
    "evidenceUrls" TEXT[],
    "bankAccountInfo" JSONB NOT NULL,
    "rejectionReason" TEXT,
    "refundTransactionRef" TEXT,
    "refundError" TEXT,
    "decidedBy" UUID,
    "decidedAt" TIMESTAMP(3),
    "restockSlipId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RmaRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PendingSellerRevenue" (
    "shopId" UUID NOT NULL,
    "accruedAmount" DECIMAL(18,2) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PendingSellerRevenue_pkey" PRIMARY KEY ("shopId")
);

-- CreateTable
CREATE TABLE "SellerRevenueEntry" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "merchandiseSubtotal" DECIMAL(18,2) NOT NULL,
    "shippingFee" DECIMAL(18,2) NOT NULL,
    "accruedAmount" DECIMAL(18,2) NOT NULL,
    "accruedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SellerRevenueEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Promotion" (
    "id" UUID NOT NULL,
    "shopId" UUID,
    "scope" "PromotionScope" NOT NULL,
    "name" TEXT NOT NULL,
    "type" "PromotionType" NOT NULL,
    "discountLevel" DECIMAL(18,4) NOT NULL,
    "budget" DECIMAL(18,2) NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "status" "PromotionStatus" NOT NULL DEFAULT 'PENDING',
    "rejectionReason" TEXT,
    "createdBy" UUID NOT NULL,
    "approvedBy" UUID,
    "rejectedBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Promotion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromotionSku" (
    "id" UUID NOT NULL,
    "promotionId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "sku" TEXT NOT NULL,

    CONSTRAINT "PromotionSku_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BannerContent" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "language" "BannerLanguage" NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "publishedBy" UUID NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BannerContent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaResourceFolder" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaResourceFolder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaResourceFile" (
    "id" UUID NOT NULL,
    "folderId" UUID NOT NULL,
    "fileName" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "mimeType" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaResourceFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayoutSlip" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "grossRevenue" DECIMAL(18,2) NOT NULL,
    "platformFees" DECIMAL(18,2) NOT NULL,
    "shippingDeduction" DECIMAL(18,2) NOT NULL,
    "netAmount" DECIMAL(18,2) NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'PENDING',
    "transferReference" TEXT,
    "transferAttemptedAt" TIMESTAMP(3),
    "createdBy" UUID NOT NULL,
    "approvedBy" UUID,
    "rejectedBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayoutSlip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayoutLine" (
    "id" UUID NOT NULL,
    "payoutSlipId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "revenueAmount" DECIMAL(18,2) NOT NULL,
    "feeAmount" DECIMAL(18,2) NOT NULL,
    "shippingAmount" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "PayoutLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceConfigLive" (
    "id" UUID NOT NULL,
    "commissionPercent" DECIMAL(5,4) NOT NULL,
    "gatewayName" TEXT NOT NULL,
    "apiKeyEncrypted" JSONB NOT NULL,
    "secretKeyEncrypted" JSONB NOT NULL,
    "packagingFeeDefault" DECIMAL(18,2),
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedBy" UUID,

    CONSTRAINT "FinanceConfigLive_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceConfigPending" (
    "id" UUID NOT NULL,
    "commissionPercent" DECIMAL(5,4) NOT NULL,
    "gatewayName" TEXT NOT NULL,
    "apiKeyEncrypted" JSONB NOT NULL,
    "secretKeyEncrypted" JSONB NOT NULL,
    "packagingFeeDefault" DECIMAL(18,2),
    "submittedBy" UUID NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceConfigPending_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionOverride" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "commissionPercent" DECIMAL(5,4) NOT NULL,
    "updatedBy" UUID NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommissionOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialTransaction" (
    "id" UUID NOT NULL,
    "type" "FinancialTxnType" NOT NULL,
    "buyerId" UUID,
    "shopId" UUID,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "referenceType" TEXT,
    "referenceId" UUID,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "description" TEXT,

    CONSTRAINT "FinancialTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportExportJob" (
    "id" UUID NOT NULL,
    "requestedBy" UUID NOT NULL,
    "roleScope" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "format" "ReportFormat" NOT NULL,
    "status" "ReportJobStatus" NOT NULL DEFAULT 'QUEUED',
    "downloadUrl" TEXT,
    "expiresAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportExportJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffAccount" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "personnelInfo" JSONB NOT NULL,
    "status" "StaffAccountStatus" NOT NULL DEFAULT 'PENDING',
    "createdBy" UUID NOT NULL,
    "approvedBy" UUID,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffPermission" (
    "id" UUID NOT NULL,
    "staffAccountId" UUID NOT NULL,
    "permissionCode" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "grantedBy" UUID NOT NULL,

    CONSTRAINT "StaffPermission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffPermissionChange" (
    "id" UUID NOT NULL,
    "staffAccountId" UUID NOT NULL,
    "proposedPermissions" TEXT[],
    "proposedPersonnelInfo" JSONB,
    "status" "StaffPermissionChangeStatus" NOT NULL DEFAULT 'PENDING',
    "submittedBy" UUID NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedBy" UUID,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "StaffPermissionChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLogEvent" (
    "id" UUID NOT NULL,
    "actorId" UUID,
    "actorName" TEXT,
    "action" TEXT NOT NULL,
    "ip" TEXT NOT NULL,
    "oldData" JSONB,
    "newData" JSONB,
    "outcome" "AdminAuditOutcome",
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLogEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BackupJob" (
    "id" UUID NOT NULL,
    "backupType" "BackupType" NOT NULL,
    "status" "BackupJobStatus" NOT NULL DEFAULT 'QUEUED',
    "progressPercent" INTEGER NOT NULL DEFAULT 0,
    "startedBy" UUID NOT NULL,
    "artifactPath" TEXT,
    "downloadUrl" TEXT,
    "expiresAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BackupJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PersonalDataDeletionRequest" (
    "id" UUID NOT NULL,
    "subjectUserId" UUID NOT NULL,
    "status" "DeletionRequestStatus" NOT NULL DEFAULT 'OPEN',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedBy" UUID,
    "reviewedAt" TIMESTAMP(3),
    "executedBy" UUID,
    "executedAt" TIMESTAMP(3),
    "notes" TEXT,

    CONSTRAINT "PersonalDataDeletionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MlmProfile" (
    "userId" UUID NOT NULL,
    "referrerId" UUID,
    "affiliateCode" TEXT NOT NULL,
    "rank" INTEGER NOT NULL DEFAULT 1,
    "registeredViaReferrerAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MlmProfile_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "MlmEdge" (
    "ancestorId" UUID NOT NULL,
    "descendantId" UUID NOT NULL,
    "depth" INTEGER NOT NULL,

    CONSTRAINT "MlmEdge_pkey" PRIMARY KEY ("ancestorId","descendantId")
);

-- CreateTable
CREATE TABLE "AffiliateAttribution" (
    "id" UUID NOT NULL,
    "referrerId" UUID NOT NULL,
    "referredUserId" UUID NOT NULL,
    "attributedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AffiliateAttribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionRecord" (
    "id" UUID NOT NULL,
    "beneficiaryId" UUID NOT NULL,
    "sourceUserId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "percentApplied" DECIMAL(5,4),
    "walletTxId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Wallet" (
    "userId" UUID NOT NULL,
    "availableBalance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "frozenBalance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'VND',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "WalletSecurity" (
    "userId" UUID NOT NULL,
    "pinHash" TEXT,
    "pinSetAt" TIMESTAMP(3),
    "failedPinAttempts" INTEGER NOT NULL DEFAULT 0,
    "pinLockedUntil" TIMESTAMP(3),

    CONSTRAINT "WalletSecurity_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "WalletTransaction" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "direction" "WalletTxDirection" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "balanceAfter" DECIMAL(18,2),
    "type" "WalletTxType" NOT NULL,
    "transferGroupId" UUID,
    "referenceType" TEXT,
    "referenceId" UUID,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WithdrawalRequest" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "bankAccountName" TEXT NOT NULL,
    "bankAccountNumber" TEXT NOT NULL,
    "bankCode" TEXT NOT NULL,
    "status" "WithdrawalStatus" NOT NULL DEFAULT 'PENDING',
    "approvedBy" UUID,
    "paidAt" TIMESTAMP(3),
    "transferReference" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WithdrawalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RankCommissionConfig" (
    "id" UUID NOT NULL,
    "rank" INTEGER NOT NULL,
    "percent" DECIMAL(5,4) NOT NULL,
    "globalTitle" "GlobalFundTier",
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" UUID,

    CONSTRAINT "RankCommissionConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionCredit" (
    "id" UUID NOT NULL,
    "type" "CommissionCreditType" NOT NULL,
    "userId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'VND',
    "orderId" UUID,
    "periodKey" TEXT,
    "pathKey" TEXT,
    "fundTier" "GlobalFundTier",
    "percentApplied" DECIMAL(5,4),
    "baseAmount" DECIMAL(18,2),
    "walletTxId" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionCredit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralBonusState" (
    "orderId" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "uplineId" UUID,
    "merchandiseSubtotal" DECIMAL(18,2) NOT NULL,
    "percent" DECIMAL(5,4),
    "amount" DECIMAL(18,2),
    "status" "ReferralBonusStatus" NOT NULL,
    "creditId" UUID,
    "clawbackId" UUID,
    "skipReason" TEXT,

    CONSTRAINT "ReferralBonusState_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "CommissionCloseRun" (
    "id" UUID NOT NULL,
    "periodKey" TEXT NOT NULL,
    "status" "CommissionCloseStatus" NOT NULL DEFAULT 'PENDING',
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "companyGmv" DECIMAL(18,2),
    "errorMessage" TEXT,
    "statsJson" JSONB,

    CONSTRAINT "CommissionCloseRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserCommissionStreak" (
    "userId" UUID NOT NULL,
    "consecutiveMonths" INTEGER NOT NULL DEFAULT 0,
    "lastPeriodKey" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserCommissionStreak_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Credential_userId_key" ON "Credential"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Role_code_key" ON "Role"("code");

-- CreateIndex
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

-- CreateIndex
CREATE INDEX "RefreshToken_tokenHash_idx" ON "RefreshToken"("tokenHash");

-- CreateIndex
CREATE INDEX "AuditLog_targetUserId_idx" ON "AuditLog"("targetUserId");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Shop_nameNormalized_key" ON "Shop"("nameNormalized");

-- CreateIndex
CREATE INDEX "Shop_ownerId_idx" ON "Shop"("ownerId");

-- CreateIndex
CREATE INDEX "Shop_status_idx" ON "Shop"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Shop_countryCode_taxId_key" ON "Shop"("countryCode", "taxId");

-- CreateIndex
CREATE INDEX "AdminReviewTicket_status_type_idx" ON "AdminReviewTicket"("status", "type");

-- CreateIndex
CREATE INDEX "AdminReviewTicket_shopId_idx" ON "AdminReviewTicket"("shopId");

-- CreateIndex
CREATE INDEX "ShopAuditLog_shopId_idx" ON "ShopAuditLog"("shopId");

-- CreateIndex
CREATE INDEX "ShopAuditLog_createdAt_idx" ON "ShopAuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Category_slug_key" ON "Category"("slug");

-- CreateIndex
CREATE INDEX "Product_shopId_status_idx" ON "Product"("shopId", "status");

-- CreateIndex
CREATE INDEX "Product_categoryId_idx" ON "Product"("categoryId");

-- CreateIndex
CREATE INDEX "Product_status_idx" ON "Product"("status");

-- CreateIndex
CREATE INDEX "ProductAuditLog_productId_idx" ON "ProductAuditLog"("productId");

-- CreateIndex
CREATE INDEX "ProductAuditLog_createdAt_idx" ON "ProductAuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_shopId_code_key" ON "Warehouse"("shopId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_sku_key" ON "ProductVariant"("sku");

-- CreateIndex
CREATE INDEX "InventorySlip_shopId_status_createdAt_idx" ON "InventorySlip"("shopId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "InventorySlip_variantId_status_idx" ON "InventorySlip"("variantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "StockLedgerEntry_slipId_key" ON "StockLedgerEntry"("slipId");

-- CreateIndex
CREATE INDEX "StockLedgerEntry_variantId_recordedAt_idx" ON "StockLedgerEntry"("variantId", "recordedAt");

-- CreateIndex
CREATE INDEX "Order_buyerId_createdAt_idx" ON "Order"("buyerId", "createdAt");

-- CreateIndex
CREATE INDEX "Order_shopId_status_idx" ON "Order"("shopId", "status");

-- CreateIndex
CREATE INDEX "Order_status_createdAt_idx" ON "Order"("status", "createdAt");

-- CreateIndex
CREATE INDEX "OrderLine_orderId_idx" ON "OrderLine"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderCancellation_orderId_key" ON "OrderCancellation"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "RmaRequest_orderId_key" ON "RmaRequest"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "SellerRevenueEntry_orderId_key" ON "SellerRevenueEntry"("orderId");

-- CreateIndex
CREATE INDEX "SellerRevenueEntry_shopId_accruedAt_idx" ON "SellerRevenueEntry"("shopId", "accruedAt");

-- CreateIndex
CREATE INDEX "Promotion_shopId_status_idx" ON "Promotion"("shopId", "status");

-- CreateIndex
CREATE INDEX "Promotion_status_startAt_endAt_idx" ON "Promotion"("status", "startAt", "endAt");

-- CreateIndex
CREATE INDEX "PromotionSku_promotionId_idx" ON "PromotionSku"("promotionId");

-- CreateIndex
CREATE INDEX "PromotionSku_variantId_idx" ON "PromotionSku"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "PromotionSku_promotionId_variantId_key" ON "PromotionSku"("promotionId", "variantId");

-- CreateIndex
CREATE INDEX "BannerContent_language_active_sortOrder_idx" ON "BannerContent"("language", "active", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "MediaResourceFolder_slug_key" ON "MediaResourceFolder"("slug");

-- CreateIndex
CREATE INDEX "MediaResourceFile_folderId_idx" ON "MediaResourceFile"("folderId");

-- CreateIndex
CREATE INDEX "PayoutSlip_shopId_startDate_endDate_idx" ON "PayoutSlip"("shopId", "startDate", "endDate");

-- CreateIndex
CREATE INDEX "PayoutSlip_status_createdAt_idx" ON "PayoutSlip"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PayoutLine_orderId_idx" ON "PayoutLine"("orderId");

-- CreateIndex
CREATE INDEX "PayoutLine_payoutSlipId_idx" ON "PayoutLine"("payoutSlipId");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionOverride_userId_key" ON "CommissionOverride"("userId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_buyerId_occurredAt_idx" ON "FinancialTransaction"("buyerId", "occurredAt");

-- CreateIndex
CREATE INDEX "FinancialTransaction_shopId_occurredAt_idx" ON "FinancialTransaction"("shopId", "occurredAt");

-- CreateIndex
CREATE INDEX "ReportExportJob_requestedBy_createdAt_idx" ON "ReportExportJob"("requestedBy", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StaffAccount_userId_key" ON "StaffAccount"("userId");

-- CreateIndex
CREATE INDEX "StaffAccount_status_createdAt_idx" ON "StaffAccount"("status", "createdAt");

-- CreateIndex
CREATE INDEX "StaffPermission_staffAccountId_idx" ON "StaffPermission"("staffAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "StaffPermission_staffAccountId_permissionCode_key" ON "StaffPermission"("staffAccountId", "permissionCode");

-- CreateIndex
CREATE INDEX "StaffPermissionChange_staffAccountId_status_idx" ON "StaffPermissionChange"("staffAccountId", "status");

-- CreateIndex
CREATE INDEX "AuditLogEvent_occurredAt_idx" ON "AuditLogEvent"("occurredAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLogEvent_action_occurredAt_idx" ON "AuditLogEvent"("action", "occurredAt");

-- CreateIndex
CREATE INDEX "AuditLogEvent_actorName_idx" ON "AuditLogEvent"("actorName");

-- CreateIndex
CREATE INDEX "BackupJob_status_createdAt_idx" ON "BackupJob"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PersonalDataDeletionRequest_subjectUserId_status_idx" ON "PersonalDataDeletionRequest"("subjectUserId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "MlmProfile_affiliateCode_key" ON "MlmProfile"("affiliateCode");

-- CreateIndex
CREATE INDEX "MlmProfile_referrerId_idx" ON "MlmProfile"("referrerId");

-- CreateIndex
CREATE INDEX "MlmEdge_ancestorId_depth_idx" ON "MlmEdge"("ancestorId", "depth");

-- CreateIndex
CREATE UNIQUE INDEX "AffiliateAttribution_referredUserId_key" ON "AffiliateAttribution"("referredUserId");

-- CreateIndex
CREATE INDEX "AffiliateAttribution_referrerId_idx" ON "AffiliateAttribution"("referrerId");

-- CreateIndex
CREATE INDEX "CommissionRecord_beneficiaryId_createdAt_idx" ON "CommissionRecord"("beneficiaryId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WalletTransaction_idempotencyKey_key" ON "WalletTransaction"("idempotencyKey");

-- CreateIndex
CREATE INDEX "WalletTransaction_userId_createdAt_idx" ON "WalletTransaction"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "WalletTransaction_transferGroupId_idx" ON "WalletTransaction"("transferGroupId");

-- CreateIndex
CREATE INDEX "WithdrawalRequest_userId_status_idx" ON "WithdrawalRequest"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RankCommissionConfig_rank_key" ON "RankCommissionConfig"("rank");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionCredit_idempotencyKey_key" ON "CommissionCredit"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CommissionCredit_userId_createdAt_idx" ON "CommissionCredit"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "CommissionCredit_orderId_idx" ON "CommissionCredit"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionCloseRun_periodKey_key" ON "CommissionCloseRun"("periodKey");

-- AddForeignKey
ALTER TABLE "Credential" ADD CONSTRAINT "Credential_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shop" ADD CONSTRAINT "Shop_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminReviewTicket" ADD CONSTRAINT "AdminReviewTicket_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopAuditLog" ADD CONSTRAINT "ShopAuditLog_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAuditLog" ADD CONSTRAINT "ProductAuditLog_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Warehouse" ADD CONSTRAINT "Warehouse_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventorySlip" ADD CONSTRAINT "InventorySlip_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventorySlip" ADD CONSTRAINT "InventorySlip_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventorySlip" ADD CONSTRAINT "InventorySlip_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLedgerEntry" ADD CONSTRAINT "StockLedgerEntry_slipId_fkey" FOREIGN KEY ("slipId") REFERENCES "InventorySlip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLedgerEntry" ADD CONSTRAINT "StockLedgerEntry_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderLine" ADD CONSTRAINT "OrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderCancellation" ADD CONSTRAINT "OrderCancellation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RmaRequest" ADD CONSTRAINT "RmaRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerRevenueEntry" ADD CONSTRAINT "SellerRevenueEntry_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionSku" ADD CONSTRAINT "PromotionSku_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "Promotion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaResourceFile" ADD CONSTRAINT "MediaResourceFile_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "MediaResourceFolder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayoutLine" ADD CONSTRAINT "PayoutLine_payoutSlipId_fkey" FOREIGN KEY ("payoutSlipId") REFERENCES "PayoutSlip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffAccount" ADD CONSTRAINT "StaffAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffPermission" ADD CONSTRAINT "StaffPermission_staffAccountId_fkey" FOREIGN KEY ("staffAccountId") REFERENCES "StaffAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffPermissionChange" ADD CONSTRAINT "StaffPermissionChange_staffAccountId_fkey" FOREIGN KEY ("staffAccountId") REFERENCES "StaffAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonalDataDeletionRequest" ADD CONSTRAINT "PersonalDataDeletionRequest_subjectUserId_fkey" FOREIGN KEY ("subjectUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MlmProfile" ADD CONSTRAINT "MlmProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletSecurity" ADD CONSTRAINT "WalletSecurity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
