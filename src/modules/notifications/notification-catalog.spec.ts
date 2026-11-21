import { NotificationType } from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import {
  catalogRolesForEntry,
  NOTIFICATION_CATALOG,
} from './notification-catalog';

describe('NOTIFICATION_CATALOG', () => {
  it('covers every NotificationType', () => {
    const missing = Object.values(NotificationType).filter(
      (type) => !NOTIFICATION_CATALOG[type],
    );
    expect(missing).toEqual([]);
  });

  it('locks system types and allows broadcast send targets', () => {
    expect(NOTIFICATION_CATALOG[NotificationType.COMMISSION_JOB_FAILED].mode).toBe(
      'system',
    );
    expect(
      catalogRolesForEntry(
        NOTIFICATION_CATALOG[NotificationType.COMMISSION_JOB_FAILED],
      ),
    ).toEqual([UserRole.ADMIN, UserRole.SUPER_ADMIN]);
    expect(
      NOTIFICATION_CATALOG[NotificationType.SYSTEM_ANNOUNCEMENT].mode,
    ).toBe('broadcast');
    expect(
      NOTIFICATION_CATALOG[NotificationType.SYSTEM_ANNOUNCEMENT]
        .allowedSendTargets,
    ).toEqual(expect.arrayContaining(['ALL', 'ROLE', 'USER']));
  });

  it('gives broadcast types readable catalog copy, not {title} placeholders', () => {
    const broadcast = [
      NotificationType.GENERIC,
      NotificationType.ADMIN_BROADCAST,
      NotificationType.SYSTEM_ANNOUNCEMENT,
      NotificationType.SYSTEM_MAINTENANCE,
    ];
    for (const type of broadcast) {
      const entry = NOTIFICATION_CATALOG[type];
      expect(entry.title).not.toMatch(/\{title\}/);
      expect(entry.body).not.toMatch(/\{body\}/);
      expect(entry.title.trim().length).toBeGreaterThan(0);
      expect(entry.body.trim().length).toBeGreaterThan(10);
    }
  });

  it('does not treat shop-scoped CS as platform CS', () => {
    expect(
      catalogRolesForEntry(NOTIFICATION_CATALOG[NotificationType.RMA_NEW]),
    ).toEqual([]);
    expect(
      NOTIFICATION_CATALOG[NotificationType.RMA_NEW].audience.some(
        (a) => a.kind === 'shopRole' && a.roles.includes(UserRole.CS),
      ),
    ).toBe(true);
  });

  it('targets shop owner, not every seller, for new orders', () => {
    expect(
      NOTIFICATION_CATALOG[NotificationType.ORDER_NEW].audience,
    ).toEqual([{ kind: 'actor', actor: 'shopOwner' }]);
  });

  it('includes platform CS on payment escalate/dispute, not shop CS', () => {
    expect(
      catalogRolesForEntry(
        NOTIFICATION_CATALOG[NotificationType.ORDER_PAYMENT_ESCALATED],
      ),
    ).toEqual([UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.CS]);
    expect(
      catalogRolesForEntry(
        NOTIFICATION_CATALOG[NotificationType.ORDER_PAYMENT_DISPUTED],
      ),
    ).toEqual([UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.CS]);
  });

  it('does not notify accountant on commission job failure', () => {
    expect(
      catalogRolesForEntry(
        NOTIFICATION_CATALOG[NotificationType.COMMISSION_JOB_FAILED],
      ),
    ).toEqual([UserRole.ADMIN, UserRole.SUPER_ADMIN]);
    expect(
      catalogRolesForEntry(
        NOTIFICATION_CATALOG[NotificationType.COMMISSION_JOB_FAILED],
      ),
    ).not.toContain(UserRole.ACCOUNTANT);
  });

  it('keeps reserved catalog types that have no domain dispatch in v1', () => {
    const reserved = [
      NotificationType.SHOP_BANK_INFO_SETUP,
      NotificationType.SHOP_BANK_INFO_REMINDER,
      NotificationType.COMMISSION_REFERRAL_TRIGGERED,
      NotificationType.MLM_REFERRAL_RATE_UPDATED,
    ];
    for (const type of reserved) {
      expect(NOTIFICATION_CATALOG[type].mode).toBe('system');
    }
  });

  it('C5: the dividend credit goes to the account owner only; the failed-settlement alert goes to the payout staff, never to a user', () => {
    const credited = NOTIFICATION_CATALOG[NotificationType.DIVIDEND_CREDITED];
    expect(credited.mode).toBe('system');
    expect(credited.audience).toEqual([{ kind: 'actor', actor: 'userId' }]);
    const failed = NOTIFICATION_CATALOG[NotificationType.DIVIDEND_SETTLEMENT_FAILED];
    expect(failed.mode).toBe('system');
    expect(catalogRolesForEntry(failed)).toEqual([UserRole.ACCOUNTANT, UserRole.ADMIN, UserRole.SUPER_ADMIN]);
  });
});
