/**
 * Comprehensive RBAC matrix verification.
 * Validates every role has exactly the permissions defined in specs.
 */
import { Permission, PermissionScope } from '../constants/permissions';
import { UserRole } from '../constants/user-role';
import {
  clearRuntimePermissionOverrides,
  getRolePermissionScope,
} from './role-permission.matrix';

const N = PermissionScope.NONE;
const A = PermissionScope.ALL;
const S = PermissionScope.SELF;
const H = PermissionScope.SHOP;
const P = PermissionScope.APPROVE;

beforeEach(() => {
  clearRuntimePermissionOverrides();
});

afterEach(() => {
  clearRuntimePermissionOverrides();
});

function verifyRole(role: UserRole, expected: Array<[Permission, PermissionScope]>) {
  for (const [perm, scope] of expected) {
    it(`${role} → ${perm} = ${scope}`, () => {
      expect(getRolePermissionScope(role, perm)).toBe(scope);
    });
  }
}

describe('RBAC Matrix — GUEST', () => {
  verifyRole(UserRole.GUEST, [
    [Permission.REGISTER_BUYER, A],
    [Permission.VIEW_PROD_PUB, A],
    [Permission.VIEW_SHOP, A],
    [Permission.VIEW_REVIEW, A],
    [Permission.VIEW_LEADERBD, A],
    [Permission.VIEW_PROFILE, N],
    [Permission.CREATE_ORDER, N],
    [Permission.VIEW_WALLET, N],
    [Permission.MANAGE_STAFF, N],
  ]);
});

describe('RBAC Matrix — BUYER', () => {
  verifyRole(UserRole.BUYER, [
    // CAN do
    [Permission.VIEW_PROFILE, S],
    [Permission.EDIT_PROFILE, S],
    [Permission.SET_WALLET_PIN, S],
    [Permission.UPGRADE_SELLER, S],
    [Permission.CREATE_ORDER, S],
    [Permission.VIEW_ORDER, S],
    [Permission.CANCEL_ORDER, S],
    [Permission.PROCESS_RMA, S],
    [Permission.VIEW_WALLET, S],
    [Permission.TRANSFER_P2P, S],
    [Permission.CREATE_PAYOUT, S],
    [Permission.VIEW_TRANSACT, S],
    [Permission.GET_REF_LINK, S],
    [Permission.VIEW_MLM_TREE, S],
    [Permission.VIEW_MLM_COMSN, S],
    [Permission.CREATE_REVIEW, S],
    [Permission.CALC_LAND_COST, S],
    [Permission.VIEW_PROD_PUB, A],
    [Permission.VIEW_SHOP, A],
    [Permission.VIEW_REVIEW, A],
    [Permission.VIEW_LEADERBD, A],
    // CANNOT do
    [Permission.CREATE_PRODUCT, N],
    [Permission.VIEW_INVENTORY, N],
    [Permission.MANAGE_STAFF, N],
    [Permission.CONFIG_FEE, N],
    [Permission.APPROVE_SELLER, N],
    [Permission.DELETE_ACCOUNT, N],
    [Permission.MANAGE_CONTENT, N],
    [Permission.MODERATE_REVIEW, N],
    [Permission.VIEW_AUDIT_LOG, N],
    [Permission.VIEW_CUST_DATA, N],
  ]);
});

