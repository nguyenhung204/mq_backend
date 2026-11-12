import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateTransferDto } from './create-transfer.dto';
import { ReceiveTransferDto } from './receive-transfer.dto';

const WH = '3f2b8c1e-5d6a-4b7c-8e9f-0a1b2c3d4e5f';

describe('B-1: transfer DTOs reject duplicate SKUs', () => {
  it('CreateTransferDto', async () => {
    const dup = plainToInstance(CreateTransferDto, {
      fromWarehouseId: WH,
      toWarehouseId: WH.replace('3f', '4f'),
      items: [
        { sku: 'A', quantity: 5 },
        { sku: 'A', quantity: 3 },
      ],
    });
    expect((await validate(dup)).length).toBeGreaterThan(0);
    const ok = plainToInstance(CreateTransferDto, {
      fromWarehouseId: WH,
      toWarehouseId: WH.replace('3f', '4f'),
      items: [
        { sku: 'A', quantity: 5 },
        { sku: 'B', quantity: 3 },
      ],
    });
    expect(await validate(ok)).toHaveLength(0);
  });

  it('ReceiveTransferDto', async () => {
    const dup = plainToInstance(ReceiveTransferDto, {
      items: [
        { sku: 'A', receivedQuantity: 5 },
        { sku: 'A', receivedQuantity: 3 },
      ],
    });
    expect((await validate(dup)).length).toBeGreaterThan(0);
    const ok = plainToInstance(ReceiveTransferDto, {
      items: [{ sku: 'A', receivedQuantity: 5 }],
    });
    expect(await validate(ok)).toHaveLength(0);
  });
});
