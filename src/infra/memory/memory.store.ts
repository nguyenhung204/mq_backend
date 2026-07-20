export type UserStatus = 'ACTIVE' | 'LOCKED' | 'DELETED';

export type AuditAction =
  | 'USER_REGISTERED'
  | 'USER_LOCKED'
  | 'USER_UNLOCKED'
  | 'USER_DELETED'
  | 'PROFILE_UPDATED'
  | 'EMAIL_CHANGED'
  | 'PASSWORD_CHANGED';

export type AuditOutcome = 'SUCCESS' | 'FAILURE';

export interface UserRecord {
  id: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  status: UserStatus;
  sessionVersion: number;
  phone: string | null;
  addressHouseDetail: string | null;
  anonymizedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CredentialRecord {
  id: string;
  userId: string;
  passwordHash: string;
  updatedAt: Date;
}

export interface RoleRecord {
  id: string;
  code: string;
  name: string;
}

export interface UserRoleRecord {
  userId: string;
  roleId: string;
  assignedAt: Date;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface AuditLogRecord {
  id: string;
  action: AuditAction;
  actorId: string | null;
  targetUserId: string;
  outcome: AuditOutcome;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
  createdAt: Date;
}

export interface OtpChallenge {
  purpose: 'REGISTER' | 'EMAIL_CHANGE' | 'PASSWORD_RESET';
  email: string;
  codeHash: string;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  expiresAt: Date;
}

export type MailJobType =
  | 'OTP_REGISTER'
  | 'OTP_EMAIL_CHANGE'
  | 'OTP_PASSWORD_RESET'
  | 'OTP_WALLET_PIN'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_UNLOCKED'
  | 'ACCOUNT_DELETED'
  | 'INVENTORY_SLIP_APPROVED'
  | 'INVENTORY_SLIP_REJECTED'
  | 'SHOP_APPLICATION_NEW'
  | 'SHOP_APPROVED'
  | 'SHOP_REJECTED'
  | 'SHOP_VIOLATION';

export interface MailJob {
  type: MailJobType;
  to: string;
  payload: Record<string, unknown>;
}

/** Domain notification outbox row (hub → mail / in-app / SSE). */
export type NotificationOutboxStatus = 'PENDING' | 'PROCESSING' | 'DONE' | 'FAILED';

export interface NotificationOutboxRecord {
  id: string;
  event: string;
  payload: Record<string, unknown>;
  audience: 'admin' | 'user';
  userId: string | null;
  channels: { mail: boolean; inApp: boolean; realtime: boolean };
  status: NotificationOutboxStatus;
  error: string | null;
  attempts: number;
  createdAt: Date;
  processedAt: Date | null;
}

export interface InAppNotificationRecord {
  id: string;
  userId: string;
  outboxId?: string | null;
  event: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
  readAt: Date | null;
  createdAt: Date;
}

export type ShopStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type ReviewTicketType = 'NEW_APPLICATION' | 'VIOLATION';
export type ReviewTicketStatus = 'OPEN' | 'CLOSED';
export type ShopAuditAction =
  | 'APPLIED'
  | 'RESUBMITTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'VIOLATION_LOCKED';

export interface ShopRecord {
  id: string;
  ownerId: string;
  name: string;
  nameNormalized: string;
  taxId: string;
  countryCode: string;
  documentUrl: string;
  documentMime: string | null;
  status: ShopStatus;
  rejectionReason: string | null;
  violationFlag: boolean;
  isSuspended: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  approvedAt: Date | null;
  rejectedAt: Date | null;
}

export interface AdminReviewTicketRecord {
  id: string;
  shopId: string;
  type: ReviewTicketType;
  status: ReviewTicketStatus;
  openedAt: Date;
  closedAt: Date | null;
  lastReminderAt: Date | null;
}

export interface ShopAuditLogRecord {
  id: string;
  shopId: string;
  action: ShopAuditAction;
  actorId: string;
  priorStatus: ShopStatus | null;
  newStatus: ShopStatus;
  reason: string | null;
  outcome: 'SUCCESS' | 'FAILURE';
  createdAt: Date;
}

export type ProductStatus = 'PENDING' | 'ACTIVE' | 'REJECTED' | 'HIDDEN';
export type ProductAuditAction =
  | 'CREATED'
  | 'UPDATED'
  | 'SELLER_HIDDEN'
  | 'RESUBMITTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'ADMIN_HIDDEN';

export interface CategoryRecord {
  id: string;
  name: string;
  nameVi: string | null;
  slug: string;
  parentId: string | null;
}

export interface ProductRecord {
  id: string;
  shopId: string;
  sku: string | null;
  title: string;
  description: string;
  brand: string | null;
  categoryId: string;
  price: number;
  currency: string;
  stock: number;
  images: string[];
  attributes: Record<string, unknown>;
  status: ProductStatus;
  rejectionReason: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductAuditLogRecord {
  id: string;
  productId: string;
  action: ProductAuditAction;
  actorId: string;
  priorStatus: ProductStatus | null;
  newStatus: ProductStatus | null;
  sensitiveFieldsChanged: string[] | null;
  reason: string | null;
  outcome: 'SUCCESS' | 'FAILURE';
  createdAt: Date;
}

export type InventorySlipType = 'IN' | 'ADJUST_IN' | 'ADJUST_OUT';
export type InventorySlipStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface WarehouseRecord {
  id: string;
  shopId: string;
  code: string;
  address: string | null;
  mapUrl: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductVariantRecord {
  id: string;
  shopId: string;
  sku: string;
  availableStock: number;
  reservedStock: number;
  version: number;
  /** Checkout line price snapshot source (MVP). */
  unitPrice: number;
  /** Phần D: 加盟 package — checkout marks order.isEnrollmentOrder when any line has this. */
  isEnrollmentPackage: boolean;
}

export interface CartItemRecord {
  id: string;
  cartId: string;
  variantId: string;
  sku: string;
  shopId: string;
  quantity: number;
  selected: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CartRecord {
  id: string;
  buyerId: string;
  createdAt: Date;
  updatedAt: Date;
}

export type OrderStatus =
  | 'PENDING'
  | 'PAID'
  | 'PROCESSING'
  | 'SHIPPING'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'REFUND_APPROVED'
  | 'REFUNDED';

export type OrderPaymentStatus = 'UNPAID' | 'PAID' | 'REFUNDED';

export type RmaStatus = 'PENDING' | 'REJECTED' | 'REFUND_APPROVED' | 'REFUNDED';

export interface OrderRecord {
  id: string;
  shopId: string;
  buyerId: string;
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  merchandiseSubtotal: number;
  shippingFee: number;
  /** Applied ACTIVE promo discount (006 → checkout). */
  promotionDiscount: number;
  promotionId: string | null;
  totalAmount: number;
  shippingQuoteId: string | null;
  paymentTransactionRef: string | null;
  shippingAddress: { line1: string; city: string; country: string };
  /**
   * Phần D: 加盟/gia nhập. Set at checkout when cart contains an enrollment package SKU.
   */
  isEnrollmentOrder: boolean | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Buyer saved shipping addresses (address book). */
export interface BuyerAddressRecord {
  id: string;
  buyerId: string;
  label: string | null;
  line1: string;
  city: string;
  country: string;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderLineRecord {
  id: string;
  orderId: string;
  variantId: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface OrderCancellationRecord {
  id: string;
  orderId: string;
  reason: string;
  actorId: string;
  actorRole: 'BUYER' | 'SELLER' | 'ADMIN';
  cancelledAt: Date;
  refundCalled: boolean;
}

export interface RmaRequestRecord {
  id: string;
  orderId: string;
  buyerId: string;
  status: RmaStatus;
  reason: string;
  evidenceUrls: string[];
  bankAccountInfo: Record<string, unknown>;
  rejectionReason: string | null;
  refundTransactionRef: string | null;
  refundError: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  restockSlipId: string | null;
  createdAt: Date;
}

export interface PendingSellerRevenueRecord {
  shopId: string;
  accruedAmount: number;
  updatedAt: Date;
}

export interface SellerRevenueEntryRecord {
  id: string;
  shopId: string;
  orderId: string;
  merchandiseSubtotal: number;
  shippingFee: number;
  accruedAmount: number;
  accruedAt: Date;
}

export interface OrderQueueJob {
  name: string;
  payload: Record<string, unknown>;
  createdAt: Date;
}

export type PromotionStatus = 'PENDING' | 'ACTIVE' | 'REJECTED';
export type PromotionScope = 'SHOP' | 'PLATFORM';
export type PromotionType = 'PERCENT_OFF' | 'FIXED_AMOUNT_OFF' | 'SITE_WIDE';
export type BannerLanguage = 'VI' | 'EN';

export interface PromotionRecord {
  id: string;
  shopId: string | null;
  scope: PromotionScope;
  name: string;
  type: PromotionType;
  discountLevel: number;
  budget: number;
  startAt: Date;
  endAt: Date;
  status: PromotionStatus;
  rejectionReason: string | null;
  createdBy: string;
  approvedBy: string | null;
  rejectedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PromotionSkuRecord {
  id: string;
  promotionId: string;
  variantId: string;
  sku: string;
}

export interface BannerContentRecord {
  id: string;
  title: string;
  url: string;
  language: BannerLanguage;
  imageUrl: string;
  sortOrder: number;
  active: boolean;
  publishedBy: string;
  publishedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface MediaResourceFolderRecord {
  id: string;
  slug: string;
  displayName: string;
  createdAt: Date;
}

export interface MediaResourceFileRecord {
  id: string;
  folderId: string;
  fileName: string;
  storagePath: string;
  sizeBytes: number;
  mimeType: string | null;
  bytes: Buffer;
  createdAt: Date;
}

export interface InventorySlipLineRecord {
  id: string;
  slipId: string;
  variantId: string;
  sku: string;
  quantity: number;
}

export interface InventorySlipRecord {
  id: string;
  shopId: string;
  /** First line — kept for single-SKU API/compat. */
  variantId: string;
  sku: string;
  warehouseId: string | null;
  warehouseCode: string | null;
  type: InventorySlipType;
  /** First line quantity (compat). Prefer `lines`. */
  quantity: number;
  status: InventorySlipStatus;
  locationNote: string | null;
  createdBy: string;
  approvedBy: string | null;
  rejectedBy: string | null;
  processedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  lines: InventorySlipLineRecord[];
}

export interface StockLedgerEntryRecord {
  id: string;
  shopId: string;
  variantId: string;
  slipId: string;
  slipLineId: string;
  type: InventorySlipType;
  quantity: number;
  quantityBefore: number;
  quantityAfter: number;
  actorId: string;
  recordedAt: Date;
}

/** Warehouse-to-warehouse move (Excel SYNC_INVENTORY). Stock is variant-level; transfer is audited. */
export interface InventoryTransferRecord {
  id: string;
  shopId: string;
  sku: string;
  variantId: string;
  quantity: number;
  fromWarehouseCode: string;
  toWarehouseCode: string;
  status: 'COMPLETED';
  createdBy: string;
  note: string | null;
  createdAt: Date;
}

/** Excel MANAGE_BANNED — keyword blocks product approve. */
export interface BannedCatalogRule {
  id: string;
  keyword: string;
  reason: string;
  active: boolean;
  createdBy: string;
  createdAt: Date;
}

export type PayoutStatus = 'PENDING' | 'COMPLETED' | 'REJECTED' | 'TRANSFER_FAILED';
export type FinancialTxnType =
  | 'ORDER_PAYMENT'
  | 'PAYOUT'
  | 'REFUND'
  | 'FEE'
  | 'OTHER';
export type ReportFormat = 'EXCEL' | 'CSV';
export type ReportJobStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export type StaffAccountStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED';
export type StaffPermissionChangeStatus = 'PENDING' | 'APPLIED' | 'DISCARDED';
export type AdminAuditOutcome = 'SUCCESS' | 'FAILURE';
export type BackupType = 'FULL' | 'PARTIAL';
export type BackupJobStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
export type DeletionRequestStatus = 'OPEN' | 'REVIEWED' | 'ESCALATED' | 'COMPLETED';

export interface StaffAccountRecord {
  id: string;
  userId: string;
  personnelInfo: Record<string, unknown>;
  status: StaffAccountStatus;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface StaffPermissionRecord {
  id: string;
  staffAccountId: string;
  permissionCode: string;
  grantedAt: Date;
  grantedBy: string;
}

export interface StaffPermissionChangeRecord {
  id: string;
  staffAccountId: string;
  proposedPermissions: string[];
  proposedPersonnelInfo: Record<string, unknown> | null;
  status: StaffPermissionChangeStatus;
  submittedBy: string;
  submittedAt: Date;
  resolvedBy: string | null;
  resolvedAt: Date | null;
}

export interface AdminAuditLogEventRecord {
  id: string;
  actorId: string | null;
  actorName: string | null;
  action: string;
  ip: string;
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
  outcome: AdminAuditOutcome | null;
  occurredAt: Date;
}

export interface BackupJobRecord {
  id: string;
  backupType: BackupType;
  status: BackupJobStatus;
  progressPercent: number;
  startedBy: string;
  artifactPath: string | null;
  downloadUrl: string | null;
  expiresAt: Date | null;
  errorMessage: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
}

export interface PersonalDataDeletionRequestRecord {
  id: string;
  subjectUserId: string;
  status: DeletionRequestStatus;
  requestedAt: Date;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  executedBy: string | null;
  executedAt: Date | null;
  notes: string | null;
}

export type WalletTxDirection = 'IN' | 'OUT';
export type WalletTxType = 'P2P' | 'COMMISSION' | 'WITHDRAWAL' | 'ADJUSTMENT';
export type WithdrawalStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'COMPLETED'
  | 'REJECTED'
  | 'PAY_FAILED';

export interface MlmProfileRecord {
  userId: string;
  referrerId: string | null;
  affiliateCode: string;
  rank: number;
  registeredViaReferrerAt: Date | null;
  createdAt: Date;
}

export interface MlmEdgeRecord {
  ancestorId: string;
  descendantId: string;
  depth: number;
}

export interface AffiliateAttributionRecord {
  id: string;
  referrerId: string;
  referredUserId: string;
  attributedAt: Date;
}

export interface CommissionRecord {
  id: string;
  beneficiaryId: string;
  sourceUserId: string;
  orderId: string;
  amount: number;
  percentApplied: number | null;
  walletTxId: string | null;
  createdAt: Date;
}

export interface WalletRecord {
  userId: string;
  availableBalance: number;
  frozenBalance: number;
  currency: string;
  updatedAt: Date;
}

export interface WalletSecurityRecord {
  userId: string;
  pinHash: string | null;
  pinSetAt: Date | null;
  failedPinAttempts: number;
  pinLockedUntil: Date | null;
}

export interface WalletTransactionRecord {
  id: string;
  userId: string;
  direction: WalletTxDirection;
  amount: number;
  balanceAfter: number | null;
  type: WalletTxType;
  transferGroupId: string | null;
  referenceType: string | null;
  referenceId: string | null;
  idempotencyKey: string | null;
  createdAt: Date;
}

export interface WithdrawalRequestRecord {
  id: string;
  userId: string;
  amount: number;
  bankAccountName: string;
  bankAccountNumber: string;
  bankCode: string;
  status: WithdrawalStatus;
  approvedBy: string | null;
  paidAt: Date | null;
  transferReference: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type CommissionCreditType =
  | 'REFERRAL'
  | 'DIFFERENTIAL'
  | 'STREAK'
  | 'GLOBAL_FUND'
  | 'REFERRAL_CLAWBACK';
export type ReferralBonusStatus = 'CREDITED' | 'CLAWED_BACK' | 'SKIPPED';
export type CommissionCloseStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
export type GlobalFundTier =
  | 'DIRECTOR'
  | 'PRESIDENT'
  | 'CROWN'
  | 'CROWN_1_STAR'
  | 'CROWN_2_STAR'
  | 'CROWN_3_STAR';

export interface RankCommissionConfigRecord {
  id: string;
  rank: number;
  /** Team differential % (Phần A–C). Alias kept as `percent` for API compat. */
  percent: number;
  /** Direct referral % (Phần D). */
  referralPercent: number;
  globalTitle: GlobalFundTier | null;
  active: boolean;
  updatedAt: Date;
  updatedBy: string | null;
}

export interface CommissionCreditRecord {
  id: string;
  type: CommissionCreditType;
  userId: string;
  amount: number;
  currency: string;
  orderId: string | null;
  periodKey: string | null;
  pathKey: string | null;
  fundTier: GlobalFundTier | null;
  percentApplied: number | null;
  baseAmount: number | null;
  walletTxId: string;
  idempotencyKey: string;
  createdAt: Date;
}

export interface ReferralBonusStateRecord {
  orderId: string;
  buyerId: string;
  uplineId: string | null;
  merchandiseSubtotal: number;
  percent: number | null;
  amount: number | null;
  status: ReferralBonusStatus;
  creditId: string | null;
  clawbackId: string | null;
  skipReason: string | null;
}

export interface CommissionCloseRunRecord {
  id: string;
  periodKey: string;
  status: CommissionCloseStatus;
  startedAt: Date | null;
  finishedAt: Date | null;
  companyGmv: number | null;
  errorMessage: string | null;
  statsJson: Record<string, unknown> | null;
}

export interface UserCommissionStreakRecord {
  userId: string;
  consecutiveMonths: number;
  lastPeriodKey: string | null;
  updatedAt: Date;
}

export interface DeliveredMerchandiseRecord {
  orderId: string;
  buyerId: string;
  merchandiseSubtotal: number;
  deliveredAt: Date;
  periodKey: string;
}

export interface EncryptedSecretBlob {
  ciphertext: string;
  iv: string;
  authTag: string;
}

export interface PayoutSlipRecord {
  id: string;
  shopId: string;
  startDate: Date;
  endDate: Date;
  grossRevenue: number;
  platformFees: number;
  shippingDeduction: number;
  netAmount: number;
  status: PayoutStatus;
  transferReference: string | null;
  transferAttemptedAt: Date | null;
  createdBy: string;
  approvedBy: string | null;
  rejectedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PayoutLineRecord {
  id: string;
  payoutSlipId: string;
  orderId: string;
  revenueAmount: number;
  feeAmount: number;
  shippingAmount: number;
}

export interface FinanceConfigLiveRecord {
  id: string;
  commissionPercent: number;
  gatewayName: string;
  apiKeyEncrypted: EncryptedSecretBlob;
  secretKeyEncrypted: EncryptedSecretBlob;
  packagingFeeDefault: number;
  appliedAt: Date;
  appliedBy: string | null;
}

export interface FinanceConfigPendingRecord {
  id: string;
  commissionPercent: number;
  gatewayName: string;
  apiKeyEncrypted: EncryptedSecretBlob;
  secretKeyEncrypted: EncryptedSecretBlob;
  packagingFeeDefault: number;
  submittedBy: string;
  submittedAt: Date;
}

export interface CommissionOverrideRecord {
  id: string;
  userId: string;
  commissionPercent: number;
  updatedBy: string;
  updatedAt: Date;
}

export interface FinancialTransactionRecord {
  id: string;
  type: FinancialTxnType;
  buyerId: string | null;
  shopId: string | null;
  amount: number;
  currency: string;
  referenceType: string | null;
  referenceId: string | null;
  occurredAt: Date;
  description: string | null;
}

export interface ReportExportJobRecord {
  id: string;
  requestedBy: string;
  roleScope: 'BUYER' | 'SELLER' | 'ADMIN';
  startDate: Date;
  endDate: Date;
  format: ReportFormat;
  status: ReportJobStatus;
  downloadUrl: string | null;
  expiresAt: Date | null;
  errorMessage: string | null;
  createdAt: Date;
  content: string | null;
}

export interface EligibleOrderRevenueRecord {
  orderId: string;
  shopId: string;
  revenueAmount: number;
  feeAmount: number;
  shippingAmount: number;
  deliveredAt: Date;
}

export class MemoryStore {
  users = new Map<string, UserRecord>();
  usersByEmail = new Map<string, string>();
  credentials = new Map<string, CredentialRecord>();
  roles = new Map<string, RoleRecord>();
  rolesByCode = new Map<string, string>();
  userRoles = new Set<string>(); // `${userId}:${roleId}`
  refreshTokens = new Map<string, RefreshTokenRecord>();
  audits: AuditLogRecord[] = [];
  otp = new Map<string, { expiresAt: Date } & Record<string, unknown>>();
  /** Generic Redis KV stand-in (refresh tokens, etc.) when REDIS_BACKEND=memory */
  kv = new Map<string, { value: string; expiresAt: number }>();
  /** Redis SET stand-in */
  sets = new Map<string, Set<string>>();
  mailJobs: MailJob[] = [];
  notificationOutbox: NotificationOutboxRecord[] = [];
  inAppNotifications: InAppNotificationRecord[] = [];
  events: Array<{ name: string; payload: unknown }> = [];
  rateLimits = new Map<string, { count: number; resetAt: number }>();
  shops = new Map<string, ShopRecord>();
  shopsByOwner = new Map<string, string>();
  reviewTickets = new Map<string, AdminReviewTicketRecord>();
  shopAudits: ShopAuditLogRecord[] = [];
  shopNotifyJobs: Array<{ type: string; payload: Record<string, unknown> }> = [];
  files = new Map<string, { mime: string; bytes: Buffer; size: number }>();
  categories = new Map<string, CategoryRecord>();
  products = new Map<string, ProductRecord>();
  productAudits: ProductAuditLogRecord[] = [];
  productNotifyJobs: Array<{ type: string; payload: Record<string, unknown> }> = [];
  listingCacheVersion = 0;
  warehouses = new Map<string, WarehouseRecord>();
  variants = new Map<string, ProductVariantRecord>();
  inventoryTransfers = new Map<string, InventoryTransferRecord>();
  bannedCatalogRules = new Map<string, BannedCatalogRule>();
  variantsBySku = new Map<string, string>();
  inventorySlips = new Map<string, InventorySlipRecord>();
  stockLedger: StockLedgerEntryRecord[] = [];
  inventoryNotifyJobs: Array<{ type: string; payload: Record<string, unknown> }> = [];
  inventoryAudits: Array<{
    action: string;
    slipId: string;
    actorId: string;
    metadata?: Record<string, unknown>;
    createdAt: Date;
  }> = [];
  variantLocks = new Map<string, boolean>();
  carts = new Map<string, CartRecord>();
  cartsByBuyer = new Map<string, string>();
  cartItems = new Map<string, CartItemRecord>();
  buyerAddresses = new Map<string, BuyerAddressRecord>();
  orders = new Map<string, OrderRecord>();
  orderLines = new Map<string, OrderLineRecord>();
  orderCancellations = new Map<string, OrderCancellationRecord>();
  rmaRequests = new Map<string, RmaRequestRecord>();
  pendingSellerRevenue = new Map<string, PendingSellerRevenueRecord>();
  sellerRevenueEntries = new Map<string, SellerRevenueEntryRecord>();
  orderAudits: Array<{
    action: string;
    orderId: string;
    actorId: string;
    metadata?: Record<string, unknown>;
    createdAt: Date;
  }> = [];
  orderQueueJobs: OrderQueueJob[] = [];
  orderNotifyJobs: Array<{ type: string; payload: Record<string, unknown> }> = [];
  domainEvents: Array<{ name: string; payload: Record<string, unknown> }> = [];
  promotions = new Map<string, PromotionRecord>();
  promotionSkus = new Map<string, PromotionSkuRecord>();
  banners = new Map<string, BannerContentRecord>();
  mediaFolders = new Map<string, MediaResourceFolderRecord>();
  mediaFiles = new Map<string, MediaResourceFileRecord>();
  marketingAudits: Array<{
    action: string;
    actorId: string;
    entityId: string;
    metadata?: Record<string, unknown>;
    createdAt: Date;
  }> = [];
  marketingNotifyJobs: Array<{ type: string; payload: Record<string, unknown> }> = [];
  /** In-memory Redis stand-in for mkt:banner:{lang} */
  marketingCache = new Map<string, string>();
  marketingCacheFailNext = false;
  payoutSlips = new Map<string, PayoutSlipRecord>();
  payoutLines = new Map<string, PayoutLineRecord>();
  financeConfigLive: FinanceConfigLiveRecord | null = null;
  financeConfigPending: FinanceConfigPendingRecord | null = null;
  commissionOverrides = new Map<string, CommissionOverrideRecord>();
  financialTransactions = new Map<string, FinancialTransactionRecord>();
  reportExportJobs = new Map<string, ReportExportJobRecord>();
  /** Eligible order revenue for payout (stub from 005). */
  eligibleOrderRevenue: EligibleOrderRevenueRecord[] = [];
  financeAudits: Array<{
    action: string;
    actorId: string;
    entityId: string;
    metadata?: Record<string, unknown>;
    createdAt: Date;
  }> = [];
  financeQueueJobs: Array<{ name: string; payload: Record<string, unknown>; createdAt: Date }> =
    [];
  gatewayTransferFailNext = false;
  shopsPayoutDestination = new Map<string, boolean>();
  staffAccounts = new Map<string, StaffAccountRecord>();
  staffPermissions = new Map<string, StaffPermissionRecord>();
  staffPermissionChanges = new Map<string, StaffPermissionChangeRecord>();
  adminAuditEvents: AdminAuditLogEventRecord[] = [];
  backupJobs = new Map<string, BackupJobRecord>();
  deletionRequests = new Map<string, PersonalDataDeletionRequestRecord>();
  adminAudits: Array<{
    action: string;
    actorId: string;
    entityId: string;
    metadata?: Record<string, unknown>;
    createdAt: Date;
  }> = [];
  backupQueueJobs: Array<{ name: string; payload: Record<string, unknown>; createdAt: Date }> =
    [];
  backupFailNext = false;
  anonymizeFailNext = false;
  mlmProfiles = new Map<string, MlmProfileRecord>();
  mlmEdges = new Map<string, MlmEdgeRecord>(); // key: ancestorId:descendantId
  affiliateAttributions = new Map<string, AffiliateAttributionRecord>();
  commissionRecords = new Map<string, CommissionRecord>();
  wallets = new Map<string, WalletRecord>();
  walletSecurity = new Map<string, WalletSecurityRecord>();
  walletTransactions = new Map<string, WalletTransactionRecord>();
  walletTxByIdempotency = new Map<string, string>();
  withdrawalRequests = new Map<string, WithdrawalRequestRecord>();
  walletAudits: Array<{
    action: string;
    actorId: string;
    entityId: string;
    metadata?: Record<string, unknown>;
    createdAt: Date;
  }> = [];
  pinOtps = new Map<string, { code: string; expiresAt: Date; attempts: number }>();
  walletPayoutFailNext = false;
  walletLocks = new Set<string>();
  rankCommissionConfigs = new Map<number, RankCommissionConfigRecord>();
  commissionCredits = new Map<string, CommissionCreditRecord>();
  commissionCreditsByIdempotency = new Map<string, string>();
  referralBonusStates = new Map<string, ReferralBonusStateRecord>();
  commissionCloseRuns = new Map<string, CommissionCloseRunRecord>();
  userCommissionStreaks = new Map<string, UserCommissionStreakRecord>();
  deliveredMerchandise: DeliveredMerchandiseRecord[] = [];
  commissionAudits: Array<{
    action: string;
    actorId: string;
    entityId: string;
    metadata?: Record<string, unknown>;
    createdAt: Date;
  }> = [];
  commissionQueueJobs: Array<{ name: string; payload: Record<string, unknown>; createdAt: Date }> =
    [];

  reset(): void {
    this.users.clear();
    this.usersByEmail.clear();
    this.credentials.clear();
    this.roles.clear();
    this.rolesByCode.clear();
    this.userRoles.clear();
    this.refreshTokens.clear();
    this.audits = [];
    this.otp.clear();
    this.kv.clear();
    this.sets.clear();
    this.mailJobs = [];
    this.notificationOutbox = [];
    this.inAppNotifications = [];
    this.events = [];
    this.rateLimits.clear();
    this.shops.clear();
    this.shopsByOwner.clear();
    this.reviewTickets.clear();
    this.shopAudits = [];
    this.shopNotifyJobs = [];
    this.files.clear();
    this.categories.clear();
    this.products.clear();
    this.productAudits = [];
    this.productNotifyJobs = [];
    this.listingCacheVersion = 0;
    this.warehouses.clear();
    this.variants.clear();
    this.inventoryTransfers.clear();
    this.bannedCatalogRules.clear();
    this.variantsBySku.clear();
    this.inventorySlips.clear();
    this.stockLedger = [];
    this.inventoryNotifyJobs = [];
    this.inventoryAudits = [];
    this.variantLocks.clear();
    this.carts.clear();
    this.cartsByBuyer.clear();
    this.cartItems.clear();
    this.buyerAddresses.clear();
    this.orders.clear();
    this.orderLines.clear();
    this.orderCancellations.clear();
    this.rmaRequests.clear();
    this.pendingSellerRevenue.clear();
    this.sellerRevenueEntries.clear();
    this.orderAudits = [];
    this.orderQueueJobs = [];
    this.orderNotifyJobs = [];
    this.domainEvents = [];
    this.promotions.clear();
    this.promotionSkus.clear();
    this.banners.clear();
    this.mediaFolders.clear();
    this.mediaFiles.clear();
    this.marketingAudits = [];
    this.marketingNotifyJobs = [];
    this.marketingCache.clear();
    this.marketingCacheFailNext = false;
    this.payoutSlips.clear();
    this.payoutLines.clear();
    this.financeConfigLive = null;
    this.financeConfigPending = null;
    this.commissionOverrides.clear();
    this.financialTransactions.clear();
    this.reportExportJobs.clear();
    this.eligibleOrderRevenue = [];
    this.financeAudits = [];
    this.financeQueueJobs = [];
    this.gatewayTransferFailNext = false;
    this.shopsPayoutDestination.clear();
    this.staffAccounts.clear();
    this.staffPermissions.clear();
    this.staffPermissionChanges.clear();
    this.adminAuditEvents = [];
    this.backupJobs.clear();
    this.deletionRequests.clear();
    this.adminAudits = [];
    this.backupQueueJobs = [];
    this.backupFailNext = false;
    this.anonymizeFailNext = false;
    this.mlmProfiles.clear();
    this.mlmEdges.clear();
    this.affiliateAttributions.clear();
    this.commissionRecords.clear();
    this.wallets.clear();
    this.walletSecurity.clear();
    this.walletTransactions.clear();
    this.walletTxByIdempotency.clear();
    this.withdrawalRequests.clear();
    this.walletAudits = [];
    this.pinOtps.clear();
    this.walletPayoutFailNext = false;
    this.walletLocks.clear();
    this.rankCommissionConfigs.clear();
    this.commissionCredits.clear();
    this.commissionCreditsByIdempotency.clear();
    this.referralBonusStates.clear();
    this.commissionCloseRuns.clear();
    this.userCommissionStreaks.clear();
    this.deliveredMerchandise = [];
    this.commissionAudits = [];
    this.commissionQueueJobs = [];
  }

  seedDefaultRoles(): void {
    const defs = [
      { code: 'BUYER', name: 'Buyer' },
      { code: 'SELLER', name: 'Seller' },
      { code: 'ADMIN', name: 'Admin' },
      { code: 'SUPER_ADMIN', name: 'Super Admin' },
      { code: 'ACCOUNTING', name: 'Accounting' },
      { code: 'WAREHOUSE_STAFF', name: 'Warehouse Staff (NV Kho)' },
      { code: 'CS_STAFF', name: 'CS Staff (NV CSKH)' },
    ];
    for (const d of defs) {
      const id = `role-${d.code.toLowerCase()}`;
      this.roles.set(id, { id, code: d.code, name: d.name });
      this.rolesByCode.set(d.code, id);
    }
  }

  seedDefaultCategories(): void {
    const cats = [
      { id: 'cat-general', name: 'General', nameVi: 'Tổng hợp', slug: 'general' },
      { id: 'cat-electronics', name: 'Electronics', nameVi: 'Điện tử', slug: 'electronics' },
      { id: 'cat-fashion', name: 'Fashion', nameVi: 'Thời trang', slug: 'fashion' },
      { id: 'cat-beauty', name: 'Beauty', nameVi: 'Làm đẹp', slug: 'beauty' },
      { id: 'cat-home', name: 'Home & Living', nameVi: 'Nhà cửa & đời sống', slug: 'home' },
      { id: 'cat-food', name: 'Food & Beverage', nameVi: 'Thực phẩm & đồ uống', slug: 'food' },
      { id: 'cat-sports', name: 'Sports & Outdoors', nameVi: 'Thể thao & ngoài trời', slug: 'sports' },
      { id: 'cat-mother-baby', name: 'Mother & Baby', nameVi: 'Mẹ & bé', slug: 'mother-baby' },
      { id: 'cat-books', name: 'Books & Stationery', nameVi: 'Sách & văn phòng phẩm', slug: 'books' },
      { id: 'cat-health', name: 'Health', nameVi: 'Sức khỏe', slug: 'health' },
    ];
    for (const c of cats) {
      this.categories.set(c.id, { ...c, parentId: null });
    }
  }
}
