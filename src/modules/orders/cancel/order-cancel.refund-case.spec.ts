import { OrderStatus } from '../../../common/constants/order-status';
import { UserRole } from '../../../common/constants/user-role';
import { refundCaseRecorderStub } from '../../../common/testing/refund-case-recorder.stub';
import { OrderRefundObligation } from '../entities/order-refund-obligation.entity';
import { OrderCancelService } from './order-cancel.service';

/**
 * C2-1: cancelling a PAID / CONFIRMED / PACKED order opens the tracking case in the SAME transaction as the
 * obligation, tied to the obligation id, and publishes after the commit. A PENDING cancel opens none.
 */
describe('OrderCancelService -> refund case', () => {
  const trail: string[] = [];
  const recorder = refundCaseRecorderStub();
  const CHANGE = [{ caseId: 'case-1' }];
  let manager: { findOne: jest.Mock; insert: jest.Mock };
  const order = (status: OrderStatus) => ({
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status,
    subtotal: '10.00',
    shippingFee: '5.00',
    total: '15.00',
    currency: 'TWD',
    cancelReason: null,
  });
  let current = order(OrderStatus.PAID);
  const dataSource = {
    transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) => {
      manager = {
        findOne: jest.fn(async () => ({ ...current })),
        insert: jest.fn(),
      };
      const out = await fn(manager);
      trail.push('tx-end');
      return out;
    }),
  };
  const access = {
    requirePermission: jest.fn(),
    requireReviewScope: jest.fn(),
    hideFromStrangers: jest.fn(),
    assertResourceAccess: jest.fn().mockResolvedValue(undefined),
    assertStaffShopConfinement: jest.fn().mockResolvedValue(undefined),
    resolveStaffListShopId: jest.fn().mockResolvedValue(null),
    hasReviewScope: jest.fn().mockReturnValue(true),
  };
  const service = new OrderCancelService(
    dataSource as never,
    {
      findById: jest.fn(async () => ({ ...current })),
      save: jest.fn(async (o: unknown) => o),
    } as never,
    {
      findByOrderId: jest
        .fn()
        .mockResolvedValue([{ variantId: 'v1', quantity: 1 }]),
    } as never,
    {
      insert: jest.fn(),
      findByOrderId: jest.fn().mockResolvedValue([]),
    } as never,
    { release: jest.fn() } as never,
    { toDetailView: jest.fn(async (o: unknown) => o) } as never,
    access as never,
    {
      findById: jest
        .fn()
        .mockResolvedValue({ id: 'buyer-1', email: 'b@example.com' }),
    } as never,
    {
      toUser: jest.fn(),
      toUsers: jest.fn(),
      toShopOwner: jest.fn(),
      dispatch: jest.fn(),
    } as never,
    { send: jest.fn() } as never,
    { info: jest.fn(), error: jest.fn() } as never,
    recorder as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    trail.length = 0;
    access.hasReviewScope.mockReturnValue(true);
    recorder.ensureForCancel.mockImplementation(async () => {
      trail.push('ensureForCancel');
      return CHANGE;
    });
    recorder.publish.mockImplementation(async () => {
      trail.push('publish');
    });
  });

  it.each([OrderStatus.PAID, OrderStatus.CONFIRMED, OrderStatus.PACKED])(
    'staff cancel of a %s order opens the case with the obligation id, in the transaction, and publishes after it',
    async (status) => {
      current = order(status);
      await service.cancelAsAdmin(
        'admin-1',
        [UserRole.ADMIN],
        'order-1',
        'customer asked',
      );
      const insert = manager.insert.mock.calls.find(
        (c) => c[0] === OrderRefundObligation,
      );
      expect(insert).toBeDefined();
      const obligationId = (insert![1] as { id: string }).id;
      expect(obligationId).toMatch(/^[0-9a-f-]{36}$/);
      expect(recorder.ensureForCancel).toHaveBeenCalledTimes(1);
      expect(recorder.ensureForCancel).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ id: 'order-1' }),
        obligationId,
        'admin-1',
      );
      expect(recorder.publish).toHaveBeenCalledWith(CHANGE);
      expect(trail).toEqual(['ensureForCancel', 'tx-end', 'publish']);
    },
  );

  it('a PENDING cancel (nothing paid) opens no case', async () => {
    current = order(OrderStatus.PENDING);
    await service.cancelAsAdmin(
      'admin-1',
      [UserRole.ADMIN],
      'order-1',
      'changed mind',
    );
    expect(recorder.ensureForCancel).not.toHaveBeenCalled();
    expect(
      manager.insert.mock.calls.some((c) => c[0] === OrderRefundObligation),
    ).toBe(false);
  });
});
