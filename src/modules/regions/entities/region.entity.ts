import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/** C3a: country region catalog (TW, VN, MY, SG). Adding a region = inserting a row. */
@Entity({ name: 'regions' })
export class Region {
  @PrimaryColumn({ type: 'varchar', length: 8 })
  code: string;

  @Column({ type: 'varchar', length: 64 })
  name: string;

  /** IANA zone of the region calendar (day / month / quarter boundaries). */
  @Column({ name: 'iana_tz', type: 'varchar', length: 64 })
  ianaTz: string;

  @Column({ type: 'boolean', default: true })
  enabled: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
