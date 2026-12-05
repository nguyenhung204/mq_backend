import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { UserRole } from '../../../common/constants/user-role';
import {
  DomainException,
  ForbiddenActionException,
} from '../../../common/errors/domain.exceptions';
import { ErrorCode } from '../../../common/errors/error-codes';
import { PaginationInput, toPaginatedData } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { SettingsService } from '../../settings/settings.service';
import { RmaStatus } from '../../../common/constants/rma-status';
import { RmaService } from '../rma/rma.service';
import { selfDealing } from './refund-case.errors';
import {
  REFUND_NOTE_MAX,
  REFUND_REASON_MIN,
  REFUND_REFERENCE_MAX,
  RefundCaseEventKind as K,
  RefundCaseSource,
  RefundCaseStatus as S,
} from './refund-case.constants';
import {
  ACTION_ACTOR,
  isRepeat,
  nextStatus,
  overrideOnBehalfOf,
  UserAction,
} from './refund-case-machine';
import { centsToDecimal } from './refund-case-money';
import {
  buildCaseWhere,
  CASE_FROM,
  RefundCaseFilter,
  bad,
} from './refund-case-query';
import {
  adminRoleOf,
  RefundCaseChange,
  RefundCaseRecorder,
} from './refund-case.recorder';

const notFound = () =>
  new DomainException(
    ErrorCode.REFUND_CASE_NOT_FOUND,
    'Refund case not found',
    HttpStatus.NOT_FOUND,
  );

const illegal = (message: string, details?: unknown) =>
  new DomainException(
    ErrorCode.REFUND_CASE_INVALID_TRANSITION,
    message,
    HttpStatus.CONFLICT,
    details,
  );

type Audience = 'BUYER' | 'SELLER' | 'STAFF';
type Row = Record<string, unknown>;

const DAY_MS = 86_400_000;
/** After this many disputes of one case the buyer goes to support (no notification loop). */
export const MAX_DISPUTES = 3;
/**
 * Disputes of this round: an admin override that CHANGES the status (reopen / settle) starts a new round and
 * resets the counter. An override to the status the case already has is a no-op (no event), so it does not.
 */
const DISPUTES_SQL = (caseId: string) =>
  `(SELECT COUNT(*)::int FROM refund_case_events d WHERE d.case_id = ${caseId} AND d.kind = 'BUYER_DISPUTE'
      AND d.seq > COALESCE((SELECT MAX(o.seq) FROM refund_case_events o WHERE o.case_id = ${caseId} AND o.kind = 'ADMIN_OVERRIDE'), 0))`;

/** what parties see where an admin override touched the RMA (the real reason stays in the case event + audit) */
export const SUPPORT_NOTE = 'Updated by support';

/**
 * C2: the refund case workflow and the tracking reads.
 *
 * Rules (the machine is in refund-case-machine.ts):
 *  - only the owner of the case's shop marks it paid, only its buyer confirms / disputes (a buyer asking
 *    for someone else's case, or a seller for another shop's, gets 404: no way to probe ids);
 *  - every transition runs on a pessimistic reload of the row, so concurrent calls are serialised and a
 *    repeat of an already applied action is a no-op (no second event);
 *  - ADMIN_OVERRIDE (ADMIN / SUPER_ADMIN, reason required) may move any case to any other status;
 *  - for RMA cases the RMA workflow stays the money truth: its transitions mirror into the case, and a
 *    case action that has an RMA counterpart (mark paid, confirm, override to confirmed) is carried out
 *    through the RMA service, so clawback timing and order status never change.
 */