describe('RBAC Matrix — SELLER', () => {
  verifyRole(UserRole.SELLER, [
    // Shop-scoped
    [Permission.VIEW_PROD_BKG, H],
    [Permission.CREATE_PRODUCT, H],
    [Permission.EDIT_PRODUCT, H],
    [Permission.DELETE_PRODUCT, H],
    [Permission.EDIT_SHOP, H],
    [Permission.VIEW_INVENTORY, H],
    [Permission.ADD_INVENTORY, H],
    [Permission.EDIT_INVENTORY, H],
    [Permission.VIEW_ORDER, H],
    [Permission.UPDATE_ORDER, H],
    [Permission.CANCEL_ORDER, H],
    [Permission.PROCESS_RMA, H],
    [Permission.VIEW_TRANSACT, H],
    [Permission.PAYOUT_SELLER, H],
    [Permission.EXPORT_REPORT, H],
    [Permission.MANAGE_PROMO, H],
    [Permission.CALC_LAND_COST, H],
    [Permission.VIEW_CUST_DATA, H],
    [Permission.REPLY_REVIEW, H],
    // Self
    [Permission.VIEW_PROFILE, S],
    [Permission.SET_WALLET_PIN, S],
    [Permission.GET_REF_LINK, S],
    [Permission.VIEW_WALLET, S],
    [Permission.TRANSFER_P2P, S],
    [Permission.CREATE_PAYOUT, S],
    [Permission.CREATE_ORDER, S],
    [Permission.CREATE_REVIEW, S],
    [Permission.VIEW_MLM_TREE, S],
    [Permission.VIEW_MLM_COMSN, S],
    // All
    [Permission.VIEW_MKT_MAT, A],
    // Cannot
    [Permission.MANAGE_STAFF, N],
    [Permission.APPROVE_SELLER, N],
    [Permission.CONFIG_FEE, N],
    [Permission.APPROVE_PROMO, N],
    [Permission.MODERATE_REVIEW, N],
    [Permission.VIEW_AUDIT_LOG, N],
  ]);
});

describe('RBAC Matrix — WAREHOUSE', () => {
  verifyRole(UserRole.WAREHOUSE, [
    // All (cross-shop inventory access)
    [Permission.VIEW_PROD_BKG, A],
    [Permission.VIEW_INVENTORY, A],
    [Permission.ADD_INVENTORY, A],
    [Permission.EDIT_INVENTORY, A],
    [Permission.SYNC_INVENTORY, A],
    [Permission.WARN_INVENTORY, A],
    [Permission.VIEW_ORDER, A],
    [Permission.UPDATE_ORDER, A],
    [Permission.PROCESS_RMA, A],
    // Self
    [Permission.VIEW_PROFILE, S],
    // Cannot
    [Permission.CREATE_PRODUCT, N],
    [Permission.CREATE_ORDER, N],
    [Permission.CANCEL_ORDER, N],
    [Permission.VIEW_WALLET, N],
    [Permission.MANAGE_STAFF, N],
    [Permission.CONFIG_FEE, N],
    [Permission.MANAGE_PROMO, N],
    [Permission.VIEW_CUST_DATA, N],
    [Permission.VIEW_AUDIT_LOG, N],
    [Permission.VIEW_TRANSACT, N],
  ]);
});

describe('RBAC Matrix — CS (CSKH)', () => {
  verifyRole(UserRole.CS, [
    // All
    [Permission.VIEW_PROD_BKG, A],
    [Permission.VIEW_ORDER, A],
    [Permission.UPDATE_ORDER, A],
    [Permission.PROCESS_RMA, A],
    [Permission.VIEW_CUST_DATA, A],
    [Permission.VIEW_MKT_MAT, A],
    // Approve (requires confirmation)
    [Permission.CANCEL_ORDER, P],
    // Self
    [Permission.VIEW_PROFILE, S],
    // Cannot
    [Permission.CALC_LAND_COST, N], // logic sheet #37
    [Permission.CREATE_PRODUCT, N],
    [Permission.VIEW_INVENTORY, N],
    [Permission.CREATE_ORDER, N],
    [Permission.VIEW_WALLET, N],
    [Permission.MANAGE_STAFF, N],
    [Permission.CONFIG_FEE, N],
    [Permission.PAYOUT_SELLER, N],
    [Permission.VIEW_TRANSACT, N],
    [Permission.VIEW_AUDIT_LOG, N],
    [Permission.MANAGE_PROMO, N],
    [Permission.MODERATE_REVIEW, N],
  ]);
});

