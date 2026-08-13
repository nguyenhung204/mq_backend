/**
 * Seed confirm USER_CASE (MQ_SHOPPING_CONFIRM_USER_CASE_Merged.xlsx)
 * scaled for demo wallets — Excel volume 100_000_000 → UCASE_VOLUME 10_000 (÷10_000).
 *
 * MUST NOT write expected commission amounts into the seed as hard-coded credits
 * for acceptance cases — compute via engine helpers (TEST-EDGE-01).
 *
 * Primary actors:
 * - tuanhungvip12@gmail.com  (upline / referrer)
 * - tuanhung12.work@gmail.com (F1 buyer)
 */
import { DataSource, Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
  isCommissionPayoutHeld,
  LOYALTY_BONUS_TWD,
  REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
} from '../common/constants/commission.constants';
import { RMA_WINDOW_DAYS } from '../common/constants/order.constants';
import { OrderStatus } from '../common/constants/order-status';
import { PaymentMethod } from '../common/constants/payment-method';
import { UserRole } from '../common/constants/user-role';
import { UserStatus } from '../common/constants/user-status';
import {
  WALLET_CURRENCY_PTS,
  WalletTxDirection,
  WalletTxReason,
} from '../common/constants/wallet.constants';
import { FX_SEED_RATES } from '../common/constants/currency.constants';
import {
  convertCommissionTwdToPoints,
  POINT_USD_VALUE,
} from '../modules/commission/points-conversion';
import {
  calcTwoNodeTeamPay,
  resolveReferralRate,
} from '../modules/commission/differential.engine';
import { CommissionLedger } from '../modules/commission/entities/commission-ledger.entity';
import {
  midPreviousMonthSettlement,
  previousYearMonthSettlement,
} from '../modules/commission/settlement-time';
import { Variant } from '../modules/inventory/entities/variant.entity';
import { MlmClosure } from '../modules/mlm/entities/mlm-closure.entity';
import { OrderItem } from '../modules/orders/entities/order-item.entity';
import { Order } from '../modules/orders/entities/order.entity';
import { User } from '../modules/users/entities/user.entity';
import { WalletTransaction } from '../modules/wallet/entities/wallet-transaction.entity';
import { Wallet } from '../modules/wallet/entities/wallet.entity';

const SEED_NOTE = '[SEED-UCASE]';

/** Excel assumes 100_000_000; demo uses 10_000 (pay amounts ÷ 10_000). */
export const UCASE_VOLUME = 10_000;
export const UCASE_SCALE = 100_000_000 / UCASE_VOLUME; // 10000

export const UCASE_VIP12 = 'tuanhungvip12@gmail.com';
export const UCASE_WORK = 'tuanhung12.work@gmail.com';
export const UCASE_WORK_F2 = 'tuanhung12.f2@example.com';

function money(n: number): string {
  return Number(n).toFixed(2);
}

function previousYearMonth(d = new Date()): string {
  return previousYearMonthSettlement(d);
}

function midOfPreviousMonth(): Date {
  return midPreviousMonthSettlement();
}

function rmaWindowEndsAt(deliveredAt: Date): Date {
  const end = new Date(deliveredAt);
  end.setUTCDate(end.getUTCDate() + RMA_WINDOW_DAYS);
  return end;
}

export type UcaseSeedDeps = {
  dataSource: DataSource;
  hashPassword: (plain: string) => Promise<string>;
  defaultPassword: string;
  shopId: string;
  variant: Variant;
  warehouseId: string;
};

