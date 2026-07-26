import { IsString } from 'class-validator';
import { BackupType } from '../entities/backup.entity';

export class CreateBackupDto {
  @IsString()
  backupType: BackupType;
}