describe('RBAC Matrix — ACCOUNTANT', () => {
  verifyRole(UserRole.ACCOUNTANT, [
    // View / export (no mutations — Super Admin may restore writes via RBAC matrix)
    [Permission.VIEW_ORDER, A],
    [Permission.VIEW_TRANSACT, A],
    [Permission.PAYOUT_SELLER, P],
    [Permission.EXPORT_REPORT, A],
    [Permission.VIEW_USERS, A],
    [Permission.VIEW_MLM_TREE, A],
    [Permission.VIEW_MLM_COMSN, A],
    [Permission.VIEW_WALLET, A],
    [Permission.VIEW_CUST_DATA, A],
    [Permission.VIEW_LEADERBD, A],
    [Permission.CALC_LAND_COST, A],
    [Permission.APPROVE_PAYOUT, P],
    [Permission.CONFIG_FEE, P],
    [Permission.CONFIG_PAYMENT, P],
    [Permission.CONFIG_MLM, P],
    [Permission.MANAGE_DIVIDEND_SLOTS, N], // reads the dividend, never writes slots
    // Phase 1 (A2): mark-paid is Accountant's approval action
    [Permission.APPROVE_MLM, P],
    [Permission.VIEW_PROFILE, S],
    [Permission.EDIT_PROFILE, S],
    // Cannot mutate funds, payouts, RMA, or run settlement jobs
    [Permission.VIEW_AUDIT_LOG, N], // logic sheet #37
    [Permission.PROCESS_PAYOUT, N],
    [Permission.PROCESS_RMA, N],
    [Permission.ADJUST_POINTS, N],
    [Permission.CREATE_PRODUCT, N],
    [Permission.CREATE_ORDER, N],
    [Permission.UPDATE_ORDER, N],
    [Permission.CANCEL_ORDER, N],
    [Permission.MANAGE_STAFF, N],
    [Permission.MANAGE_CONTENT, N],
    [Permission.MODERATE_REVIEW, N],
  ]);
});

describe('RBAC Matrix — ADMIN', () => {
  verifyRole(UserRole.ADMIN, [
    // All
    [Permission.VIEW_PROFILE, A],
    [Permission.VIEW_PROD_BKG, A],
    [Permission.CREATE_PRODUCT, A],
    [Permission.EDIT_PRODUCT, A],
    [Permission.VIEW_INVENTORY, A],
    [Permission.SYNC_INVENTORY, A],
    [Permission.VIEW_ORDER, A],
    [Permission.CREATE_ORDER, A],
    [Permission.UPDATE_ORDER, A],
    [Permission.CANCEL_ORDER, A],
    [Permission.PROCESS_RMA, A],
    [Permission.VIEW_TRANSACT, A],
    [Permission.EXPORT_REPORT, A],
    [Permission.VIEW_USERS, A],
    [Permission.MANAGE_STAFF, A],
    [Permission.VIEW_AUDIT_LOG, A],
    [Permission.MANAGE_CONTENT, A],
    [Permission.MANAGE_PROMO, A],
    [Permission.VIEW_MKT_MAT, A],
    [Permission.VIEW_WALLET, A],
    [Permission.VIEW_MLM_TREE, A],
    [Permission.VIEW_MLM_COMSN, A],
    [Permission.VIEW_CUST_DATA, A],
    [Permission.MODERATE_REVIEW, A],
    [Permission.REPLY_REVIEW, A],
    [Permission.CALC_LAND_COST, A],
    [Permission.EDIT_SHOP, A],
    [Permission.VIEW_LEADERBD, A],
    [Permission.SEND_NOTIFICATION, A],
    // Approve (dual-control with Super Admin)
    [Permission.APPROVE_SELLER, P],
    [Permission.APPROVE_PRODUCT, P],
    [Permission.DELETE_PRODUCT, P],
    [Permission.APPROVE_PROMO, P],
    [Permission.ADD_INVENTORY, P],
    [Permission.EDIT_INVENTORY, P],
    [Permission.SUSPEND_SHOP, P],
    [Permission.ASSIGN_ROLES, P],
    [Permission.CONFIG_SYS, P],
    [Permission.BACKUP_RESTORE, P],
    [Permission.PAYOUT_SELLER, P],
    [Permission.APPROVE_PAYOUT, P],
    [Permission.DELETE_ORDER, P],
    [Permission.PROCESS_DSAR, P],
    [Permission.ADJUST_POINTS, P],
    [Permission.MANAGE_BANNED, P],
    // Cannot
    [Permission.CONFIG_FEE, N],
    // Phase 1 (A2): commission period mark-paid moved from Admin to Accountant
    [Permission.APPROVE_MLM, N],
    [Permission.CONFIG_PAYMENT, N],
    [Permission.CONFIG_MLM, N],
    [Permission.MANAGE_DIVIDEND_SLOTS, A], // customer Q4: admin sets and transfers slots (rates / settings / run stay SUPER_ADMIN)
    [Permission.CONFIG_SECURE, N],
    [Permission.PROCESS_PAYOUT, N],
    [Permission.UPGRADE_SELLER, N],
    [Permission.TRANSFER_P2P, N],
    [Permission.CREATE_PAYOUT, N],
  ]);
});

