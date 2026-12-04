import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';
import { ForbiddenActionException, UserNotFoundException } from '../../../common/errors/domain.exceptions';
import { RbacService } from '../../../common/rbac/rbac.service';
import { QUARTERLY_GLOBAL_POLICY_KEY } from '../../commission/quarterly-global-fund.job';
import { periodKeyFromYearMonth, wallClockSettlement } from '../../commission/settlement-time';
import { DividendLockService } from '../../dividend/dividend-lock.service';
import { UsersService } from '../../users/users.service';
import { OrderSalesEligibilityService } from '../shared/order-sales-eligibility.service';
import { manualCompletionInstant } from './manual-completion-date';
import { ShippingQuoteService } from './shipping-quote.service';

/** Keep in sync with MonthlyCommissionJob (SETTLEMENT_POLICY_KEY is module-private). */
const MONTHLY_POLICY_KEY = 'monthly-commission-v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const taipeiDate = (d: Date) => new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 10);

/** MQ-01: the read side of the manual order screen (find the buyer, check the typed date). */
@Injectable()
export class ManualOrderService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly users: UsersService,
    private readonly shippingQuote: ShippingQuoteService,
    private readonly eligibility: OrderSalesEligibilityService,
    private readonly dividendLocks: DividendLockService,
    private readonly rbac: RbacService,
  ) {}

  async findBuyer(actorRoles: UserRole[], q: string) {
    this.requireStaffOrdering(actorRoles);
    const user = UUID.test(q) ? await this.users.findById(q) : await this.users.findByEmail(q);
    if (!user) throw new UserNotFoundException();
    const [last]: Array<{ shipping_address: string }> = await this.dataSource.query(
      `SELECT shipping_address FROM orders WHERE buyer_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [user.id],
    );
    // flat fee from Settings: the quote ignores the cart today
    const { fee } = await this.shippingQuote.quote({ shopId: '', itemCount: 1, shippingAddress: {} as never });
    return {
      message: 'Buyer found',
      data: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        status: user.status,
        regionCode: user.regionCode,
        lastShippingAddress: last ? (JSON.parse(last.shipping_address) as unknown) : null,
        defaultShippingFee: Number(fee),
      },
    };
  }

  /**
   * What the typed completion date will touch. The order counts in the period of its ELIGIBLE date (completion + the
   * return window), so that is what is compared with the closed months and quarters. Warnings only: nothing is refused.
   */
  async checkDate(actorRoles: UserRole[], completionDate: string, now = new Date()) {
    this.requireStaffOrdering(actorRoles);
    const completedAt = manualCompletionInstant(completionDate);
    const eligibleAt = this.eligibility.rmaWindowEndsAt(completedAt);
    const { y, m } = wallClockSettlement(eligibleAt);
    const month = `${y}-${String(m).padStart(2, '0')}`;
    const quarter = periodKeyFromYearMonth(month);
    const closed: Array<{ policy_key: string }> = await this.dataSource.query(
      `SELECT policy_key FROM settlement_batches
        WHERE status = 'COMPLETED'
          AND ((policy_key = $1 AND period_year_month = $2) OR (policy_key = $3 AND period_year_month = $4))`,
      [MONTHLY_POLICY_KEY, month, QUARTERLY_GLOBAL_POLICY_KEY, quarter],
    );
    const lock = await this.dividendLocks.state(quarter, now);
    return {
      message: 'Completion date checked',
      data: {
        completionDate,
        eligibleDate: taipeiDate(eligibleAt),
        isFuture: completedAt.getTime() > now.getTime(),
        closedTeamMonth: closed.some((b) => b.policy_key === MONTHLY_POLICY_KEY) ? month : null,
        closedGlobalQuarter: closed.some((b) => b.policy_key === QUARTERLY_GLOBAL_POLICY_KEY) ? quarter : null,
        lockedDividendQuarter: lock.locked ? quarter : null,
      },
    };
  }

  private requireStaffOrdering(actorRoles: UserRole[]): void {
    if (this.rbac.getScope(actorRoles, Permission.CREATE_ORDER) !== PermissionScope.ALL) {
      throw new ForbiddenActionException();
    }
  }
}
