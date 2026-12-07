import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from './error-codes';

export class DomainException extends HttpException {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    status: HttpStatus,
    details?: unknown,
  ) {
    super({ error: { code, message, details } }, status);
  }
}

export class EmailAlreadyInUseException extends DomainException {
  constructor() {
    super(
      ErrorCode.EMAIL_ALREADY_IN_USE,
      'Email is already in use',
      HttpStatus.CONFLICT,
    );
  }
}

export class InvalidOtpException extends DomainException {
  constructor() {
    super(
      ErrorCode.INVALID_OTP,
      'OTP is invalid or has expired',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class RegistrationNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.REGISTRATION_NOT_FOUND,
      'Registration session not found. Please register again',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class TooManyRequestsException extends DomainException {
  constructor(message = 'Too many requests. Please try again later') {
    super(ErrorCode.TOO_MANY_REQUESTS, message, HttpStatus.TOO_MANY_REQUESTS);
  }
}

export class InvalidCredentialsException extends DomainException {
  constructor() {
    super(
      ErrorCode.INVALID_CREDENTIALS,
      'Invalid email or password',
      HttpStatus.UNAUTHORIZED,
    );
  }
}

export class UnauthorizedAccessException extends DomainException {
  constructor(message = 'Unauthorized') {
    super(ErrorCode.UNAUTHORIZED, message, HttpStatus.UNAUTHORIZED);
  }
}

export class AccountLockedException extends DomainException {
  constructor() {
    super(ErrorCode.ACCOUNT_LOCKED, 'Account is locked', HttpStatus.FORBIDDEN);
  }
}

export class AccountPendingException extends DomainException {
  constructor() {
    super(
      ErrorCode.ACCOUNT_PENDING,
      'Account is pending approval',
      HttpStatus.FORBIDDEN,
    );
  }
}

export class IncorrectPasswordException extends DomainException {
  constructor() {
    super(
      ErrorCode.INCORRECT_PASSWORD,
      'Current password is incorrect',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class UserNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.USER_NOT_FOUND, 'User not found', HttpStatus.NOT_FOUND);
  }
}

export class ForbiddenActionException extends DomainException {
  constructor(message = 'You do not have permission to perform this action') {
    super(ErrorCode.FORBIDDEN, message, HttpStatus.FORBIDDEN);
  }
}

export class InvalidAvatarException extends DomainException {
  constructor(
    message = 'Avatar must be a valid image (JPEG, PNG, WebP, or GIF)',
  ) {
    super(ErrorCode.INVALID_AVATAR, message, HttpStatus.BAD_REQUEST);
  }
}

export class AvatarTooLargeException extends DomainException {
  constructor(maxBytes = 5 * 1024 * 1024) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    super(
      ErrorCode.AVATAR_TOO_LARGE,
      `Avatar must be smaller than ${mb}MB`,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class ShopAlreadyExistsException extends DomainException {
  constructor() {
    super(
      ErrorCode.SHOP_ALREADY_EXISTS,
      'You already have a shop application or an active shop',
      HttpStatus.CONFLICT,
    );
  }
}

export class ShopNameTakenException extends DomainException {
  constructor() {
    super(
      ErrorCode.SHOP_NAME_TAKEN,
      'Shop name is already taken',
      HttpStatus.CONFLICT,
    );
  }
}

export class TaxIdTakenException extends DomainException {
  constructor(countryCode: string) {
    super(
      ErrorCode.TAX_ID_TAKEN,
      `Tax ID is already registered in country ${countryCode}`,
      HttpStatus.CONFLICT,
    );
  }
}

export class ShopNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.SHOP_NOT_FOUND, 'Shop not found', HttpStatus.NOT_FOUND);
  }
}

export class ShopNotPendingException extends DomainException {
  constructor() {
    super(
      ErrorCode.SHOP_NOT_PENDING,
      'Shop application is not pending review',
      HttpStatus.CONFLICT,
    );
  }
}

export class ShopNotApprovedException extends DomainException {
  constructor() {
    super(
      ErrorCode.SHOP_NOT_APPROVED,
      'Shop is not approved',
      HttpStatus.CONFLICT,
    );
  }
}

export class ShopSuspendedException extends DomainException {
  constructor() {
    super(
      ErrorCode.SHOP_SUSPENDED,
      'Shop is suspended due to a policy violation. Please contact the administrator',
      HttpStatus.CONFLICT,
    );
  }
}

export class ShopNotSuspendedException extends DomainException {
  constructor() {
    super(
      ErrorCode.SHOP_NOT_SUSPENDED,
      'Shop is not locked for a policy violation',
      HttpStatus.CONFLICT,
    );
  }
}

export class InvalidShopDocumentException extends DomainException {
  constructor(
    message = 'Document must be a valid image (JPEG, PNG, WebP) or PDF file',
  ) {
    super(ErrorCode.INVALID_SHOP_DOCUMENT, message, HttpStatus.BAD_REQUEST);
  }
}

export class ShopDocumentTooLargeException extends DomainException {
  constructor(maxBytes = 5 * 1024 * 1024) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    super(
      ErrorCode.SHOP_DOCUMENT_TOO_LARGE,
      `Document must be smaller than ${mb}MB`,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class ShopNotEligibleException extends DomainException {
  constructor(
    message = 'Shop is locked or not yet approved for product operations',
  ) {
    super(ErrorCode.SHOP_NOT_ELIGIBLE, message, HttpStatus.FORBIDDEN);
  }
}

export class ProductNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.PRODUCT_NOT_FOUND,
      'Product not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class ProductNotPendingException extends DomainException {
  constructor() {
    super(
      ErrorCode.PRODUCT_NOT_PENDING,
      'Product is not pending review',
      HttpStatus.CONFLICT,
    );
  }
}

export class ProductNotActiveException extends DomainException {
  constructor() {
    super(
      ErrorCode.PRODUCT_NOT_ACTIVE,
      'Product is not active',
      HttpStatus.CONFLICT,
    );
  }
}

export class ProductNotHiddenException extends DomainException {
  constructor() {
    super(
      ErrorCode.PRODUCT_NOT_HIDDEN,
      'Product is not hidden',
      HttpStatus.CONFLICT,
    );
  }
}

export class CategoryNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.CATEGORY_NOT_FOUND,
      'Category not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class CategorySlugTakenException extends DomainException {
  constructor() {
    super(
      ErrorCode.CATEGORY_SLUG_TAKEN,
      'Category slug already exists',
      HttpStatus.CONFLICT,
    );
  }
}

export class CategoryParentCycleException extends DomainException {
  constructor() {
    super(
      ErrorCode.CATEGORY_PARENT_CYCLE,
      'A category cannot be its own ancestor: choose a parent that is not the category or one of its descendants (a parent nested 1000 levels or deeper is also refused)',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}

export class ProductSkuTakenException extends DomainException {
  constructor() {
    super(
      ErrorCode.PRODUCT_SKU_TAKEN,
      'SKU is already used in this shop',
      HttpStatus.CONFLICT,
    );
  }
}

export class InvalidProductImageException extends DomainException {
  constructor(
    message = 'Product image must be a valid image (JPEG, PNG, WebP, or GIF)',
  ) {
    super(ErrorCode.INVALID_PRODUCT_IMAGE, message, HttpStatus.BAD_REQUEST);
  }
}

export class ProductImageTooLargeException extends DomainException {
  constructor(maxBytes = 5 * 1024 * 1024) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    super(
      ErrorCode.PRODUCT_IMAGE_TOO_LARGE,
      `Product image must be smaller than ${mb}MB`,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class NotificationNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.NOTIFICATION_NOT_FOUND,
      'Notification not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class NotificationBroadcastForbiddenException extends DomainException {
  constructor() {
    super(
      ErrorCode.NOTIFICATION_BROADCAST_FORBIDDEN,
      'This notification type cannot be sent by admin',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class NotificationInvalidTargetsException extends DomainException {
  constructor() {
    super(
      ErrorCode.NOTIFICATION_INVALID_TARGETS,
      'Choose at least one target: ALL, ROLE, or USER',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class InvalidShopImageException extends DomainException {
  constructor(
    message = 'Shop image must be a valid JPEG, PNG, WebP, or GIF',
  ) {
    super(ErrorCode.INVALID_SHOP_IMAGE, message, HttpStatus.BAD_REQUEST);
  }
}

export class ShopImageTooLargeException extends DomainException {
  constructor(maxBytes = 5 * 1024 * 1024) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    super(
      ErrorCode.SHOP_IMAGE_TOO_LARGE,
      `Shop image must be smaller than ${mb}MB`,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WarehouseNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.WAREHOUSE_NOT_FOUND,
      'Warehouse not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class WarehouseCodeTakenException extends DomainException {
  constructor() {
    super(
      ErrorCode.WAREHOUSE_CODE_TAKEN,
      'Warehouse code already exists in this shop',
      HttpStatus.CONFLICT,
    );
  }
}

export class VariantNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.VARIANT_NOT_FOUND,
      'Inventory variant (SKU) not found in this shop',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class VariantSkuTakenException extends DomainException {
  constructor() {
    super(
      ErrorCode.VARIANT_SKU_TAKEN,
      'SKU already exists in this shop',
      HttpStatus.CONFLICT,
    );
  }
}

export class InventorySlipNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.INVENTORY_SLIP_NOT_FOUND,
      'Inventory slip not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class InventorySlipAlreadyProcessedException extends DomainException {
  constructor() {
    super(
      ErrorCode.INVENTORY_SLIP_ALREADY_PROCESSED,
      'Inventory slip has already been approved or rejected',
      HttpStatus.CONFLICT,
    );
  }
}

export class InventorySlipDuplicateSkuException extends DomainException {
  constructor() {
    super(
      ErrorCode.INVENTORY_SLIP_DUPLICATE_SKU,
      'Duplicate SKU in slip items',
      HttpStatus.CONFLICT,
    );
  }
}

export type TransferReceiveMismatchLine = {
  sku: string;
  shipped: number;
  received: number;
  reason: 'SHORT' | 'DESTINATION_SKU_MISSING';
};

/** P3: receiving less than shipped, or into a warehouse shop without the SKU. */
export class InventoryTransferReceiveMismatchException extends DomainException {
  constructor(lines: TransferReceiveMismatchLine[]) {
    super(
      ErrorCode.INVENTORY_TRANSFER_RECEIVE_MISMATCH,
      'Received quantity must match the shipped quantity and every SKU must exist in the destination shop; nothing was received',
      HttpStatus.UNPROCESSABLE_ENTITY,
      { lines },
    );
  }
}

export class InsufficientStockException extends DomainException {
  constructor(message = 'Insufficient available stock') {
    super(
      ErrorCode.INSUFFICIENT_STOCK,
      message,
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}

export class OrderMultiShopException extends DomainException {
  constructor() {
    super(
      ErrorCode.ORDER_MULTI_SHOP,
      'Cannot order items from multiple shops in one checkout',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class OrderOwnShopForbiddenException extends DomainException {
  constructor() {
    super(
      ErrorCode.ORDER_OWN_SHOP_FORBIDDEN,
      'Cannot purchase from your own shop',
      HttpStatus.FORBIDDEN,
    );
  }
}

export class OrderNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.ORDER_NOT_FOUND, 'Order not found', HttpStatus.NOT_FOUND);
  }
}

export class OrderNotCancellableException extends DomainException {
  constructor(message = 'Order cannot be cancelled in its current status') {
    super(
      ErrorCode.ORDER_NOT_CANCELLABLE,
      message,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class OrderInvalidTransitionException extends DomainException {
  constructor(message = 'Invalid order status transition') {
    super(
      ErrorCode.ORDER_INVALID_TRANSITION,
      message,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class OrderPaymentProofRequiredException extends DomainException {
  constructor(message = 'Payment proof is required before confirming payment') {
    super(
      ErrorCode.ORDER_PAYMENT_PROOF_REQUIRED,
      message,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class OrderPaymentNotPendingException extends DomainException {
  constructor(message = 'Order is not awaiting off-platform payment') {
    super(
      ErrorCode.ORDER_PAYMENT_NOT_PENDING,
      message,
      HttpStatus.CONFLICT,
    );
  }
}

export class OrderPaymentMethodInvalidException extends DomainException {
  constructor(
    message = 'This order does not use off-platform / COD payment',
  ) {
    super(
      ErrorCode.ORDER_PAYMENT_METHOD_INVALID,
      message,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class InvalidPaymentProofException extends DomainException {
  constructor(
    message = 'Payment proof must be a valid image (JPEG, PNG, WebP, or GIF)',
  ) {
    super(ErrorCode.INVALID_PAYMENT_PROOF, message, HttpStatus.BAD_REQUEST);
  }
}

export class PaymentProofTooLargeException extends DomainException {
  constructor(maxBytes = 5 * 1024 * 1024) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    super(
      ErrorCode.PAYMENT_PROOF_TOO_LARGE,
      `Payment proof must be smaller than ${mb}MB`,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class ShopBankInfoRequiredException extends DomainException {
  constructor(
    message = 'Shop must configure bank info before accepting off-platform payments',
  ) {
    super(
      ErrorCode.SHOP_BANK_INFO_REQUIRED,
      message,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class RmaNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.RMA_NOT_FOUND, 'RMA request not found', HttpStatus.NOT_FOUND);
  }
}

export class RmaWindowExpiredException extends DomainException {
  constructor() {
    super(
      ErrorCode.RMA_WINDOW_EXPIRED,
      'RMA window of 7 days after delivery has expired',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class RmaNotAllowedException extends DomainException {
  constructor() {
    super(
      ErrorCode.RMA_NOT_ALLOWED,
      'RMA is only allowed for delivered orders',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class RmaAlreadyExistsException extends DomainException {
  constructor() {
    super(
      ErrorCode.RMA_ALREADY_EXISTS,
      'An active RMA already exists for this order',
      HttpStatus.CONFLICT,
    );
  }
}

export class RmaNotPendingException extends DomainException {
  constructor(message = 'RMA is not in PENDING status') {
    super(ErrorCode.RMA_NOT_PENDING, message, HttpStatus.CONFLICT);
  }
}

/** A force action on an RMA needs the SLA escalation first (own code: it is not a "wrong status" problem). */
export class RmaEscalationRequiredException extends DomainException {
  constructor(message = 'Force action requires prior SLA escalation') {
    super(ErrorCode.RMA_ESCALATION_REQUIRED, message, HttpStatus.CONFLICT);
  }
}

export class RmaRefundAmountInvalidException extends DomainException {
  constructor(message: string, details?: unknown) {
    super(ErrorCode.RMA_REFUND_AMOUNT_INVALID, message, HttpStatus.BAD_REQUEST, details);
  }
}

/** MQ-02: only a whole order can be refunded. */
export class RmaPartialRefundNotAllowedException extends DomainException {
  constructor(details?: unknown) {
    super(
      ErrorCode.RMA_PARTIAL_REFUND_NOT_ALLOWED,
      'Partial refunds are not allowed: the whole order is refunded (omit refundAmount)',
      HttpStatus.BAD_REQUEST,
      details,
    );
  }
}

export class InvalidRmaEvidenceException extends DomainException {
  constructor(message = 'Invalid RMA evidence image') {
    super(ErrorCode.INVALID_RMA_EVIDENCE, message, HttpStatus.BAD_REQUEST);
  }
}

export class RmaEvidenceTooLargeException extends DomainException {
  constructor() {
    super(
      ErrorCode.RMA_EVIDENCE_TOO_LARGE,
      'RMA evidence image exceeds size limit',
      HttpStatus.PAYLOAD_TOO_LARGE,
    );
  }
}

export class IdempotencyKeyRequiredException extends DomainException {
  constructor() {
    super(
      ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
      'Idempotency-Key header is required',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class IdempotencyKeyReuseMismatchException extends DomainException {
  constructor() {
    super(
      ErrorCode.IDEMPOTENCY_KEY_REUSE_MISMATCH,
      'Idempotency-Key was already used with a different request body',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}

export class IdempotencyRequestInProgressException extends DomainException {
  constructor() {
    super(
      ErrorCode.IDEMPOTENCY_REQUEST_IN_PROGRESS,
      'A request with this Idempotency-Key is already in progress',
      HttpStatus.CONFLICT,
    );
  }
}

export class PromoNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.PROMO_NOT_FOUND, 'Promotion not found', HttpStatus.NOT_FOUND);
  }
}

export class PromoNotPendingException extends DomainException {
  constructor() {
    super(
      ErrorCode.PROMO_NOT_PENDING,
      'Promotion is not pending approval',
      HttpStatus.CONFLICT,
    );
  }
}

export class PromoInvalidSkuException extends DomainException {
  constructor(message = 'One or more SKUs are invalid for this shop') {
    super(ErrorCode.PROMO_INVALID_SKU, message, HttpStatus.FORBIDDEN);
  }
}

export class PromoInvalidScopeException extends DomainException {
  constructor(
    message = 'TARGETED scope requires at least one SKU or category',
  ) {
    super(ErrorCode.PROMO_INVALID_SCOPE, message, HttpStatus.BAD_REQUEST);
  }
}

export class PromoInvalidWindowException extends DomainException {
  constructor(message = 'endAt must be after startAt') {
    super(ErrorCode.PROMO_INVALID_WINDOW, message, HttpStatus.BAD_REQUEST);
  }
}

export class PromoCodeRequiredException extends DomainException {
  constructor(message = 'Voucher promotions require a code') {
    super(ErrorCode.PROMO_CODE_REQUIRED, message, HttpStatus.BAD_REQUEST);
  }
}

export class PromoCodeTakenException extends DomainException {
  constructor() {
    super(
      ErrorCode.PROMO_CODE_TAKEN,
      'Promotion voucher code is already in use',
      HttpStatus.CONFLICT,
    );
  }
}

export class PromoDiscountRequiredException extends DomainException {
  constructor(
    message = 'discountValue is required for this promotion type',
  ) {
    super(ErrorCode.PROMO_DISCOUNT_REQUIRED, message, HttpStatus.BAD_REQUEST);
  }
}

export class BannerNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.BANNER_NOT_FOUND, 'Banner not found', HttpStatus.NOT_FOUND);
  }
}

export class InvalidBannerImageException extends DomainException {
  constructor(message = 'Invalid banner image') {
    super(ErrorCode.INVALID_BANNER_IMAGE, message, HttpStatus.BAD_REQUEST);
  }
}

export class BannerImageTooLargeException extends DomainException {
  constructor(maxBytes: number) {
    super(
      ErrorCode.BANNER_IMAGE_TOO_LARGE,
      `Banner image exceeds ${maxBytes} bytes`,
      HttpStatus.PAYLOAD_TOO_LARGE,
    );
  }
}

export class MediaFolderNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.MEDIA_FOLDER_NOT_FOUND,
      'Marketing media folder not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class MediaAssetNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.MEDIA_ASSET_NOT_FOUND,
      'Marketing media asset not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class MediaFolderEmptyException extends DomainException {
  constructor() {
    super(
      ErrorCode.MEDIA_FOLDER_EMPTY,
      'Marketing media folder has no assets to download',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class InvalidMediaAssetException extends DomainException {
  constructor(message = 'Invalid marketing media file') {
    super(ErrorCode.INVALID_MEDIA_ASSET, message, HttpStatus.BAD_REQUEST);
  }
}

export class MediaAssetTooLargeException extends DomainException {
  constructor(maxBytes: number) {
    super(
      ErrorCode.MEDIA_ASSET_TOO_LARGE,
      `Marketing media file exceeds ${maxBytes} bytes`,
      HttpStatus.PAYLOAD_TOO_LARGE,
    );
  }
}

export class FinanceConfigNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.FINANCE_CONFIG_NOT_FOUND,
      'Finance config not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class FinanceConfigNotPendingException extends DomainException {
  constructor() {
    super(
      ErrorCode.FINANCE_CONFIG_NOT_PENDING,
      'Finance config is not pending approval',
      HttpStatus.CONFLICT,
    );
  }
}

export class PayoutNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.PAYOUT_NOT_FOUND, 'Shop reconciliation slip not found', HttpStatus.NOT_FOUND);
  }
}

export class PayoutNotPendingException extends DomainException {
  constructor() {
    super(
      ErrorCode.PAYOUT_NOT_PENDING,
      'Shop reconciliation slip is not pending',
      HttpStatus.CONFLICT,
    );
  }
}

export class PayoutNoSettlementsException extends DomainException {
  constructor() {
    super(
      ErrorCode.PAYOUT_NO_SETTLEMENTS,
      'No pending settlements in the selected period for this shop',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.WALLET_NOT_FOUND, 'Wallet not found', HttpStatus.NOT_FOUND);
  }
}

export class WalletPinRequiredException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_PIN_REQUIRED,
      'Wallet PIN is required',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletPinInvalidException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_PIN_INVALID,
      'Wallet PIN is invalid',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletInsufficientBalanceException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_INSUFFICIENT_BALANCE,
      'Insufficient available wallet balance',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletNegativeBalanceException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_NEGATIVE_BALANCE,
      'Wallet balance is negative: withdrawals and transfers are blocked until new points cover it',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletTransferNotMultipleException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_TRANSFER_NOT_MULTIPLE,
      'Transfer amount must be a multiple of 1000 points',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletWithdrawNotMultipleException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_WITHDRAW_NOT_MULTIPLE,
      'Withdrawal amount must be a multiple of 1000 points',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletWithdrawBelowMinException extends DomainException {
  constructor(minPoints: number) {
    super(
      ErrorCode.WALLET_WITHDRAW_BELOW_MIN,
      `Withdrawal amount must be at least ${minPoints} points`,
      HttpStatus.BAD_REQUEST,
      { minPoints },
    );
  }
}

export class WalletWithdrawMonthlyLimitException extends DomainException {
  constructor(maxPerMonth: number, nextAllowedDate: string) {
    super(
      ErrorCode.WALLET_WITHDRAW_MONTHLY_LIMIT,
      `At most ${maxPerMonth} withdrawal requests per month; next allowed ${nextAllowedDate}`,
      HttpStatus.BAD_REQUEST,
      { maxPerMonth, nextAllowedDate },
    );
  }
}

export class WalletWithdrawTooSoonException extends DomainException {
  constructor(minGapDays: number, nextAllowedDate: string) {
    super(
      ErrorCode.WALLET_WITHDRAW_TOO_SOON,
      `Withdrawal requests must be at least ${minGapDays} days apart; next allowed ${nextAllowedDate}`,
      HttpStatus.BAD_REQUEST,
      { minGapDays, nextAllowedDate },
    );
  }
}

export class WalletTransferSelfException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_TRANSFER_SELF,
      'Cannot transfer to yourself',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletRecipientNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_RECIPIENT_NOT_FOUND,
      'Recipient not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class WalletRecipientUseEmailException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_RECIPIENT_USE_EMAIL,
      'userId lookup is only for downline; use email for recipients outside your network',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class ReferrerNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.REFERRER_NOT_FOUND,
      'Referrer code not found',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class ReferrerInvalidException extends DomainException {
  constructor(message = 'Invalid referrer') {
    super(ErrorCode.REFERRER_INVALID, message, HttpStatus.BAD_REQUEST);
  }
}

export class MlmTreeTooLargeException extends DomainException {
  constructor() {
    super(
      ErrorCode.MLM_TREE_TOO_LARGE,
      'Network tree exceeds size limits',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class MlmUserPayoutNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.MLM_USER_PAYOUT_NOT_FOUND,
      'Wallet payout request not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class MlmUserPayoutInvalidStatusException extends DomainException {
  constructor(message = 'Payout request is in an invalid status for this action') {
    super(
      ErrorCode.MLM_USER_PAYOUT_INVALID_STATUS,
      message,
      HttpStatus.CONFLICT,
    );
  }
}

export class PayoutGatewayRefRequiredException extends DomainException {
  constructor() {
    super(
      ErrorCode.PAYOUT_GATEWAY_REF_REQUIRED,
      'gatewayRef is required to complete a payout that has no gateway reference',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class PayoutPaidCannotFailException extends DomainException {
  constructor() {
    super(
      ErrorCode.PAYOUT_PAID_CANNOT_FAIL,
      'This payout already carries a gateway reference or is PAID_UNRECONCILED, so the bank has paid it: resolve it as COMPLETED. FAILED would return the points to a user who was already paid',
      HttpStatus.CONFLICT,
    );
  }
}

/**
 * The payout is PROCESSING: the order was claimed and may already be at the bank/gateway. FAILED would return the points
 * while the bank may still pay (double payment). Reconcile with the bank first. See docs/deployment.md (payout sent to the bank).
 */
export class PayoutSentToBankCannotFailException extends DomainException {
  constructor() {
    super(
      ErrorCode.PAYOUT_SENT_TO_BANK_CANNOT_FAIL,
      'This payout was already sent to the bank/gateway (or its outcome is unknown), so it cannot be marked FAILED: the points would be returned while the bank may still pay. Reconcile with the bank first: if it paid, resolve as COMPLETED with the bank reference; if the bank confirms nothing was sent, follow the manual procedure in docs/deployment.md (payout sent to the bank)',
      HttpStatus.CONFLICT,
    );
  }
}

/** A closed quarter has no rank snapshot: GLOBAL must not silently pay on today's ranks (spec 5, 12). */
export class GlobalRankSnapshotMissingException extends DomainException {
  constructor(periodKey: string) {
    super(
      ErrorCode.GLOBAL_RANK_SNAPSHOT_MISSING,
      `No rank snapshot exists for ${periodKey}; GLOBAL would be paid on current ranks. Capture the snapshot, or an admin may re-run with acceptCurrentRanks=true`,
      HttpStatus.CONFLICT,
      { periodKey },
    );
  }
}

/**
 * A settlement batch of the period is RUNNING: another run is in progress, or a previous process died and left it
 * RUNNING. Nothing is paid or written by the refused call. See docs/deployment.md (stuck RUNNING settlement batch).
 */
export class BatchAlreadyRunningException extends DomainException {
  constructor(periodKey: string) {
    super(
      ErrorCode.BATCH_ALREADY_RUNNING,
      `A settlement batch for ${periodKey} is already RUNNING. If a run is in progress, wait for it. If the process that started it died, confirm no run is active, set the batch to FAILED as described in the operations notes (docs/deployment.md, stuck RUNNING settlement batch), then run again`,
      HttpStatus.CONFLICT,
      { periodKey },
    );
  }
}

export class MlmRankInvalidException extends DomainException {
  constructor() {
    super(
      ErrorCode.MLM_RANK_INVALID,
      'Invalid MLM rank',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class MlmReferralRateInvalidException extends DomainException {
  constructor(message = 'Referral rate override must be between 0 and 10 (%)') {
    super(
      ErrorCode.MLM_REFERRAL_RATE_INVALID,
      message,
      HttpStatus.BAD_REQUEST,
    );
  }
}

/** REF-002: per-user override writes disabled — engine always uses rank table. */
export class MlmReferralRateOverrideDisabledException extends DomainException {
  constructor(
    message = 'Per-user referral rate override is disabled; rate follows rank table only',
  ) {
    super(
      ErrorCode.MLM_REFERRAL_RATE_OVERRIDE_DISABLED,
      message,
      HttpStatus.GONE,
    );
  }
}

export class WalletAmountInvalidException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_AMOUNT_INVALID,
      'Wallet amount must be a finite, non-negative number',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletAmountTooLargeException extends DomainException {
  constructor() {
    super(
      ErrorCode.WALLET_AMOUNT_TOO_LARGE,
      'Withdrawal amount is too large: its converted fiat value exceeds the supported maximum',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletAdjustInvalidException extends DomainException {
  constructor(message = 'Adjust amount must be non-zero') {
    super(
      ErrorCode.WALLET_ADJUST_INVALID,
      message,
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class CommissionAlreadyCreditedException extends DomainException {
  constructor() {
    super(
      ErrorCode.COMMISSION_ALREADY_CREDITED,
      'Commission already credited for this idempotency key',
      HttpStatus.CONFLICT,
    );
  }
}

export class BackupAlreadyInProgressException extends DomainException {
  constructor(backup: unknown) {
    super(
      ErrorCode.BACKUP_ALREADY_IN_PROGRESS,
      'A database backup is already queued or running',
      HttpStatus.CONFLICT,
      backup,
    );
  }
}

export class BackupPartialUnsupportedException extends DomainException {
  constructor() {
    super(
      ErrorCode.BACKUP_PARTIAL_UNSUPPORTED,
      'Partial backups are not supported',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}

export class BackupNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.BACKUP_NOT_FOUND, 'Backup not found', HttpStatus.NOT_FOUND);
  }
}

export class DsarAlreadyOpenException extends DomainException {
  constructor() {
    super(
      ErrorCode.DSAR_ALREADY_OPEN,
      'An open data deletion request already exists for this user',
      HttpStatus.CONFLICT,
    );
  }
}

export class DsarNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.DSAR_NOT_FOUND,
      'Data deletion request not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

export class DsarInvalidStatusException extends DomainException {
  constructor(message = 'Data deletion request is not in a valid status') {
    super(ErrorCode.DSAR_INVALID_STATUS, message, HttpStatus.CONFLICT);
  }
}

export class DsarTargetForbiddenException extends DomainException {
  constructor() {
    super(
      ErrorCode.DSAR_TARGET_FORBIDDEN,
      'A Super Admin account cannot be anonymized',
      HttpStatus.FORBIDDEN,
    );
  }
}

export class MaintenanceModeException extends DomainException {
  constructor() {
    super(
      ErrorCode.MAINTENANCE_MODE,
      'Writes are temporarily disabled while database maintenance is running',
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}

export class ReviewNotAllowedException extends DomainException {
  constructor(
    message = 'You can only review products from a delivered order',
  ) {
    super(ErrorCode.REVIEW_NOT_ALLOWED, message, HttpStatus.FORBIDDEN);
  }
}

export class ReviewAlreadyExistsException extends DomainException {
  constructor() {
    super(
      ErrorCode.REVIEW_ALREADY_EXISTS,
      'You have already reviewed this product',
      HttpStatus.CONFLICT,
    );
  }
}

export class ReviewNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.REVIEW_NOT_FOUND, 'Review not found', HttpStatus.NOT_FOUND);
  }
}

export class ReviewImageLimitException extends DomainException {
  constructor(message = 'Review image limit exceeded') {
    super(ErrorCode.REVIEW_IMAGE_LIMIT, message, HttpStatus.UNPROCESSABLE_ENTITY);
  }
}

export class ReviewReplyForbiddenException extends DomainException {
  constructor(
    message = 'Only the shop seller can reply to this review',
  ) {
    super(ErrorCode.REVIEW_REPLY_FORBIDDEN, message, HttpStatus.FORBIDDEN);
  }
}

export class InvalidReviewImageException extends DomainException {
  constructor(message = 'Invalid review image') {
    super(ErrorCode.INVALID_REVIEW_IMAGE, message, HttpStatus.BAD_REQUEST);
  }
}

export class ReviewImageTooLargeException extends DomainException {
  constructor() {
    super(
      ErrorCode.REVIEW_IMAGE_TOO_LARGE,
      'Review image exceeds the maximum allowed size',
      HttpStatus.PAYLOAD_TOO_LARGE,
    );
  }
}

export interface SellerClosureBlockedDetails {
  activeOrders: number;
  openRmas: number;
  pendingPayouts: number;
  walletBalance: string;
}

export class SellerAccountClosureBlockedException extends DomainException {
  constructor(details: SellerClosureBlockedDetails) {
    super(
      ErrorCode.SELLER_CLOSURE_BLOCKED,
      'Account cannot be closed until all active orders, RMA requests, payout requests, and wallet balance are resolved',
      HttpStatus.CONFLICT,
      details,
    );
  }
}

export class AccountWalletNotSettledException extends DomainException {
  constructor(details: { walletBalance: string; frozenBalance: string; pendingPayouts: number }) {
    super(
      ErrorCode.ACCOUNT_WALLET_NOT_SETTLED,
      'The account cannot be closed while its wallet is not zero or a withdrawal is in progress',
      HttpStatus.CONFLICT,
      details,
    );
  }
}

export class RbacMatrixInvalidException extends DomainException {
  constructor(message = 'Invalid RBAC matrix override payload') {
    super(ErrorCode.RBAC_MATRIX_INVALID, message, HttpStatus.BAD_REQUEST);
  }
}

export class RbacMatrixLockoutException extends DomainException {
  constructor(
    message = 'Cannot remove critical SUPER_ADMIN permissions (self-lockout protection)',
  ) {
    super(ErrorCode.RBAC_MATRIX_LOCKOUT, message, HttpStatus.BAD_REQUEST);
  }
}

/** Checkout display FX stale — admin updated rates after buyer loaded checkout. */
export class FxRateChangedException extends DomainException {
  constructor(details: {
    asOf: string;
    rates: Record<string, number>;
    displayCurrency?: string;
  }) {
    super(
      ErrorCode.FX_RATE_CHANGED,
      'Display FX rates were updated. Please review prices and try again.',
      HttpStatus.CONFLICT,
      details,
    );
  }
}

/** C3a: a region code that is unknown, or known but switched off (400). */
export class RegionInvalidException extends DomainException {
  constructor(regionCode: unknown) {
    super(
      ErrorCode.REGION_INVALID,
      'Region is not valid or is not enabled',
      HttpStatus.BAD_REQUEST,
      { regionCode },
    );
  }
}

/** C4: the parent already holds the maximum number of live sub-accounts (setting maxSubAccountsPerAccount). */
export class SubAccountLimitException extends DomainException {
  constructor(details: { cap: number }) {
    super(
      ErrorCode.SUB_ACCOUNT_LIMIT,
      'This account already has the maximum number of sub-accounts',
      HttpStatus.CONFLICT,
      details,
    );
  }
}

/** C4: the new sub-account would sit deeper than setting maxSubAccountDepth. */
export class SubAccountDepthLimitException extends DomainException {
  constructor(details: { maxDepth: number }) {
    super(
      ErrorCode.SUB_ACCOUNT_DEPTH_LIMIT,
      'Sub-accounts cannot be nested any deeper',
      HttpStatus.CONFLICT,
      details,
    );
  }
}

/** C4: the account cannot own sub-accounts right now (not active, or a staff account). */
export class SubAccountParentInvalidException extends DomainException {
  constructor(reason: string) {
    super(
      ErrorCode.SUB_ACCOUNT_PARENT_INVALID,
      'This account cannot own sub-accounts',
      HttpStatus.CONFLICT,
      { reason },
    );
  }
}

/** C4 (D-C4-4): an account that still has live sub-accounts cannot be deleted. */
export class SubAccountHasChildrenException extends DomainException {
  constructor(details: { subAccountCount: number }) {
    super(
      ErrorCode.SUB_ACCOUNT_HAS_CHILDREN,
      'Delete or detach the sub-accounts of this account first',
      HttpStatus.CONFLICT,
      details,
    );
  }
}

/** C4 (D-C4-6): the owner of a sub-account never changes. */
export class SubAccountReparentForbiddenException extends DomainException {
  constructor() {
    super(
      ErrorCode.SUB_ACCOUNT_REPARENT_FORBIDDEN,
      'The referrer of a sub-account is its owner and cannot be changed',
      HttpStatus.CONFLICT,
    );
  }
}

/** C4: unknown, used, revoked or expired invite token (one answer for all, so the token state is not an oracle). */
export class SubAccountInviteInvalidException extends DomainException {
  constructor() {
    super(
      ErrorCode.SUB_ACCOUNT_INVITE_INVALID,
      'This invite link is not valid any more',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class SubAccountInviteNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.SUB_ACCOUNT_INVITE_NOT_FOUND,
      'Invite not found',
      HttpStatus.NOT_FOUND,
    );
  }
}

/** C4: too many open invites for one account (bounds the table, an invite is not a reserved slot). */
export class SubAccountInviteLimitException extends DomainException {
  constructor(details: { cap: number }) {
    super(
      ErrorCode.SUB_ACCOUNT_INVITE_LIMIT,
      'Too many open invites: revoke one or wait for them to expire',
      HttpStatus.CONFLICT,
      details,
    );
  }
}

/** C4: withdraw / discard only applies to a sub-account that is still waiting for its e-mail holder. */
export class SubAccountNotPendingException extends DomainException {
  constructor() {
    super(
      ErrorCode.SUB_ACCOUNT_NOT_PENDING,
      'Only a sub-account that nobody has confirmed yet can be withdrawn',
      HttpStatus.CONFLICT,
    );
  }
}

/** C4: a reservation of this owner for that e-mail was declined, withdrawn or discarded by an admin a short while ago (neutral wording: the cause is not told). */
export class SubAccountDeclinedRecentlyException extends DomainException {
  constructor(details: { retryAfterHours: number }) {
    super(
      ErrorCode.SUB_ACCOUNT_DECLINED_RECENTLY,
      'A sub-account for that e-mail was declined, withdrawn or discarded recently: try again later',
      HttpStatus.CONFLICT,
      details,
    );
  }
}

/** C4: lock / unlock / status changes do not apply to an account waiting for its e-mail holder (discard it instead). */
export class AccountPendingActivationException extends DomainException {
  constructor() {
    super(
      ErrorCode.ACCOUNT_PENDING_ACTIVATION,
      'This account is waiting for its e-mail holder to confirm it: it cannot be locked or unlocked, discard it instead',
      HttpStatus.CONFLICT,
    );
  }
}