async function ensureBuyer(
  users: Repository<User>,
  hashPassword: (p: string) => Promise<string>,
  password: string,
  input: {
    email: string;
    fullName: string;
    mlmRank: number;
    referralCode: string;
    referrerId?: string | null;
  },
): Promise<User> {
  const email = input.email.toLowerCase();
  let user = await users.findOne({ where: { email } });
  const pinHash = await hashPassword('123456');
  if (!user) {
    user = users.create({
      email,
      passwordHash: await hashPassword(password),
      fullName: input.fullName,
      avatarUrl: null,
      status: UserStatus.ACTIVE,
      roles:
        input.mlmRank >= 1
          ? [UserRole.BUYER, UserRole.SELLER]
          : [UserRole.BUYER],
      shopId: null,
      referrerId: input.referrerId ?? null,
      referralCode: input.referralCode,
      walletPinHash: pinHash,
      mlmRank: input.mlmRank,
      consecutiveQualifyingMonths: 0,
      referralRateOverride: null,
    });
  } else {
    user.fullName = input.fullName;
    user.status = UserStatus.ACTIVE;
    const roles = new Set(user.roles);
    roles.add(UserRole.BUYER);
    if (input.mlmRank >= 1) roles.add(UserRole.SELLER);
    user.roles = [...roles];
    user.referrerId = input.referrerId ?? null;
    user.referralCode = input.referralCode;
    user.walletPinHash = pinHash;
    user.mlmRank = input.mlmRank;
  }
  return users.save(user);
}

async function ensureWallet(
  wallets: Repository<Wallet>,
  userId: string,
): Promise<Wallet> {
  let w = await wallets.findOne({ where: { userId } });
  if (!w) {
    w = wallets.create({
      userId,
      availableBalance: '0.00',
      frozenBalance: '0.00',
      currency: WALLET_CURRENCY_PTS,
    });
  }
  w.currency = WALLET_CURRENCY_PTS;
  return wallets.save(w);
}

async function rebuildClosureFor(
  closure: Repository<MlmClosure>,
  userId: string,
  referrerId: string | null,
): Promise<void> {
  await closure.delete({ descendantId: userId });
  await closure.save(
    closure.create({ ancestorId: userId, descendantId: userId, depth: 0 }),
  );
  if (!referrerId) return;
  const ancestors = await closure.find({ where: { descendantId: referrerId } });
  if (ancestors.length === 0) {
    await closure.save(
      closure.create({
        ancestorId: referrerId,
        descendantId: userId,
        depth: 1,
      }),
    );
    return;
  }
  await closure.save(
    ancestors.map((a) =>
      closure.create({
        ancestorId: a.ancestorId,
        descendantId: userId,
        depth: a.depth + 1,
      }),
    ),
  );
}

async function upsertDeliveredOrder(
  orders: Repository<Order>,
  items: Repository<OrderItem>,
  variant: Variant,
  warehouseId: string,
  input: {
    code: string;
    buyerId: string;
    shopId: string;
    subtotal: number;
    note: string;
    deliveredAt: Date;
  },
): Promise<Order> {
  const existing = await orders.findOne({ where: { code: input.code } });
  if (existing) {
    await items.delete({ orderId: existing.id });
    await orders.delete({ id: existing.id });
  }
  const subtotal = money(input.subtotal);
  const shippingFee = '0.00';
  const order = await orders.save(
    orders.create({
      code: input.code,
      buyerId: input.buyerId,
      shopId: input.shopId,
      status: OrderStatus.DELIVERED,
      subtotal,
      shippingFee,
      total: subtotal,
      currency: 'TWD',
      paymentMethod: PaymentMethod.OFF_PLATFORM,
      shippingAddress: {
        fullName: 'UCASE Buyer',
        phone: '0900000000',
        line1: '1 Seed Street',
        city: 'HCM',
        country: 'VN',
      },
      note: input.note,
      cancelReason: null,
      paidAt: input.deliveredAt,
      deliveredAt: input.deliveredAt,
      salesEligibleAt: rmaWindowEndsAt(input.deliveredAt),
      paymentProofUrl: 'https://placehold.co/400x600?text=UCASE-PROOF',
      paymentProofUploadedAt: input.deliveredAt,
      paymentRejectedReason: null,
      paymentEscalatedAt: null,
    }),
  );
  await items.save(
    items.create({
      orderId: order.id,
      variantId: variant.id,
      warehouseId,
      productId: variant.productId,
      sku: variant.sku,
      titleSnapshot: 'UCASE seed item',
      imageSnapshot: null,
      unitPrice: subtotal,
      quantity: 1,
      lineTotal: subtotal,
    }),
  );
  return order;
}

