import { MONEY_ACTION_PREFIXES, isMoneyAction, isMutatingAction } from './audit-actions';

describe('isMutatingAction', () => {
  it('includes system-changing actions', () => {
    expect(isMutatingAction('admin.user.lock')).toBe(true);
    expect(isMutatingAction('admin.shop.approve')).toBe(true);
    expect(isMutatingAction('product.create')).toBe(true);
    expect(isMutatingAction('auth.logout')).toBe(true);
    expect(isMutatingAction('auth.forgot_password.reset')).toBe(true);
    expect(isMutatingAction('user.password.change')).toBe(true);
    expect(isMutatingAction('wallet.transfer')).toBe(true);
    expect(isMutatingAction('wallet.withdraw.create')).toBe(true);
    expect(isMutatingAction('admin.notification.create')).toBe(true);
    expect(isMutatingAction('commission.referral.credit')).toBe(true);
  });

  it('excludes auth noise and mail notify failures', () => {
    expect(isMutatingAction('auth.login')).toBe(false);
    expect(isMutatingAction('auth.refresh')).toBe(false);
    expect(isMutatingAction('auth.register.start')).toBe(false);
    expect(isMutatingAction('auth.forgot_password.request')).toBe(false);
    expect(isMutatingAction('admin.shop.notify_mail')).toBe(false);
    expect(isMutatingAction('admin.product.notify_mail')).toBe(false);
  });

  it('persists the money actions that were only logged before (S1)', () => {
    for (const a of [
      'admin.commission.period.mark_paid',
      'fx.rates.update',
      'settlement.void_on_refund',
      'settlement.refund_after_payout',
    ]) {
      expect(isMutatingAction(a)).toBe(true);
      expect(isMoneyAction(a)).toBe(true);
    }
  });

  it('classifies money vs non-money actions for retention', () => {
    expect(isMoneyAction('admin.wallet.payout.approve')).toBe(true);
    expect(isMoneyAction('order.refund_obligation.open')).toBe(true);
    expect(isMoneyAction('admin.user.lock')).toBe(false);
    expect(isMoneyAction('auth.logout')).toBe(false);
  });

  it('every money prefix is persisted (a retained action must reach the DB)', () => {
    for (const prefix of MONEY_ACTION_PREFIXES) {
      expect({ prefix, persisted: isMutatingAction(`${prefix}anything.new`) }).toEqual({
        prefix,
        persisted: true,
      });
    }
  });
});
