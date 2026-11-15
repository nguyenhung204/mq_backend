import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { Permission } from '../../common/constants/permissions';
import { APPROVAL_ACTION_KEY } from '../../common/decorators/approval-action.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { AdminSettingsController } from './admin-settings.controller';
import { UpdateSettingDto } from './dto/update-setting.dto';

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
const check = (body: unknown) =>
  pipe.transform(body, { type: 'body', metatype: UpdateSettingDto });

describe('AdminSettingsController', () => {
  it('every route needs CONFIG_SYS and none is an approval action', () => {
    const proto = AdminSettingsController.prototype as unknown as Record<string, () => void>;
    for (const name of ['list', 'history', 'update']) {
      expect(Reflect.getMetadata(PERMISSIONS_KEY, proto[name])).toEqual([Permission.CONFIG_SYS]);
      expect(Reflect.getMetadata(APPROVAL_ACTION_KEY, proto[name])).toBeUndefined();
    }
  });

  it('update DTO keeps value (including null) and requires a reason of 3..500 chars', async () => {
    await expect(check({ value: 15, reason: 'because' })).resolves.toMatchObject({ value: 15 });
    await expect(check({ value: null, reason: 'because' })).resolves.toMatchObject({ value: null });
    await expect(check({ value: 15 })).rejects.toThrow();
    await expect(check({ value: 15, reason: 'ab' })).rejects.toThrow();
    await expect(check({ value: 15, reason: 'x'.repeat(501) })).rejects.toThrow();
    await expect(check({ value: 15, reason: 'because', extra: 1 })).rejects.toThrow();
  });

  it('update passes the actor, key, value and reason to the service and reports changed', async () => {
    const set = jest.fn().mockResolvedValue({ setting: { key: 'maxTotalSlots', value: 5 }, changed: true });
    const ctrl = new AdminSettingsController({ set } as never);
    const res = await ctrl.update({ id: 'a1' } as never, 'maxTotalSlots', { value: 5, reason: 'cap' });
    expect(set).toHaveBeenCalledWith({ id: 'a1' }, 'maxTotalSlots', 5, 'cap');
    expect(res).toEqual({ message: 'Setting updated', data: { key: 'maxTotalSlots', value: 5, changed: true } });
  });
});
