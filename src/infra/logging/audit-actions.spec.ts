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

  it('C5: every dividend settlement action is persisted and a money action', () => {
    for (const a of ['start', 'item_credited', 'item_skipped', 'item_failed', 'completed', 'failed', 'run']) {
      expect(isMutatingAction(`admin.dividend.settlement.${a}`)).toBe(true);
      expect(isMoneyAction(`admin.dividend.settlement.${a}`)).toBe(true);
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

  it('M1: commission runs, refund and payment decisions, ranks and payout destinations are money actions', () => {
    for (const a of [
      'admin.mlm.commissions.run_monthly',
      'admin.mlm.commissions.run_quarterly',
      'admin.mlm.commissions.flush_pending',
      'admin.mlm.referral_rate.set',
      'admin.mlm.rank.set',
      'admin.dividend.rate.create',
      'admin.dividend.slots.set',
      'admin.dividend.slots.transfer',
      'admin.mlm.rank_config.update',
      'admin.mlm.ranks.reconcile',
      'mlm.rank.auto_promote',
      'rma.approve',
      'rma.refund_proof.upload',
      'rma.force_complete',
      'order.payment.confirm',
      'order.auto_cancel_stale_bill',
      'order.payment.force_paid',
      'order.sales_eligible',
      'shop.bank_info.update',
      'shop.payment_qr.update',
      'wallet.transfer',
      'wallet.withdraw.create',
    ]) {
      expect({ a, money: isMoneyAction(a), persisted: isMutatingAction(a) }).toEqual({
        a,
        money: true,
        persisted: true,
      });
    }
  });

  it('pins the exact prefix list so dropping one is caught', () => {
    expect([...MONEY_ACTION_PREFIXES].sort()).toEqual(
      [
        'admin.wallet.',
        'admin.commission.',
        'admin.finance.',
        'admin.order.',
        'wallet.',
        'commission.',
        'finance.',
        'fx.',
        'settlement.',
        'order.refund_obligation.',
        'order.refund_case.',
        'admin.export.',
        'admin.mlm.commissions.',
        'admin.mlm.referral_rate.',
        'admin.mlm.rank',
        'admin.dividend.',
        'mlm.rank.',
        'rma.',
        'order.payment.',
        'order.auto_cancel_stale_bill',
        'order.sales_eligible',
        'shop.bank_info.',
        'shop.payment_qr.',
      ].sort(),
    );
  });

  it('C2: refund case transitions and accounting exports are persisted AND kept as money evidence', () => {
    for (const a of [
      'order.refund_case.open', 'order.refund_case.seller_mark_paid', 'order.refund_case.buyer_confirm',
      'order.refund_case.buyer_dispute', 'order.refund_case.auto_close', 'order.refund_case.admin_override', 'order.refund_case.rma_sync',
      'admin.export.refund_cases', 'admin.export.commission_ledger', 'admin.export.wallet_transactions.completed',
    ]) {
      expect({ a, mutating: isMutatingAction(a), money: isMoneyAction(a) }).toEqual({ a, mutating: true, money: true });
    }
  });

  it('non-money mutating actions stay generic', () => {
    for (const a of ['admin.user.lock', 'order.status.update', 'shop.apply', 'product.create', 'auth.logout']) {
      expect(isMoneyAction(a)).toBe(false);
    }
  });
});