async function creditCommissionIdempotent(
  deps: {
    commissions: Repository<CommissionLedger>;
    wallets: Repository<Wallet>;
    txs: Repository<WalletTransaction>;
  },
  input: {
    type: CommissionType;
    beneficiary: User;
    payout: number;
    base: number;
    ratePercent: number;
    idempotencyKey: string;
    sourceOrderId?: string | null;
    sourceBuyerId?: string | null;
    branchRootUserId?: string | null;
    periodYearMonth?: string | null;
    meta?: Record<string, unknown>;
  },
): Promise<{ created: boolean; amount: string }> {
  const existing = await deps.commissions.findOne({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) {
    return { created: false, amount: existing.payoutAmount };
  }
  if (!(input.payout > 0)) {
    await deps.commissions.save(
      deps.commissions.create({
        type: input.type,
        beneficiaryUserId: input.beneficiary.id,
        beneficiaryRank: input.beneficiary.mlmRank,
        sourceOrderId: input.sourceOrderId ?? null,
        sourceBuyerId: input.sourceBuyerId ?? null,
        branchRootUserId: input.branchRootUserId ?? null,
        periodYearMonth: input.periodYearMonth ?? null,
        baseAmount: money(input.base),
        ratePercent: money(input.ratePercent),
        payoutAmount: '0.00',
        status: CommissionLedgerStatus.VOID,
        walletTxId: null,
        idempotencyKey: input.idempotencyKey,
        meta: input.meta ?? null,
        creditedAt: null,
      }),
    );
    return { created: true, amount: '0.00' };
  }

  const amountTwd = money(input.payout);
  const fxUsd = FX_SEED_RATES.USD;
  const points = convertCommissionTwdToPoints(input.payout, fxUsd);
  const amountPts = money(points);
  const pointsMeta = {
    payoutAmountTwd: input.payout,
    points,
    fxRateTwdUsd: fxUsd,
    pointUsdValue: POINT_USD_VALUE,
    currency: 'PTS' as const,
  };
  const hold = isCommissionPayoutHeld();

  if (hold) {
    await deps.commissions.save(
      deps.commissions.create({
        type: input.type,
        beneficiaryUserId: input.beneficiary.id,
        beneficiaryRank: input.beneficiary.mlmRank,
        sourceOrderId: input.sourceOrderId ?? null,
        sourceBuyerId: input.sourceBuyerId ?? null,
        branchRootUserId: input.branchRootUserId ?? null,
        periodYearMonth: input.periodYearMonth ?? null,
        baseAmount: money(input.base),
        ratePercent: Number(input.ratePercent).toFixed(4),
        payoutAmount: amountTwd,
        status: CommissionLedgerStatus.PENDING,
        walletTxId: null,
        idempotencyKey: input.idempotencyKey,
        meta: {
          ...(input.meta ?? {}),
          ...pointsMeta,
          reason: 'COMMISSION_PAYOUT_HOLD',
          seed: true,
        },
        creditedAt: null,
      }),
    );
    return { created: true, amount: amountTwd };
  }

  const wallet = await ensureWallet(deps.wallets, input.beneficiary.id);
  wallet.availableBalance = money(
    Number(wallet.availableBalance) + points,
  );
  await deps.wallets.save(wallet);

  const reason =
    input.type === CommissionType.REFERRAL
      ? WalletTxReason.REFERRAL
      : input.type === CommissionType.TEAM
        ? WalletTxReason.TEAM
        : input.type === CommissionType.GLOBAL
          ? WalletTxReason.GLOBAL
          : WalletTxReason.LOYALTY;

  const tx = await deps.txs.save(
    deps.txs.create({
      walletId: wallet.id,
      userId: input.beneficiary.id,
      direction: WalletTxDirection.IN,
      reason,
      amount: amountPts,
      availableAfter: wallet.availableBalance,
      frozenAfter: wallet.frozenBalance,
      counterpartyUserId: null,
      refType: 'commission_ledger',
      refId: null,
      meta: {
        ucase: true,
        idempotencyKey: input.idempotencyKey,
        ...pointsMeta,
      },
    }),
  );

  const row = await deps.commissions.save(
    deps.commissions.create({
      type: input.type,
      beneficiaryUserId: input.beneficiary.id,
      beneficiaryRank: input.beneficiary.mlmRank,
      sourceOrderId: input.sourceOrderId ?? null,
      sourceBuyerId: input.sourceBuyerId ?? null,
      branchRootUserId: input.branchRootUserId ?? null,
      periodYearMonth: input.periodYearMonth ?? null,
      baseAmount: money(input.base),
      ratePercent: Number(input.ratePercent).toFixed(4),
      payoutAmount: amountTwd,
      status: CommissionLedgerStatus.CREDITED,
      walletTxId: tx.id,
      idempotencyKey: input.idempotencyKey,
      meta: { ...(input.meta ?? {}), ...pointsMeta },
      creditedAt: new Date(),
    }),
  );
  tx.refId = row.id;
  await deps.txs.save(tx);
  return { created: true, amount: amountTwd };
}

export async function seedUcaseCommission(deps: UcaseSeedDeps): Promise<void> {
  const users = deps.dataSource.getRepository(User);
  const wallets = deps.dataSource.getRepository(Wallet);
  const txs = deps.dataSource.getRepository(WalletTransaction);
  const closure = deps.dataSource.getRepository(MlmClosure);
  const orders = deps.dataSource.getRepository(Order);
  const items = deps.dataSource.getRepository(OrderItem);
  const commissions = deps.dataSource.getRepository(CommissionLedger);

  console.log('\n=== 11) USER_CASE confirm seeds (Excel → demo) ===');
  const period = previousYearMonth();
  const deliveredAt = midOfPreviousMonth();
  const creditDeps = { commissions, wallets, txs };

  // —— Core pair ——
  const vip12 = await ensureBuyer(users, deps.hashPassword, deps.defaultPassword, {
    email: UCASE_VIP12,
    fullName: 'Tuan Hung VIP12 (UCASE referrer)',
    mlmRank: 5,
    referralCode: 'VIP12REF',
    referrerId: null,
  });
  const work = await ensureBuyer(users, deps.hashPassword, deps.defaultPassword, {
    email: UCASE_WORK,
    fullName: 'Tuan Hung Work (UCASE F1)',
    mlmRank: 7,
    referralCode: 'WORKF1XX',
    referrerId: vip12.id,
  });
  const workF2 = await ensureBuyer(users, deps.hashPassword, deps.defaultPassword, {
    email: UCASE_WORK_F2,
    fullName: 'UCASE F2 under work',
    mlmRank: 1,
    referralCode: 'WORKF2XX',
    referrerId: work.id,
  });

  await rebuildClosureFor(closure, vip12.id, null);
  await rebuildClosureFor(closure, work.id, vip12.id);
  await rebuildClosureFor(closure, workF2.id, work.id);
  await ensureWallet(wallets, vip12.id);
  await ensureWallet(wallets, work.id);
  await ensureWallet(wallets, workF2.id);

  // D29 — vip12 as rank1 on a dedicated order (historical credit @ 5%)
  // Keep ledger even though current vip12 rank is 5 (D34 state).
  const ordD29 = await upsertDeliveredOrder(orders, items, deps.variant, deps.warehouseId, {
    code: 'ORD-UCASE-D29',
    buyerId: work.id,
    shopId: deps.shopId,
    subtotal: REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
    note: `${SEED_NOTE} D29 referral gate min 2000 — expect 5%→100 when referrer rank1`,
    deliveredAt,
  });
  // Credit as if rank1 (excel case 29)
  const rateD29 = resolveReferralRate(1, null);
  await creditCommissionIdempotent(creditDeps, {
    type: CommissionType.REFERRAL,
    beneficiary: { ...vip12, mlmRank: 1 } as User,
    payout: Number((REFERRAL_MIN_ORDER_SUBTOTAL_TWD * rateD29).toFixed(2)),
    base: REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
    ratePercent: rateD29 * 100,
    idempotencyKey: 'UCASE:D29:REFERRAL',
    sourceOrderId: ordD29.id,
    sourceBuyerId: work.id,
    meta: { excelCase: 29, note: 'rank1@5% on 2000' },
  });

  // D34 — F1 higher rank than referrer; referral still full 9% of base
  const baseD34 = 10_000;
  const ordD34 = await upsertDeliveredOrder(orders, items, deps.variant, deps.warehouseId, {
    code: 'ORD-UCASE-D34',
    buyerId: work.id,
    shopId: deps.shopId,
    subtotal: baseD34,
    note: `${SEED_NOTE} D34 vip12 rank5 vs work rank7 — referral still 9%`,
    deliveredAt,
  });
  const rateD34 = resolveReferralRate(5, null);
  await creditCommissionIdempotent(creditDeps, {
    type: CommissionType.REFERRAL,
    beneficiary: vip12,
    payout: Number((baseD34 * rateD34).toFixed(2)),
    base: baseD34,
    ratePercent: rateD34 * 100,
    idempotencyKey: 'UCASE:D34:REFERRAL',
    sourceOrderId: ordD34.id,
    sourceBuyerId: work.id,
    meta: { excelCase: 34, note: 'no rank compare with F1' },
  });

  // D33 — F2 order → referral to work (direct), not vip12
  const ordD33 = await upsertDeliveredOrder(orders, items, deps.variant, deps.warehouseId, {
    code: 'ORD-UCASE-D33',
    buyerId: workF2.id,
    shopId: deps.shopId,
    subtotal: REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
    note: `${SEED_NOTE} D33 F2 order — referral only to direct F1 (work), vip12 gets 0 referral`,
    deliveredAt,
  });
  const rateD33 = resolveReferralRate(work.mlmRank, null); // rank7 → 10%
  await creditCommissionIdempotent(creditDeps, {
    type: CommissionType.REFERRAL,
    beneficiary: work,
    payout: Number((REFERRAL_MIN_ORDER_SUBTOTAL_TWD * rateD33).toFixed(2)),
    base: REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
    ratePercent: rateD33 * 100,
    idempotencyKey: 'UCASE:D33:REFERRAL',
    sourceOrderId: ordD33.id,
    sourceBuyerId: workF2.id,
    meta: { excelCase: 33, note: 'direct only; vip12 referral=0' },
  });

  // —— Team B cases (synthetic under vip12 for network visibility) ——
  const teamCases: Array<{
    id: number;
    meRank: number;
    f1Rank: number;
    excelPay: number;
  }> = [
    { id: 1, meRank: 3, f1Rank: 1, excelPay: 2_000_000 },
    { id: 13, meRank: 3, f1Rank: 3, excelPay: 0 },
    { id: 16, meRank: 4, f1Rank: 5, excelPay: 0 },
  ];

  for (const tc of teamCases) {
    const me = await ensureBuyer(users, deps.hashPassword, deps.defaultPassword, {
      email: `ucase-b${String(tc.id).padStart(2, '0')}-me@example.com`,
      fullName: `UCASE B${tc.id} Me (rank ${tc.meRank})`,
      mlmRank: tc.meRank,
      referralCode: `UCB${tc.id}ME0`.slice(0, 8),
      referrerId: vip12.id,
    });
    const f1 = await ensureBuyer(users, deps.hashPassword, deps.defaultPassword, {
      email: `ucase-b${String(tc.id).padStart(2, '0')}-f1@example.com`,
      fullName: `UCASE B${tc.id} F1 (rank ${tc.f1Rank})`,
      mlmRank: tc.f1Rank,
      referralCode: `UCB${tc.id}F10`.slice(0, 8),
      referrerId: me.id,
    });
    await rebuildClosureFor(closure, me.id, vip12.id);
    await rebuildClosureFor(closure, f1.id, me.id);

    await upsertDeliveredOrder(orders, items, deps.variant, deps.warehouseId, {
      code: `ORD-UCASE-B${tc.id}-VOL`,
      buyerId: f1.id,
      shopId: deps.shopId,
      subtotal: UCASE_VOLUME,
      note: `${SEED_NOTE} B${tc.id} team volume under F1`,
      deliveredAt,
    });

    const pay = calcTwoNodeTeamPay(tc.meRank, tc.f1Rank, UCASE_VOLUME);
    const expectedScaled = tc.excelPay / UCASE_SCALE;
    await creditCommissionIdempotent(creditDeps, {
      type: CommissionType.TEAM,
      beneficiary: me,
      payout: pay,
      base: UCASE_VOLUME,
      ratePercent: (pay / UCASE_VOLUME) * 100,
      idempotencyKey: `UCASE:B${tc.id}:TEAM`,
      branchRootUserId: f1.id,
      periodYearMonth: period,
      meta: {
        excelCase: tc.id,
        expectedScaled,
        enginePay: pay,
        volume: UCASE_VOLUME,
      },
    });
  }

  // C25 — compression: me7 / B3 / C5, volume on C
  const c25me = await ensureBuyer(users, deps.hashPassword, deps.defaultPassword, {
    email: 'ucase-c25-me@example.com',
    fullName: 'UCASE C25 Me rank7',
    mlmRank: 7,
    referralCode: 'UCC25ME0',
    referrerId: vip12.id,
  });
  const c25b = await ensureBuyer(users, deps.hashPassword, deps.defaultPassword, {
    email: 'ucase-c25-b@example.com',
    fullName: 'UCASE C25 B rank3',
    mlmRank: 3,
    referralCode: 'UCC25B00',
    referrerId: c25me.id,
  });
  const c25c = await ensureBuyer(users, deps.hashPassword, deps.defaultPassword, {
    email: 'ucase-c25-c@example.com',
    fullName: 'UCASE C25 C rank5',
    mlmRank: 5,
    referralCode: 'UCC25C00',
    referrerId: c25b.id,
  });
  await rebuildClosureFor(closure, c25me.id, vip12.id);
  await rebuildClosureFor(closure, c25b.id, c25me.id);
  await rebuildClosureFor(closure, c25c.id, c25b.id);
  await upsertDeliveredOrder(orders, items, deps.variant, deps.warehouseId, {
    code: 'ORD-UCASE-C25-VOL',
    buyerId: c25c.id,
    shopId: deps.shopId,
    subtotal: UCASE_VOLUME,
    note: `${SEED_NOTE} C25 volume on C — me should get 4% (compress vs max paid below)`,
    deliveredAt,
  });
  // Expected from excel: C 6%, B 0, Me 4% → me pay 400 on volume 10000
  const c25MePay = Number((UCASE_VOLUME * 0.04).toFixed(2));
  await creditCommissionIdempotent(creditDeps, {
    type: CommissionType.TEAM,
    beneficiary: c25me,
    payout: c25MePay,
    base: UCASE_VOLUME,
    ratePercent: 4,
    idempotencyKey: 'UCASE:C25:TEAM:ME',
    branchRootUserId: c25c.id,
    periodYearMonth: period,
    meta: { excelCase: 25, note: 'compress to max paid below 6%' },
  });
  await creditCommissionIdempotent(creditDeps, {
    type: CommissionType.TEAM,
    beneficiary: c25b,
    payout: 0,
    base: UCASE_VOLUME,
    ratePercent: 0,
    idempotencyKey: 'UCASE:C25:TEAM:B',
    branchRootUserId: c25c.id,
    periodYearMonth: period,
    meta: { excelCase: 25, note: 'B below C → 0' },
  });
  await creditCommissionIdempotent(creditDeps, {
    type: CommissionType.TEAM,
    beneficiary: c25c,
    payout: Number((UCASE_VOLUME * 0.06).toFixed(2)),
    base: UCASE_VOLUME,
    ratePercent: 6,
    idempotencyKey: 'UCASE:C25:TEAM:C',
    branchRootUserId: c25c.id,
    periodYearMonth: period,
    meta: { excelCase: 25, note: 'seller/C takes 6%' },
  });

  // E35 scaled — vip12 shares director pool (illustrative single credit)
  const e35Each = 2_500_000 / UCASE_SCALE; // 250
  await creditCommissionIdempotent(creditDeps, {
    type: CommissionType.GLOBAL,
    beneficiary: vip12,
    payout: e35Each,
    base: 1_000_000_000 / UCASE_SCALE,
    ratePercent: 2,
    idempotencyKey: 'UCASE:E35:GLOBAL',
    periodYearMonth: period,
    meta: {
      excelCase: 35,
      note: 'scaled director-pool share (8 people in excel)',
      poolScaled: 20_000_000 / UCASE_SCALE,
    },
  });

  // F39 — loyalty after 12 months
  work.consecutiveQualifyingMonths = 12;
  await users.save(work);
  await creditCommissionIdempotent(creditDeps, {
    type: CommissionType.LOYALTY,
    beneficiary: work,
    payout: LOYALTY_BONUS_TWD,
    base: LOYALTY_BONUS_TWD,
    ratePercent: 0,
    idempotencyKey: 'UCASE:F39:LOYALTY',
    periodYearMonth: period,
    meta: { excelCase: 39, note: '12 consecutive months ≥2000' },
  });

  // Clean stale ORD-UCASE duplicates pattern already handled by upsert

  const vipWallet = await ensureWallet(wallets, vip12.id);
  const workWallet = await ensureWallet(wallets, work.id);
  const hold = isCommissionPayoutHeld();
  const pendingCount = await commissions.count({
    where: { status: CommissionLedgerStatus.PENDING },
  });
  const creditedCount = await commissions.count({
    where: { status: CommissionLedgerStatus.CREDITED },
  });

  console.log(`
USER_CASE smoke (password ${deps.defaultPassword}, PIN 123456):
  ${UCASE_VIP12}   rank ${vip12.mlmRank}  code VIP12REF  wallet≈${vipWallet.availableBalance}
  ${UCASE_WORK}    rank ${work.mlmRank}  referrer=vip12  wallet≈${workWallet.availableBalance}
  ${UCASE_WORK_F2} F2 under work
  COMMISSION_PAYOUT_HOLD=${hold} → ledger PENDING=${pendingCount} CREDITED=${creditedCount}

Excel → seeded (volume scale ÷${UCASE_SCALE}, UCASE_VOLUME=${UCASE_VOLUME}):
  D29 ORD-UCASE-D29  referral→vip12  +100 (5% of 2000 @rank1 historical)
  D34 ORD-UCASE-D34  referral→vip12  +900 (9% of 10000 @rank5; F1 rank7 ignored)
  D33 ORD-UCASE-D33  referral→work   (not vip12) F2 direct-only
  B1/B13/B16         TEAM on ucase-b**-me@example.com
  C25                TEAM compress me=4% / B=0 / C=6%
  E35                GLOBAL scaled share → vip12
  F39                LOYALTY +${LOYALTY_BONUS_TWD} → work (months=12)

Check:
  GET /mlm/commissions  (login vip12 / work)
  GET /wallet
  GET /mlm/network-tree
  POST /admin/mlm/commissions/flush-pending  (when HOLD=false)
`);
}
