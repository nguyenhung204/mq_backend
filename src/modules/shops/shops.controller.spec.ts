import 'reflect-metadata';
import { Permission } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { ShopsController } from './shops.controller';

describe('ShopsController PIN pass-through and permissions (Q20, Q22)', () => {
  const shopsService = {
    updatePaymentQr: jest.fn().mockResolvedValue({}),
    updateBankInfo: jest.fn().mockResolvedValue({}),
  };
  const controller = new ShopsController(shopsService as never);
  const user = { id: 'u1', roles: [UserRole.SELLER] } as never;
  const file = { buffer: Buffer.from('x') } as Express.Multer.File;

  beforeEach(() => jest.clearAllMocks());

  it('Q20: the QR route forwards dto.pin to the service', () => {
    controller.updatePaymentQr(user, file, { pin: '123456' });
    expect(shopsService.updatePaymentQr).toHaveBeenCalledWith(
      'u1',
      [UserRole.SELLER],
      file,
      '123456',
    );
  });

  it('the bank-info route forwards the whole dto including pin', () => {
    const dto = {
      bankName: 'ACB',
      accountNumber: '12345',
      accountName: 'AB',
      pin: '654321',
    };
    controller.updateBankInfo(user, dto);
    expect(shopsService.updateBankInfo).toHaveBeenCalledWith(
      'u1',
      [UserRole.SELLER],
      dto,
    );
  });

  it('Q22: QR and bank-info routes keep EDIT_SHOP', () => {
    const proto = ShopsController.prototype;
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.updatePaymentQr)).toEqual([
      Permission.EDIT_SHOP,
    ]);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.updateBankInfo)).toEqual([
      Permission.EDIT_SHOP,
    ]);
  });
});