@Injectable()
export class RefundCasesService {
  /** Test seam. */
  now: () => Date = () => new Date();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly recorder: RefundCaseRecorder,
    private readonly rma: RmaService,
    private readonly settings: SettingsService,
  ) {}

  // ───────────────────────────── reads ─────────────────────────────

  private async overdueDays(): Promise<number | null> {
    const v = await this.settings.get('refundOverdueDays');
    return typeof v === 'number' ? v : null;
  }

  private static readonly SELECT = `
    SELECT c.*, o.code AS order_code, s.name AS shop_name, s.owner_id AS shop_owner_id,
           b.full_name AS buyer_name, b.email AS buyer_email,
           ${DISPUTES_SQL('c.id')} AS dispute_count,
           CASE WHEN c.source_type = 'RMA'
                THEN COALESCE((SELECT rr.refund_proof_url IS NOT NULL FROM rma_requests rr WHERE rr.id = c.source_id), false)
           END AS has_refund_proof`;

  private toView(
    r: Row,
    audience: Audience,
    now: Date,
    overdueDays: number | null,
    /** STAFF view only: the viewer holds OVERRIDE_REFUND_CASE (ADMIN / SUPER_ADMIN), never CS / ACCOUNTANT */
    canOverride = false,
  ) {
    const created = new Date(r.created_at as string);
    const closedAt = r.closed_at ? new Date(r.closed_at as string) : null;
    const status = r.status as S;
    const end = status === S.CLOSED && closedAt ? closedAt : now;
    const ageDays = Math.max(
      0,
      Math.floor((end.getTime() - created.getTime()) / DAY_MS),
    );
    const overdue =
      overdueDays != null &&
      status !== S.CLOSED &&
      now.getTime() - created.getTime() >= overdueDays * DAY_MS;
    const source = r.source_type as RefundCaseSource;
    const actions: string[] = [];
    // an RMA refund can only be marked sent once the seller uploaded the transfer proof (RmaService.markRefundSent):
    // until then the action is withheld (the UI shows the "upload the proof on the RMA" hint from hasRefundProof)
    const hasRefundProof =
      source === RefundCaseSource.RMA ? Boolean(r.has_refund_proof) : null;
    if (
      audience === 'SELLER' &&
      (status === S.OPEN || status === S.BUYER_DISPUTED) &&
      !(source === RefundCaseSource.RMA && status === S.OPEN && !hasRefundProof)
    )
      actions.push('MARK_PAID');
    const selfDealing = r.buyer_id === r.shop_owner_id;
    if (audience === 'BUYER' && !selfDealing && status === S.BUYER_DISPUTED)
      actions.push('CONFIRM');
    if (audience === 'BUYER' && status === S.SELLER_MARKED_PAID) {
      if (!selfDealing) actions.push('CONFIRM');
      // after the dispute cap the buyer goes to support: the action is not offered
      if (Number(r.dispute_count ?? 0) < MAX_DISPUTES) actions.push('DISPUTE');
    }
    if (audience === 'STAFF' && canOverride) actions.push('OVERRIDE');
    return {
      id: r.id as string,
      orderId: r.order_id as string,
      orderCode: r.order_code as string,
      source,
      /** rma_requests.id for RMA cases, order_refund_obligations.id for cancel cases */
      sourceId: r.source_id as string,
      shop: { id: r.shop_id as string, name: r.shop_name as string },
      ...(audience === 'BUYER'
        ? {}
        : {
            buyer: {
              id: r.buyer_id as string,
              name: (r.buyer_name as string | null) ?? null,
              email: r.buyer_email as string,
            },
          }),
      status,
      isPartial: r.is_partial as boolean,
      /** TWD (internal) amount as a decimal string */
      amount: centsToDecimal(r.amount_cents as string),
      currency: r.currency as string,
      /** What the buyer sees, at the fx locked on the order; null for orders without a snapshot */
      display:
        r.display_amount_cents == null
          ? null
          : {
              amount: centsToDecimal(r.display_amount_cents as string),
              currency: r.display_currency as string,
              fxRate: r.fx_rate as string,
            },
      sellerMarkedAt: iso(r.seller_marked_at),
      sellerReference: (r.seller_reference as string | null) ?? null,
      buyerConfirmedAt: iso(r.buyer_confirmed_at),
      disputedAt: iso(r.disputed_at),
      closedAt: closedAt?.toISOString() ?? null,
      createdAt: created.toISOString(),
      updatedAt: iso(r.updated_at),
      ageDays,
      overdue,
      actions,
      /** RMA cases: has the seller uploaded the refund transfer proof (null for cancel cases and in the buyer view) */
      ...(audience === 'BUYER' ? {} : { hasRefundProof }),
      /** the buyer is also the owner of the shop: only support can complete this refund */
      selfDealing,
    };
  }

  async listOwn(
    actor: Pick<AuthUser, 'id'>,
    party: 'buyer' | 'seller',
    filter: PaginationInput & { status?: S },
  ) {
    const f: RefundCaseFilter =
      party === 'buyer'
        ? { ownBuyerId: actor.id }
        : { ownShopOwnerId: actor.id };
    if (filter.status) f.status = [filter.status];
    const data = await this.page(
      f,
      filter,
      party === 'buyer' ? 'BUYER' : 'SELLER',
    );
    return { message: 'Refund cases retrieved successfully', data };
  }

  async listAdmin(
    filter: RefundCaseFilter,
    page: PaginationInput,
    roles: readonly UserRole[],
    actorId: string,
  ) {
    // N1: a staff account bound to a shop sees that shop's cases only (the shopId filter is overridden)
    const bound = await this.rma.staffShopLimit(actorId, [...roles]);
    return {
      message: 'Refund cases retrieved successfully',
      data: await this.page(bound ? { ...filter, shopId: bound } : filter, page, 'STAFF', adminRoleOf([...roles]) != null),
    };
  }

  /** Name search for the shop filter (CS has no access to the admin shop list). */
  async listCaseShops(q: string, roles: readonly UserRole[], actorId: string) {
    // N1: a staff account bound to a shop is offered that shop only
    const bound = await this.rma.staffShopLimit(actorId, [...roles]);
    const items: Array<{ id: string; name: string }> = await this.dataSource.query(
      `SELECT s.id, s.name FROM shops s
        WHERE EXISTS (SELECT 1 FROM refund_cases c WHERE c.shop_id = s.id)
          AND ($1::uuid IS NULL OR s.id = $1::uuid)
          AND strpos(lower(s.name), lower($2)) > 0
        ORDER BY s.name, s.id
        LIMIT 20`,
      [bound, q.trim().slice(0, 200)],
    );
    return { message: 'Shops retrieved successfully', data: { items } };
  }

  private async page(
    f: RefundCaseFilter,
    page: PaginationInput,
    audience: Audience,
    canOverride = false,
  ) {
    const now = this.now();
    const overdueDays = await this.overdueDays();
    const w = buildCaseWhere(f, { now, overdueDays });
    const total = Number(
      (
        await this.dataSource.query(
          `SELECT COUNT(*)::int AS n ${CASE_FROM} ${w.sql}`,
          w.params,
        )
      )[0].n,
    );
    const params = [
      ...w.params,
      page.pageSize,
      (page.page - 1) * page.pageSize,
    ];
    const rows: Row[] = await this.dataSource.query(
      `${RefundCasesService.SELECT} ${CASE_FROM} ${w.sql}
       ORDER BY c.created_at DESC, c.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return {
      ...toPaginatedData(
        rows.map((r) => this.toView(r, audience, now, overdueDays, canOverride)),
        total,
        page,
      ),
      window: windowOf(f),
    };
  }

  /** Counters and amounts per currency for the same filters as the list (DB aggregates). */
  async summary(
    filterIn: RefundCaseFilter,
    roles: readonly UserRole[],
    actorId: string,
  ) {
    // N1: a staff account bound to a shop counts that shop's cases only
    const bound = await this.rma.staffShopLimit(actorId, [...roles]);
    const filter = bound ? { ...filterIn, shopId: bound } : filterIn;
    const now = this.now();
    const overdueDays = await this.overdueDays();
    const w = buildCaseWhere(filter, { now, overdueDays });
    const params = [...w.params];
    let overdueExpr = 'FALSE';
    if (overdueDays != null) {
      params.push(new Date(now.getTime() - overdueDays * DAY_MS));
      overdueExpr = `(c.status <> 'CLOSED' AND c.created_at <= $${params.length})`;
    }
    const rows: Row[] = await this.dataSource.query(
      `SELECT c.status, c.currency, COUNT(*)::int AS n, COALESCE(SUM(c.amount_cents), 0)::text AS cents,
              COUNT(*) FILTER (WHERE ${overdueExpr})::int AS overdue_n,
              COALESCE(SUM(c.amount_cents) FILTER (WHERE ${overdueExpr}), 0)::text AS overdue_cents
       ${CASE_FROM} ${w.sql} GROUP BY c.status, c.currency`,
      params,
    );
    return {
      message: 'Refund case summary',
      data: { ...summarise(rows, now, overdueDays), window: windowOf(filter) },
    };
  }

  async getAdmin(id: string, roles: readonly UserRole[], actorId: string) {
    const now = this.now();
    const overdueDays = await this.overdueDays();
    const row = await this.loadRow(id);
    if (!row) throw notFound();
    // N1: another shop's case looks like "not found" to a staff account bound to a shop
    const bound = await this.rma.staffShopLimit(actorId, [...roles]);
    if (bound && bound !== (row.shop_id as string)) throw notFound();
    const events = await this.events(id, true);
    return {
      message: 'Refund case retrieved successfully',
      data: {
        ...this.toView(row, 'STAFF', now, overdueDays, adminRoleOf([...roles]) != null),
        rma: await this.rmaInfo(row),
        events,
      },
    };
  }

  /** Detail for the buyer or the shop owner; anyone else gets 404. */
  async getOwn(actor: Pick<AuthUser, 'id'>, id: string) {
    const row = await this.loadRow(id);
    if (!row) throw notFound();
    const isOwner = row.shop_owner_id === actor.id;
    const isBuyer = row.buyer_id === actor.id;
    if (!isOwner && !isBuyer) throw notFound();
    const audience: Audience = isOwner ? 'SELLER' : 'BUYER';
    const view = this.toView(
      row,
      audience,
      this.now(),
      await this.overdueDays(),
    );
    return {
      message: 'Refund case retrieved successfully',
      data: { ...view, events: await this.events(id, false) },
    };
  }

  private async loadRow(id: string): Promise<Row | null> {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      )
    )
      return null;
    const rows: Row[] = await this.dataSource.query(
      `${RefundCasesService.SELECT} ${CASE_FROM} WHERE c.id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  private async events(caseId: string, staff: boolean) {
    const rows: Row[] = await this.dataSource.query(
      `SELECT e.*, u.full_name AS actor_name, u.email AS actor_email
       FROM refund_case_events e LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.case_id = $1 ORDER BY e.seq`,
      [caseId],
    );
    return rows.map((e) => ({
      seq: e.seq as number,
      at: new Date(e.at as string).toISOString(),
      kind: e.kind as string,
      actorRole: e.actor_role as string,
      onBehalfOf: (e.on_behalf_of as string | null) ?? null,
      from: (e.from_status as string | null) ?? null,
      to: e.to_status as string,
      amount: centsToDecimal(e.amount_cents as string),
      // internal remarks of support stay internal: parties only see that support acted
      note:
        !staff && (e.kind === 'ADMIN_OVERRIDE' || e.kind === 'RMA_SYNC')
          ? 'Updated by support'
          : ((e.note as string | null) ?? null),
      reference: (e.reference as string | null) ?? null,
      ...(staff
        ? {
            actorId: (e.actor_id as string | null) ?? null,
            actorName: (e.actor_name as string | null) ?? null,
            actorEmail: (e.actor_email as string | null) ?? null,
          }
        : {}),
    }));
  }

  private async rmaInfo(row: Row) {
    if (row.source_type !== RefundCaseSource.RMA) return null;
    const r = await this.rmaRow(row.source_id as string);
    return r
      ? {
          id: row.source_id as string,
          status: r.status,
          hasRefundProof: Boolean(r.refund_proof_url),
        }
      : null;
  }

  private async rmaRow(
    rmaId: string,
  ): Promise<{ status: RmaStatus; refund_proof_url: string | null } | null> {
    const rows = await this.dataSource.query(
      `SELECT status, refund_proof_url FROM rma_requests WHERE id = $1`,
      [rmaId],
    );
    return rows[0] ?? null;
  }

  // ───────────────────────────── actions ─────────────────────────────

  /** Seller: "I transferred the refund outside the system". */
  async markPaid(
    actor: AuthUser,
    id: string,
    input: { note?: string; reference?: string },
  ) {
    const note = cleanText(input.note, REFUND_NOTE_MAX, 'note');
    const reference = cleanText(
      input.reference,
      REFUND_REFERENCE_MAX,
      'reference',
    );
    return this.userAction(actor, id, K.SELLER_MARK_PAID, note, reference);
  }

  /** Buyer: "I received it". Confirms and closes. */
  async confirm(actor: AuthUser, id: string, input: { note?: string }) {
    return this.userAction(
      actor,
      id,
      K.BUYER_CONFIRM,
      cleanText(input.note, REFUND_NOTE_MAX, 'note'),
      null,
    );
  }

  /** Buyer: "I did not receive it". The note is mandatory. */
  async dispute(actor: AuthUser, id: string, input: { note: string }) {
    const note = cleanText(input.note, REFUND_NOTE_MAX, 'note');
    if (!note || note.length < REFUND_REASON_MIN)
      throw bad('A note is required to dispute a refund');
    return this.userAction(actor, id, K.BUYER_DISPUTE, note, null);
  }

  private async userAction(
    actor: AuthUser,
    id: string,
    action: UserAction,
    note: string | null,
    reference: string | null,
  ) {
    const row = await this.loadRow(id);
    if (!row) throw notFound();
    const isOwner = row.shop_owner_id === actor.id;
    const isBuyer = row.buyer_id === actor.id;
    if (!isOwner && !isBuyer) throw notFound(); // not a party: indistinguishable from a missing case
    const role = ACTION_ACTOR[action];
    if ((role === 'SELLER' && !isOwner) || (role === 'BUYER' && !isBuyer))
      throw new ForbiddenActionException();

    // one account on both sides (shop owner buying from own shop) cannot close its own refund: support decides
    if (action === K.BUYER_CONFIRM && row.buyer_id === row.shop_owner_id) {
      throw selfDealing();
    }

    if (
      row.source_type === RefundCaseSource.RMA &&
      action !== K.BUYER_DISPUTE
    ) {
      if ((await this.viaRma(actor, row, action, note)) === 'DONE') {
        return this.reply(id, role === 'SELLER' ? 'SELLER' : 'BUYER', actor);
      }
    }

    const isRma = row.source_type === RefundCaseSource.RMA;
    const changes = await this.dataSource.transaction(async (m) => {
      // lock order everywhere: RMA row first, then the case row (the RMA hooks do the same)
      const rmaStatus = isRma
        ? await this.lockRma(m, row.source_id as string)
        : null;
      const locked = await this.recorder.lock(m, id);
      if (!locked) throw notFound();
      if (isRepeat(locked.status, action, locked.buyerConfirmedAt != null))
        return [] as RefundCaseChange[];
      const to = nextStatus(locked.status, action);
      if (!to)
        throw illegal(
          `Cannot ${action} a refund case that is ${locked.status}`,
          { status: locked.status },
        );
      if (isRma) {
        // the RMA is the money truth: a case-only step must agree with it
        this.assertRmaState(rmaStatus, [RmaStatus.REFUND_SENT], action);
      }
      if (action === K.BUYER_DISPUTE) {
        const n = Number(
          (await m.query(`SELECT ${DISPUTES_SQL('$1::uuid')} AS n`, [id]))[0].n,
        );
        if (n >= MAX_DISPUTES) {
          throw illegal(
            `This refund was already disputed ${MAX_DISPUTES} times: please contact support`,
            { reason: 'DISPUTE_LIMIT', max: MAX_DISPUTES },
          );
        }
      }
      return this.recorder.apply(m, locked, {
        kind: action,
        to,
        actorId: actor.id,
        actorRole: role,
        note,
        reference,
      });
    });
    await this.recorder.publish(changes);
    return this.reply(id, role === 'SELLER' ? 'SELLER' : 'BUYER', actor);
  }

  /**
   * RMA cases: the transitions that the RMA workflow owns run there (it mirrors them into the case in
   * the same transaction). 'DONE' = the RMA service did the work (or it was already applied),
   * 'NATIVE' = a case-only step (re-marking after a dispute: the RMA is already REFUND_SENT).
   */
  private async viaRma(
    actor: AuthUser,
    row: Row,
    action: UserAction,
    note: string | null,
  ): Promise<'DONE' | 'NATIVE'> {
    const status = row.status as S;
    const rmaId = row.source_id as string;
    const rma = await this.rmaRow(rmaId);
    if (!rma) throw illegal('The RMA behind this refund case no longer exists');
    if (action === K.SELLER_MARK_PAID) {
      if (status === S.SELLER_MARKED_PAID) return 'DONE';
      // the money step belongs to the RMA: while it is REFUND_PENDING (whatever the case says, e.g. after an
      // override) the seller goes through markRefundSent (proof required)
      if (rma.status === RmaStatus.REFUND_SENT && status === S.BUYER_DISPUTED) {
        return 'NATIVE'; // re-marking after a dispute: the RMA already sent
      }
      if (rma.status === RmaStatus.REFUND_PENDING) {
        await this.rma.markRefundSent(
          actor.id,
          actor.roles,
          rmaId,
          note ?? undefined,
        );
        return 'DONE';
      }
      throw illegal(
        `The RMA is ${rma.status}: the refund cannot be marked paid yet`,
        { rmaStatus: rma.status },
      );
    }
    if (isRepeat(status, action, row.buyer_confirmed_at != null)) return 'DONE';
    if (
      (status === S.SELLER_MARKED_PAID || status === S.BUYER_DISPUTED) &&
      rma.status === RmaStatus.REFUND_SENT
    ) {
      await this.rma.confirmCompleted(
        actor.id,
        actor.roles,
        rmaId,
        note ?? undefined,
      );
      return 'DONE';
    }
    throw illegal(
      `Cannot confirm a refund case that is ${status} (RMA ${rma.status})`,
      { status, rmaStatus: rma.status },
    );
  }

  /** ADMIN_OVERRIDE: ADMIN / SUPER_ADMIN force any status on behalf of buyer or seller. */
  async override(
    actor: AuthUser,
    id: string,
    input: { toStatus: S; reason: string },
  ) {
    const adminRole = adminRoleOf(actor.roles as UserRole[]);
    if (!adminRole) throw new ForbiddenActionException();
    const reason = cleanText(input.reason, REFUND_NOTE_MAX, 'reason');
    if (!reason || reason.length < REFUND_REASON_MIN)
      throw bad('A reason is required for an override');
    const row = await this.loadRow(id);
    if (!row) throw notFound();
    const to = input.toStatus;
    const status = row.status as S;
    // idempotent: the target is where the case already is (a confirmation always ends CLOSED)
    if (status === to || (to === S.BUYER_CONFIRMED && status === S.CLOSED)) {
      return this.reply(id, 'STAFF', actor);
    }

    if (row.source_type === RefundCaseSource.RMA) {
      const rmaId = row.source_id as string;
      const rma = await this.rmaRow(rmaId);
      if (!rma)
        throw illegal('The RMA behind this refund case no longer exists');
      if (status === S.CLOSED) {
        throw illegal(
          'This refund was completed through its RMA (commissions already reversed); it cannot be reopened',
        );
      }
      if (to === S.BUYER_CONFIRMED || to === S.CLOSED) {
        // the reason lives in the case event and the audit; the RMA note / order history are party-visible
        await this.rma.forceComplete(
          actor.id,
          actor.roles,
          rmaId,
          SUPPORT_NOTE,
          reason,
        );
        return this.reply(id, 'STAFF', actor);
      }
      if (
        to === S.SELLER_MARKED_PAID &&
        rma.status === RmaStatus.REFUND_PENDING
      ) {
        await this.rma.markRefundSent(
          actor.id,
          actor.roles,
          rmaId,
          SUPPORT_NOTE,
          {
            force: true,
            caseNote: reason,
          },
        );
        return this.reply(id, 'STAFF', actor);
      }
    }

    const isRma = row.source_type === RefundCaseSource.RMA;
    const changes = await this.dataSource.transaction(async (m) => {
      const rmaStatus = isRma
        ? await this.lockRma(m, row.source_id as string)
        : null;
      const locked = await this.recorder.lock(m, id);
      if (!locked) throw notFound();
      if (
        locked.status === to ||
        (to === S.BUYER_CONFIRMED && locked.status === S.CLOSED)
      ) {
        return [] as RefundCaseChange[];
      }
      if (locked.sourceType === RefundCaseSource.RMA) {
        if (locked.status === S.CLOSED) {
          throw illegal(
            'This refund was completed through its RMA; it cannot be reopened',
          );
        }
        // never a case state that contradicts the RMA: "not paid" only before the RMA sent it,
        // "paid" / "disputed" only after
        const allowed =
          to === S.OPEN ? [RmaStatus.REFUND_PENDING] : [RmaStatus.REFUND_SENT];
        this.assertRmaState(rmaStatus, allowed, `override to ${to}`);
      }
      return this.recorder.apply(m, locked, {
        kind: K.ADMIN_OVERRIDE,
        to,
        actorId: actor.id,
        actorRole: adminRole,
        onBehalfOf: overrideOnBehalfOf(to),
        note: reason,
      });
    });
    await this.recorder.publish(changes);
    return this.reply(id, 'STAFF', actor);
  }

  /** Locks the RMA row and returns its status (null when it is missing). */
  private async lockRma(
    m: EntityManager,
    rmaId: string,
  ): Promise<RmaStatus | null> {
    const r: Array<{ status: RmaStatus }> = await m.query(
      `SELECT status FROM rma_requests WHERE id = $1 FOR UPDATE`,
      [rmaId],
    );
    return r[0]?.status ?? null;
  }

  /** Refuses a case-only step that the (locked) RMA state contradicts. */
  private assertRmaState(
    status: RmaStatus | null,
    allowed: RmaStatus[],
    what: string,
  ): void {
    if (!status || !allowed.includes(status)) {
      throw illegal(
        `The RMA is ${status ?? 'missing'}: ${what} would contradict it`,
        {
          rmaStatus: status ?? null,
        },
      );
    }
  }

  private async reply(
    id: string,
    audience: Audience,
    actor: Pick<AuthUser, 'id'> & { roles?: readonly UserRole[] },
  ) {
    if (audience === 'STAFF') return this.getAdmin(id, actor.roles ?? [], actor.id);
    return this.getOwn(actor, id);
  }
}

/** the date window that was applied (a one-sided from / to gets the other end derived: say so) */
function windowOf(f: RefundCaseFilter) {
  return f.from || f.to
    ? { from: f.from?.toISOString() ?? null, to: f.to?.toISOString() ?? null }
    : null;
}

function iso(v: unknown): string | null {
  return v ? new Date(v as string).toISOString() : null;
}

function cleanText(
  v: string | undefined,
  max: number,
  field: string,
): string | null {
  if (v == null) return null;
  if (typeof v !== 'string') throw bad(`${field} must be text`);
  if (v.includes('\u0000')) throw bad(`${field} must not contain a NUL byte`);
  const t = v.trim();
  if (t.length > max) throw bad(`${field} is too long (max ${max})`);
  return t.length ? t : null;
}

/** Fold the (status, currency) aggregate rows into the summary shape (BigInt cents, no floats). */
export function summarise(rows: Row[], now: Date, overdueDays: number | null) {
  const counts = {
    open: 0,
    awaitingBuyer: 0,
    disputed: 0,
    buyerConfirmed: 0,
    closed: 0,
    total: 0,
    overdue: 0,
  };
  const key = {
    OPEN: 'open',
    SELLER_MARKED_PAID: 'awaitingBuyer',
    BUYER_DISPUTED: 'disputed',
    BUYER_CONFIRMED: 'buyerConfirmed',
    CLOSED: 'closed',
  } as const;
  const per = new Map<string, Record<string, bigint>>();
  for (const r of rows) {
    const n = Number(r.n);
    const cents = BigInt(r.cents as string);
    counts[key[r.status as keyof typeof key]] += n;
    counts.total += n;
    counts.overdue += Number(r.overdue_n);
    const cur = per.get(r.currency as string) ?? {
      total: 0n,
      open: 0n,
      awaitingBuyer: 0n,
      disputed: 0n,
      buyerConfirmed: 0n,
      closed: 0n,
      overdue: 0n,
    };
    cur.total += cents;
    cur[key[r.status as keyof typeof key]] += cents;
    cur.overdue += BigInt(r.overdue_cents as string);
    per.set(r.currency as string, cur);
  }
  return {
    asOf: now.toISOString(),
    overdueDays,
    counts,
    amounts: [...per.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, v]) => ({
        currency,
        total: centsToDecimal(v.total),
        open: centsToDecimal(v.open),
        awaitingBuyer: centsToDecimal(v.awaitingBuyer),
        disputed: centsToDecimal(v.disputed),
        buyerConfirmed: centsToDecimal(v.buyerConfirmed),
        closed: centsToDecimal(v.closed),
        overdue: centsToDecimal(v.overdue),
      })),
  };
}
