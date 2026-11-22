import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import {
  RefundCaseActorRole,
  RefundCaseEventKind,
  RefundCaseOnBehalfOf,
  RefundCaseStatus,
} from '../refund-case.constants';

/** C2-1: append-only history of a refund case (row trigger rejects UPDATE/DELETE, statement trigger TRUNCATE). */
@Entity({ name: 'refund_case_events' })
@Index('uq_refund_case_events_seq', ['caseId', 'seq'], { unique: true })
export class RefundCaseEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'case_id', type: 'uuid' })
  caseId: string;

  @Column({ type: 'int' })
  seq: number;

  /** Statement time (clock_timestamp), so events of one case sort in commit order. */
  @Column({ type: 'timestamptz', default: () => 'clock_timestamp()' })
  at: Date;

  @Column({ type: 'varchar', length: 24 })
  kind: RefundCaseEventKind;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId: string | null;

  @Column({ name: 'actor_role', type: 'varchar', length: 16 })
  actorRole: RefundCaseActorRole;

  @Column({ name: 'on_behalf_of', type: 'varchar', length: 8, nullable: true })
  onBehalfOf: RefundCaseOnBehalfOf | null;

  @Column({ name: 'from_status', type: 'varchar', length: 24, nullable: true })
  fromStatus: RefundCaseStatus | null;

  @Column({ name: 'to_status', type: 'varchar', length: 24 })
  toStatus: RefundCaseStatus;

  @Column({ name: 'amount_cents', type: 'bigint' })
  amountCents: string;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  reference: string | null;
}
