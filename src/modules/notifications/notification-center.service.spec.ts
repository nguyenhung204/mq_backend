import { Logger } from '@nestjs/common';
import { Repository } from 'typeorm';
import {
  NotificationTargetType,
  NotificationType,
} from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { Shop } from '../shops/entities/shop.entity';
import { NotificationCenter } from './notification-center.service';
import { NotificationsRepository } from './notifications.repository';
import { NotificationsService } from './notifications.service';

describe('NotificationCenter catalog resolution', () => {
  const repo = {
    insert: jest.fn(),
    findByIdWithTargets: jest.fn(),
    upsertDeleted: jest.fn(),
  };
  const notifications = {
    emitCreated: jest.fn(),
  };
  const shops = {
    findOne: jest.fn(),
  };

  const center = new NotificationCenter(
    repo as unknown as NotificationsRepository,
    notifications as unknown as NotificationsService,
    shops as unknown as Repository<Shop>,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    repo.insert.mockImplementation(async (data: { id?: string }) => ({
      id: 'n1',
      ...data,
    }));
    repo.findByIdWithTargets.mockResolvedValue({ id: 'n1', targets: [] });
    shops.findOne.mockResolvedValue({ id: 'shop-1', ownerId: 'owner-1' });
  });

  function insertedTargets() {
    return repo.insert.mock.calls[0][0].targets;
  }

  it('ORDER_NEW targets the shop owner, not every seller', async () => {
    await center.dispatchOrThrow({
      type: NotificationType.ORDER_NEW,
      meta: { orderId: 'order-1', shopId: 'shop-1' },
      context: { shopId: 'shop-1' },
    });

    expect(insertedTargets()).toEqual([
      { type: NotificationTargetType.USER, value: 'owner-1' },
    ]);
    expect(shops.findOne).toHaveBeenCalledWith({
      where: { id: 'shop-1' },
      select: ['id', 'ownerId'],
    });
  });

  it('reads shopId from meta when context omits it', async () => {
    await center.dispatchOrThrow({
      type: NotificationType.ORDER_NEW,
      meta: { orderId: 'order-1', shopId: 'shop-1' },
    });

    expect(shops.findOne).toHaveBeenCalledWith({
      where: { id: 'shop-1' },
      select: ['id', 'ownerId'],
    });
    expect(insertedTargets()).toEqual([
      { type: NotificationTargetType.USER, value: 'owner-1' },
    ]);
  });

  it('ORDER_CANCELLED notifies buyer and owner', async () => {
    await center.dispatchOrThrow({
      type: NotificationType.ORDER_CANCELLED,
      meta: { orderId: 'order-1' },
      context: { shopId: 'shop-1', buyerId: 'buyer-1' },
    });

    expect(insertedTargets()).toEqual([
      { type: NotificationTargetType.USER, value: 'buyer-1' },
      { type: NotificationTargetType.USER, value: 'owner-1' },
    ]);
  });

  it('SHOP_APPLICATION_NEW is platform ops (ADMIN + SUPER_ADMIN)', async () => {
    await center.dispatchOrThrow({
      type: NotificationType.SHOP_APPLICATION_NEW,
      meta: { shopId: 'shop-1' },
    });

    expect(insertedTargets()).toEqual([
      { type: NotificationTargetType.ROLE, value: UserRole.ADMIN },
      { type: NotificationTargetType.ROLE, value: UserRole.SUPER_ADMIN },
    ]);
  });

  it('RMA_NEW is owner + shop CS, not platform CS', async () => {
    await center.dispatchOrThrow({
      type: NotificationType.RMA_NEW,
      meta: { orderId: 'order-1', shopId: 'shop-1', rmaId: 'rma-1' },
      context: { shopId: 'shop-1', buyerId: 'buyer-1', skipUserId: 'buyer-1' },
    });

    expect(insertedTargets()).toEqual([
      { type: NotificationTargetType.USER, value: 'owner-1' },
      {
        type: NotificationTargetType.SHOP_ROLE,
        value: UserRole.CS,
        shopId: 'shop-1',
      },
    ]);
    expect(
      insertedTargets().some(
        (t: { type: NotificationTargetType; value?: UserRole }) =>
          t.type === NotificationTargetType.ROLE && t.value === UserRole.CS,
      ),
    ).toBe(false);
  });

  it('skips the actor USER target and suppresses SSE for that user', async () => {
    await center.dispatchOrThrow({
      type: NotificationType.ORDER_PAYMENT_CONFIRMED,
      meta: { orderId: 'order-1' },
      context: {
        shopId: 'shop-1',
        buyerId: 'buyer-1',
        skipUserId: 'owner-1',
      },
    });

    expect(insertedTargets()).toEqual([
      { type: NotificationTargetType.USER, value: 'buyer-1' },
    ]);
    expect(repo.upsertDeleted).toHaveBeenCalledWith('owner-1', 'n1');
    expect(notifications.emitCreated).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'n1' }),
      'owner-1',
    );
  });

  it('COMMISSION_JOB_FAILED is admin ops, not accountant', async () => {
    await center.dispatchOrThrow({
      type: NotificationType.COMMISSION_JOB_FAILED,
      meta: { orderId: 'order-1' },
    });

    expect(insertedTargets()).toEqual([
      { type: NotificationTargetType.ROLE, value: UserRole.ADMIN },
      { type: NotificationTargetType.ROLE, value: UserRole.SUPER_ADMIN },
    ]);
    expect(insertedTargets()).not.toContainEqual({
      type: NotificationTargetType.ROLE,
      value: UserRole.ACCOUNTANT,
    });
  });

  it('ORDER_PAYMENT_ESCALATED includes platform CS and the buyer', async () => {
    await center.dispatchOrThrow({
      type: NotificationType.ORDER_PAYMENT_ESCALATED,
      meta: { orderId: 'order-1' },
      context: { buyerId: 'buyer-1' },
    });

    expect(insertedTargets()).toEqual([
      { type: NotificationTargetType.ROLE, value: UserRole.ADMIN },
      { type: NotificationTargetType.ROLE, value: UserRole.SUPER_ADMIN },
      { type: NotificationTargetType.ROLE, value: UserRole.CS },
      { type: NotificationTargetType.USER, value: 'buyer-1' },
    ]);
  });

  it('soft-fails dispatch when required meta is missing', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const result = await center.dispatch({
      type: NotificationType.ORDER_NEW,
      meta: { orderId: 'order-1' },
    });
    expect(result).toBeNull();
    expect(repo.insert).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
