import { isMutatingAction } from './audit-actions';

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
    expect(isMutatingAction('admin.wallet.payout.approve')).toBe(true);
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
});
