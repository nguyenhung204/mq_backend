import {
  BackupAlreadyInProgressException,
  BackupNotFoundException,
  BackupPartialUnsupportedException,
} from '../../common/errors/domain.exceptions';
import { BackupsService } from './backups.service';
import { Backup, BackupStatus, BackupType } from './entities/backup.entity';

type Repo = {
  findOne: jest.Mock;
  findOneBy: jest.Mock;
  find: jest.Mock;
  create: jest.Mock;
  save: jest.Mock;
  update: jest.Mock;
};

function setup() {
  const repo: Repo = {
    findOne: jest.fn().mockResolvedValue(null),
    findOneBy: jest.fn(),
    find: jest.fn().mockResolvedValue([]),
    create: jest.fn((v: Partial<Backup>) => ({ id: 'b1', ...v })),
    save: jest.fn(async (v: Backup) => v),
    update: jest.fn(),
  };
  const queue = { add: jest.fn().mockResolvedValue(undefined) };
  const storage = { getObjectStream: jest.fn().mockResolvedValue('STREAM') };
  const audit = { info: jest.fn(), error: jest.fn() };
  const service = new BackupsService(
    repo as never,
    queue as never,
    storage as never,
    audit as never,
  );
  return { repo, queue, storage, audit, service };
}

describe('BackupsService', () => {
  it('rejects non-FULL backups before touching the DB', async () => {
    const { service, repo } = setup();
    await expect(
      service.create('u1', { backupType: 'PARTIAL' } as never),
    ).rejects.toBeInstanceOf(BackupPartialUnsupportedException);
    expect(repo.findOne).not.toHaveBeenCalled();
  });

  it('rejects when a backup is already queued or running', async () => {
    const { service, repo, queue } = setup();
    repo.findOne.mockResolvedValue({ id: 'old', status: BackupStatus.RUNNING, createdAt: new Date() });
    await expect(
      service.create('u1', { backupType: BackupType.FULL } as never),
    ).rejects.toBeInstanceOf(BackupAlreadyInProgressException);
    expect(queue.add).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('looks for both QUEUED and RUNNING backups when checking for an active one', async () => {
    const { service, repo } = setup();
    await service.create('u1', { backupType: BackupType.FULL } as never);
    const arg = repo.findOne.mock.calls[0][0] as {
      where: Array<{ status: BackupStatus }>;
    };
    expect(arg.where.map((w) => w.status).sort()).toEqual(
      [BackupStatus.QUEUED, BackupStatus.RUNNING].sort(),
    );
  });

  it('queues a FULL backup and writes an audit entry', async () => {
    const { service, queue, audit } = setup();
    const b = await service.create('u1', {
      backupType: BackupType.FULL,
    } as never);
    expect(b).toMatchObject({
      status: BackupStatus.QUEUED,
      progress: 0,
      createdBy: 'u1',
    });
    expect(queue.add).toHaveBeenCalledWith('full-backup', { backupId: 'b1' });
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.backup.created',
        actorId: 'u1',
      }),
    );
  });

  it('marks the backup FAILED and rethrows when enqueueing fails', async () => {
    const { service, queue, repo, audit } = setup();
    queue.add.mockRejectedValue(new Error('redis down'));
    await expect(
      service.create('u1', { backupType: BackupType.FULL } as never),
    ).rejects.toThrow('redis down');
    const lastSaved = repo.save.mock.calls[
      repo.save.mock.calls.length - 1
    ][0] as Backup;
    expect(lastSaved.status).toBe(BackupStatus.FAILED);
    expect(lastSaved.error).toBe('redis down');
    expect(lastSaved.finishedAt).toBeInstanceOf(Date);
    expect(audit.info).not.toHaveBeenCalled();
  });

  it('get throws BackupNotFound for unknown ids', async () => {
    const { service, repo } = setup();
    repo.findOneBy.mockResolvedValue(null);
    await expect(service.get('x')).rejects.toBeInstanceOf(
      BackupNotFoundException,
    );
  });

  it('getDownload only serves SUCCESS backups that have a storage key', async () => {
    const { service, repo, storage } = setup();
    repo.findOneBy.mockResolvedValue({
      id: 'b',
      status: BackupStatus.RUNNING,
      storageKey: 'k',
    });
    await expect(service.getDownload('u', 'b')).rejects.toBeInstanceOf(
      BackupNotFoundException,
    );
    repo.findOneBy.mockResolvedValue({
      id: 'b',
      status: BackupStatus.SUCCESS,
      storageKey: null,
    });
    await expect(service.getDownload('u', 'b')).rejects.toBeInstanceOf(
      BackupNotFoundException,
    );
    expect(storage.getObjectStream).not.toHaveBeenCalled();
  });

  it('getDownload streams a finished backup and audits the download', async () => {
    const { service, repo, storage, audit } = setup();
    repo.findOneBy.mockResolvedValue({
      id: 'b',
      status: BackupStatus.SUCCESS,
      storageKey: 'k',
    });
    const res = await service.getDownload('admin', 'b');
    expect(storage.getObjectStream).toHaveBeenCalledWith('k');
    expect(res.stream).toBe('STREAM');
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.backup.downloaded',
        actorId: 'admin',
      }),
    );
  });

  it('markRunning / markSuccess / markFailed move the state machine and record details', async () => {
    const { service, repo, audit } = setup();
    const row: Partial<Backup> = { id: 'b', createdBy: 'u1', error: 'old' };
    repo.findOneBy.mockResolvedValue(row);

    await service.markRunning('b', '16.2');
    expect(row).toMatchObject({
      status: BackupStatus.RUNNING,
      progress: 10,
      postgresVersion: '16.2',
      error: null,
    });

    await service.markSuccess('b', {
      storageKey: 'k',
      fileName: 'f.sql',
      fileSize: 5,
      checksum: 'abc',
    } as never);
    expect(row).toMatchObject({
      status: BackupStatus.SUCCESS,
      progress: 100,
      storageKey: 'k',
      error: null,
    });

    await service.markFailed('b', 'plain string error');
    expect(row).toMatchObject({
      status: BackupStatus.FAILED,
      error: 'plain string error',
    });
    expect(audit.error).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.backup.failed',
        reason: 'plain string error',
      }),
    );
  });

  it('updateProgress only sets status when provided', async () => {
    const { service, repo } = setup();
    await service.updateProgress('b', 50);
    expect(repo.update).toHaveBeenLastCalledWith('b', { progress: 50 });
    await service.updateProgress('b', 60, BackupStatus.RUNNING);
    expect(repo.update).toHaveBeenLastCalledWith('b', {
      progress: 60,
      status: BackupStatus.RUNNING,
    });
  });
});
