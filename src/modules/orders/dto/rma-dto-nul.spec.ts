import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import * as create from './create-rma.dto';
import * as review from './review-rma.dto';
import { RemoveRmaEvidenceDto } from './remove-rma-evidence.dto';

/** Review round 3 N6: a NUL byte in any RMA string is a 400, not a PostgreSQL 22021 (500). */
describe('RMA DTOs refuse NUL', () => {
  const classes: Array<[string, new () => object]> = [
    ...Object.entries(create).filter(([, v]) => typeof v === 'function'),
    ...Object.entries(review).filter(([, v]) => typeof v === 'function'),
  ] as Array<[string, new () => object]>;

  it('rejects NUL in create / review fields and in evidence urls', async () => {
    const bad = async (cls: new () => object, o: Record<string, unknown>) =>
      (await validate(plainToInstance(cls, o))).some((e) =>
        JSON.stringify(e.constraints).includes('NUL'),
      );
    expect(
      await bad(create.CreateRmaDto as never, { reason: 'a\u0000b' }),
    ).toBe(true);
    expect(await bad(RemoveRmaEvidenceDto, { urls: ['ok', 'x\u0000'] })).toBe(
      true,
    );
    for (const [name, cls] of classes) {
      if (!/Dto$/.test(name)) continue;
      // every string-typed field: try note / reason / comment style names
      for (const field of [
        'note',
        'reason',
        'disputeReason',
        'trackingCode',
        'carrier',
        'inspectionNote',
        'bankName',
        'accountNumber',
        'accountName',
      ]) {
        const errs = await validate(
          plainToInstance(cls, { [field]: 'x\u0000y' }),
        );
        const hit = errs.find((e) => e.property === field);
        if (hit)
          expect({
            name,
            field,
            nul: JSON.stringify(hit.constraints).includes('NUL'),
          }).toEqual({ name, field, nul: true });
      }
    }
  });
});