describe('RBAC Matrix — SUPER_ADMIN', () => {
  verifyRole(UserRole.SUPER_ADMIN, [
    // Everything ALL
    [Permission.VIEW_PROFILE, A],
    [Permission.EDIT_PROFILE, A],
    [Permission.DELETE_ACCOUNT, A],
    [Permission.APPROVE_SELLER, A],
    [Permission.EDIT_SHOP, A],
    [Permission.SUSPEND_SHOP, A],
    [Permission.CREATE_PRODUCT, A],
    [Permission.EDIT_PRODUCT, A],
    [Permission.DELETE_PRODUCT, A],
    [Permission.APPROVE_PRODUCT, A],
    [Permission.VIEW_INVENTORY, A],
    [Permission.ADD_INVENTORY, A],
    [Permission.EDIT_INVENTORY, A],
    [Permission.VIEW_ORDER, A],
    [Permission.CREATE_ORDER, A],
    [Permission.UPDATE_ORDER, A],
    [Permission.CANCEL_ORDER, A],
    [Permission.DELETE_ORDER, A],
    [Permission.PROCESS_RMA, A],
    [Permission.VIEW_TRANSACT, A],
    [Permission.PAYOUT_SELLER, A],
    [Permission.CONFIG_FEE, A],
    [Permission.CONFIG_PAYMENT, A],
    [Permission.EXPORT_REPORT, A],
    [Permission.CONFIG_MLM, A],
    [Permission.MANAGE_DIVIDEND_SLOTS, A],
    [Permission.APPROVE_MLM, A],
    [Permission.VIEW_WALLET, A],
    [Permission.TRANSFER_P2P, A],
    [Permission.CREATE_PAYOUT, A],
    [Permission.APPROVE_PAYOUT, A],
    [Permission.PROCESS_PAYOUT, A],
    [Permission.VIEW_USERS, A],
    [Permission.MANAGE_STAFF, A],
    [Permission.ASSIGN_ROLES, A],
    [Permission.VIEW_AUDIT_LOG, A],
    [Permission.CONFIG_SYS, A],
    [Permission.BACKUP_RESTORE, A],
    [Permission.CONFIG_SECURE, A],
    [Permission.MANAGE_CONTENT, A],
    [Permission.MANAGE_PROMO, A],
    [Permission.APPROVE_PROMO, A],
    [Permission.VIEW_CUST_DATA, A],
    [Permission.PROCESS_DSAR, A],
    [Permission.MODERATE_REVIEW, A],
    [Permission.ADJUST_POINTS, A],
    [Permission.CALC_LAND_COST, A],
    [Permission.VIEW_MKT_MAT, A],
    [Permission.SET_WALLET_PIN, A],
    [Permission.UPGRADE_SELLER, A],
    [Permission.REGISTER_BUYER, A],
    [Permission.VIEW_MLM_TREE, A],
    [Permission.VIEW_MLM_COMSN, A],
    [Permission.CREATE_REVIEW, A],
    [Permission.VIEW_REVIEW, A],
    [Permission.REPLY_REVIEW, A],
    [Permission.SEND_NOTIFICATION, A],
  ]);
});
