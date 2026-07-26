import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'mlm_closure' })
@Index(['ancestorId', 'depth'])
@Index(['descendantId'])
export class MlmClosure {
  @PrimaryColumn({ name: 'ancestor_id', type: 'uuid' })
  ancestorId: string;

  @PrimaryColumn({ name: 'descendant_id', type: 'uuid' })
  descendantId: string;

  @Column({ type: 'smallint' })
  depth: number;
}
