import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../../common/errors/domain.exceptions';
import { ErrorCode } from '../../../common/errors/error-codes';

/**
 * One account on both sides of a refund (a shop owner buying from their own shop) cannot close it:
 * support (ADMIN_OVERRIDE) decides. Same 409 on the case route and on the RMA confirm route.
 */
export const selfDealing = () =>
  new DomainException(
    ErrorCode.REFUND_CASE_INVALID_TRANSITION,
    'The buyer is also the owner of the shop: this refund can only be completed by support',
    HttpStatus.CONFLICT,
    { reason: 'SELF_DEALING' },
  );
