/**
 * Human-readable English labels for audit actions (admin UI).
 * Keep `action` codes stable; only presentation text lives here.
 */
export interface AuditActionCopy {
  title: string;
  summary: string;
  category: string;
}

const OUTCOME_LABEL: Record<string, string> = {
  success: 'Succeeded',
  failure: 'Failed',
  denied: 'Denied',
};

const ACTION_COPY: Record<string, AuditActionCopy> = {
  'auth.logout': {
    title: 'Signed out',
    summary: 'User signed out and all refresh sessions were revoked',
    category: 'Account',
  },
  'auth.forgot_password.reset': {
    title: 'Password reset',
    summary: 'Password was reset via forgot-password OTP',
    category: 'Account',
  },
  'user.profile.update': {
    title: 'Profile updated',
    summary: 'User updated profile information',
    category: 'Account',
  },
  'user.avatar.update': {
    title: 'Avatar updated',
    summary: 'User uploaded a new profile avatar',
    category: 'Account',
  },
  'user.email.change_request': {
    title: 'Email change requested',
    summary: 'User requested an email change OTP',
    category: 'Account',
  },
  'user.email.changed': {
    title: 'Email changed',
    summary: 'User confirmed a new email address',
    category: 'Account',
  },
  'user.password.change': {
    title: 'Password changed',
    summary: 'User changed their password while signed in',
    category: 'Account',
  },
  'admin.user.lock': {
    title: 'Account locked',
    summary: 'Admin locked a customer account',
    category: 'Users',
  },
  'admin.user.unlock': {
    title: 'Account unlocked',
    summary: 'Admin unlocked a customer account',
    category: 'Users',
  },
  'admin.user.delete': {
    title: 'Account deleted',
    summary: 'Admin soft-deleted a customer account',
    category: 'Users',
  },
  'admin.staff.create': {
    title: 'Staff created',
    summary: 'Admin created a shop staff account',
    category: 'Users',
  },
  'admin.staff.assign_roles': {
    title: 'Staff roles assigned',
    summary: 'Admin assigned shop staff roles',
    category: 'Users',
  },
  'admin.staff.lock': {
    title: 'Staff locked',
    summary: 'Admin locked a shop staff account',
    category: 'Users',
  },
  'admin.staff.unlock': {
    title: 'Staff unlocked',
    summary: 'Admin unlocked a shop staff account',
    category: 'Users',
  },
  'admin.staff.delete': {
    title: 'Staff deleted',
    summary: 'Admin soft-deleted a shop staff account',
    category: 'Users',
  },
  'admin.staff.approve': {
    title: 'Staff approved',
    summary: 'Super Admin approved pending shop staff roles',
    category: 'Users',
  },
  'admin.staff.reject': {
    title: 'Staff rejected',
    summary: 'Super Admin rejected pending shop staff roles',
    category: 'Users',
  },
  'admin.platform_staff.create': {
    title: 'Platform staff created',
    summary: 'Admin created a platform ADMIN account',
    category: 'Users',
  },
  'admin.platform_staff.assign_roles': {
    title: 'Platform staff roles assigned',
    summary: 'Admin submitted or applied platform staff roles',
    category: 'Users',
  },
  'admin.platform_staff.approve': {
    title: 'Platform staff approved',
    summary: 'Super Admin approved pending platform staff',
    category: 'Users',
  },
  'admin.platform_staff.reject': {
    title: 'Platform staff rejected',
    summary: 'Super Admin rejected pending platform staff',
    category: 'Users',
  },
  'shop.apply': {
    title: 'Shop application submitted',
    summary: 'Buyer submitted or resubmitted a shop application',
    category: 'Shops',
  },
  'shop.logo.update': {
    title: 'Shop logo updated',
    summary: 'Seller uploaded a new shop logo',
    category: 'Shops',
  },
  'shop.banner.update': {
    title: 'Shop banner updated',
    summary: 'Seller uploaded a new shop banner',
    category: 'Shops',
  },
  'admin.shop.approve': {
    title: 'Shop approved',
    summary: 'Admin approved a shop and granted Seller role',
    category: 'Shops',
  },
  'admin.shop.reject': {
    title: 'Shop rejected',
    summary: 'Admin rejected a shop application',
    category: 'Shops',
  },
  'admin.shop.violation_lock': {
    title: 'Shop suspended',
    summary: 'Admin suspended an approved shop for policy violation',
    category: 'Shops',
  },
  'product.create': {
    title: 'Product created',
    summary: 'Seller created a product (pending review)',
    category: 'Products',
  },
  'product.update': {
    title: 'Product updated',
    summary: 'Seller updated product details',
    category: 'Products',
  },
  'product.hide': {
    title: 'Product hidden by seller',
    summary: 'Seller hid a product from public listing',
    category: 'Products',
  },
  'product.review.create': {
    title: 'Product review created',
    summary: 'Buyer submitted a verified product review',
    category: 'Reviews',
  },
  'product.review.update': {
    title: 'Product review updated',
    summary: 'Buyer updated their product review',
    category: 'Reviews',
  },
  'product.review.delete': {
    title: 'Product review deleted',
    summary: 'Buyer soft-deleted their product review',
    category: 'Reviews',
  },
  'product.review.images.upload': {
    title: 'Review images uploaded',
    summary: 'Buyer uploaded images for a product review',
    category: 'Reviews',
  },
  'product.review.reply': {
    title: 'Seller replied to review',
    summary: 'Shop seller replied to a product review',
    category: 'Reviews',
  },
  'product.review.reply.delete': {
    title: 'Seller reply deleted',
    summary: 'Shop seller deleted their review reply',
    category: 'Reviews',
  },
  'admin.review.hide': {
    title: 'Review hidden',
    summary: 'Admin hid a product review from public listing',
    category: 'Reviews',
  },
  'admin.review.unhide': {
    title: 'Review unhidden',
    summary: 'Admin restored a product review to public listing',
    category: 'Reviews',
  },
  'product.unhide': {
    title: 'Product unhidden by seller',
    summary: 'Seller unhid a product and resubmitted it for admin review',
    category: 'Products',
  },
  'product.images.upload': {
    title: 'Product images uploaded',
    summary: 'Seller uploaded product gallery images (multipart)',
    category: 'Products',
  },
  'product.variant.create': {
    title: 'Product variant added',
    summary: 'Seller added a SKU variant to a product',
    category: 'Products',
  },
  'product.variant.images.upload': {
    title: 'Variant images uploaded',
    summary: 'Seller uploaded images for a product variant',
    category: 'Products',
  },
  'admin.product.approve': {
    title: 'Product approved',
    summary: 'Admin approved a product for public listing',
    category: 'Products',
  },
  'admin.product.reject': {
    title: 'Product rejected',
    summary: 'Admin rejected a product listing',
    category: 'Products',
  },
  'admin.product.hide': {
    title: 'Product hidden by admin',
    summary: 'Admin hid a product from public listing',
    category: 'Products',
  },
  'admin.category.create': {
    title: 'Category created',
    summary: 'Admin created a platform category',
    category: 'Catalog',
  },
  'admin.category.update': {
    title: 'Category updated',
    summary: 'Admin updated a platform category',
    category: 'Catalog',
  },
  'admin.backup.created': {
    title: 'Database backup queued',
    summary: 'Super Admin queued a full database backup',
    category: 'Compliance',
  },
  'admin.backup.started': {
    title: 'Database backup started',
    summary: 'Database backup worker started the backup process',
    category: 'Compliance',
  },
  'admin.backup.completed': {
    title: 'Database backup completed',
    summary: 'Database backup was uploaded to protected storage',
    category: 'Compliance',
  },
  'admin.backup.failed': {
    title: 'Database backup failed',
    summary: 'Database backup failed before it could be completed',
    category: 'Compliance',
  },
  'admin.backup.downloaded': {
    title: 'Database backup downloaded',
    summary: 'Super Admin downloaded a completed database backup',
    category: 'Compliance',
  },
  'admin.dsar.create': {
    title: 'Data deletion request created',
    summary: 'A data deletion request was submitted for review',
    category: 'Compliance',
  },
  'admin.dsar.approve': {
    title: 'Data deletion request approved',
    summary: 'An admin approved a data deletion request',
    category: 'Compliance',
  },
  'admin.dsar.reject': {
    title: 'Data deletion request rejected',
    summary: 'An admin rejected a data deletion request',
    category: 'Compliance',
  },
  'admin.dsar.execute': {
    title: 'User anonymized',
    summary: 'A Super Admin executed a data deletion request',
    category: 'Compliance',
  },
  'inventory.warehouse.create': {
    title: 'Warehouse created',
    summary: 'Seller created a new warehouse location',
    category: 'Inventory',
  },
  'inventory.variant.create': {
    title: 'SKU variant created',
    summary: 'Seller registered a new inventory SKU variant',
    category: 'Inventory',
  },
  'inventory.slip.create': {
    title: 'Inventory slip created',
    summary: 'Seller created a PENDING inventory slip',
    category: 'Inventory',
  },
  'inventory.slip.approve': {
    title: 'Inventory slip approved',
    summary: 'Seller/warehouse approved a slip — stock updated atomically',
    category: 'Inventory',
  },
  'inventory.slip.reject': {
    title: 'Inventory slip rejected',
    summary: 'Seller/warehouse rejected a slip — stock unchanged',
    category: 'Inventory',
  },
  'admin.inventory.slip.approve': {
    title: 'Inventory slip approved by admin',
    summary: 'Admin approved a slip — stock updated atomically',
    category: 'Inventory',
  },
  'admin.inventory.slip.reject': {
    title: 'Inventory slip rejected by admin',
    summary: 'Admin rejected a slip — stock unchanged',
    category: 'Inventory',
  },
  'admin.notification.create': {
    title: 'In-app notification sent',
    summary: 'Admin composed and sent an in-app notification',
    category: 'Notifications',
  },
};

function humanizeActionCode(action: string): string {
  return action
    .split('.')
    .map((part) => part.replace(/_/g, ' '))
    .join(' → ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function describeAuditAction(action: string): AuditActionCopy {
  const known = ACTION_COPY[action];
  if (known) {
    return known;
  }
  return {
    title: humanizeActionCode(action),
    summary: `System event: ${action}`,
    category: 'Other',
  };
}

export function describeAuditOutcome(outcome: string): string {
  return OUTCOME_LABEL[outcome] ?? outcome;
}
