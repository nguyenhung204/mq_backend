import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  WalletPinInvalidException,
  WalletPinRequiredException,
  WalletRecipientNotFoundException,
  WalletRecipientUseEmailException,
  WalletTransferSelfException,
} from '../../common/errors/domain.exceptions';
import { WalletTxDirection } from '../../common/constants/wallet.constants';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { WalletService } from './wallet.service';

describe('WalletService — P2P Transfer', () => {
  const ledger = {
    ensureWallet: jest.fn(),
    transferP2P: jest.fn(),
  };
  const users = {
    findByIdOrFail: jest.fn(),
    findActiveByEmail: jest.fn(),
    findByIds: jest.fn(),
  };
  const password = {
    hash: jest.fn(),
    verify: jest.fn(),
  };
  const otp = {
    generateCode: jest.fn(),
    saveWalletPinOtp: jest.fn(),
    verifyWalletPinOtp: jest.fn(),
    clearWalletPinOtp: jest.fn(),
    getTtlMinutes: jest.fn(() => 10),
  };
  const mail = { send: jest.fn() };
  const notify = { toUser: jest.fn().mockResolvedValue(undefined) };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const closure = {
    isDescendantOf: jest.fn(),
    listDownline: jest.fn(),
  };
  const txs = {
    findAndCount: jest.fn().mockResolvedValue([[], 0]),
  };

  const service = new WalletService(
    ledger as never,
    users as never,
    password as never,
    otp as never,
    mail as never,
    notify as never,
    audit as never,
    closure as never,
    txs as never,
    { getPointUsdValue: jest.fn().mockResolvedValue(0.99999) } as never,
    { begin: jest.fn().mockResolvedValue(1), finish: jest.fn() } as never,
  );

  const sender: AuthUser = {
    id: 'user-A',
    email: 'a@example.com',
    roles: [UserRole.SELLER],
    status: UserStatus.ACTIVE,
  };

  const recipient = {
    id: 'user-B',
    email: 'b@example.com',
    fullName: 'User B',
    status: UserStatus.ACTIVE,
    walletPinHash: 'hashed-pin',
    shopId: null,
    mlmRank: 1,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    users.findByIdOrFail.mockResolvedValue({
      ...sender,
      walletPinHash: 'hashed-pin',
    });
    password.verify.mockResolvedValue(true);
    users.findActiveByEmail.mockResolvedValue(recipient);
    closure.isDescendantOf.mockResolvedValue(true);
    ledger.transferP2P.mockResolvedValue({
      outTx: { id: 'tx-out', direction: WalletTxDirection.OUT, amount: '1000.00' },
      inTx: { id: 'tx-in', direction: WalletTxDirection.IN, amount: '1000.00' },
    });
  });

  // ─── SUCCESSFUL TRANSFER ──────────────────────────────────────

  it('successful P2P transfer via email — debit sender, credit receiver', async () => {
    const result = await service.transfer(sender, {
      email: 'b@example.com',
      amount: 1000,
      pin: '123456',
    });

    expect(password.verify).toHaveBeenCalledWith('hashed-pin', '123456');
    expect(ledger.transferP2P).toHaveBeenCalledWith({
      fromUserId: 'user-A',
      toUserId: 'user-B',
      amount: '1000.00',
    });
    expect(result.data.outTxId).toBe('tx-out');
    expect(result.data.inTxId).toBe('tx-in');
    expect(result.data.amount).toBe('1000.00');
    expect(result.data.recipient.email).toBe('b@example.com');
    expect(result.message).toMatch(/successful/i);
  });

  it('notifies both sender and receiver after transfer', async () => {
    await service.transfer(sender, {
      email: 'b@example.com',
      amount: 5000,
      pin: '123456',
    });

    expect(notify.toUser).toHaveBeenCalledTimes(2);
    expect(notify.toUser).toHaveBeenCalledWith(
      'user-A',
      'Transfer sent',
      expect.stringContaining('5000 points'),
      expect.any(String),
      expect.objectContaining({ counterpartUserId: 'user-B' }),
    );
    expect(notify.toUser).toHaveBeenCalledWith(
      'user-B',
      'Transfer received',
      expect.stringContaining('5000 points'),
      expect.any(String),
      expect.objectContaining({ counterpartUserId: 'user-A' }),
    );
  });

  // ─── MQ-06: STEPS OF 1000 ─────────────────────────────────────

  it.each([1, 100, 999, 1500, 2500, '1001.00'])(
    'refuses %s (not a multiple of 1000) before the PIN check',
    async (amount) => {
      await expect(
        service.transfer(sender, { email: 'b@example.com', amount, pin: '123456' }),
      ).rejects.toMatchObject({ response: { error: { code: 'WALLET_TRANSFER_NOT_MULTIPLE' } } });
      expect(password.verify).not.toHaveBeenCalled();
      expect(ledger.transferP2P).not.toHaveBeenCalled();
    },
  );

  it.each([1000, 3000, 6000, 13000])('sends %s', async (amount) => {
    await service.transfer(sender, { email: 'b@example.com', amount, pin: '123456' });
    expect(ledger.transferP2P).toHaveBeenCalledWith(
      expect.objectContaining({ amount: `${amount}.00` }),
    );
  });

  // ─── PIN VERIFICATION ─────────────────────────────────────────

  it('rejects transfer when PIN is wrong', async () => {
    password.verify.mockResolvedValue(false);

    await expect(
      service.transfer(sender, {
        email: 'b@example.com',
        amount: 1000,
        pin: 'wrong',
      }),
    ).rejects.toBeInstanceOf(WalletPinInvalidException);

    expect(ledger.transferP2P).not.toHaveBeenCalled();
  });

  it('rejects transfer when PIN not set', async () => {
    users.findByIdOrFail.mockResolvedValue({
      ...sender,
      walletPinHash: null,
    });

    await expect(
      service.transfer(sender, {
        email: 'b@example.com',
        amount: 1000,
        pin: '123456',
      }),
    ).rejects.toBeInstanceOf(WalletPinRequiredException);
  });

  // ─── SELF-TRANSFER ────────────────────────────────────────────

  it('rejects transfer to self via email', async () => {
    users.findActiveByEmail.mockResolvedValue({
      id: 'user-A',
      email: 'a@example.com',
      fullName: 'Self',
      status: UserStatus.ACTIVE,
    });

    await expect(
      service.transfer(sender, {
        email: 'a@example.com',
        amount: 1000,
        pin: '123456',
      }),
    ).rejects.toBeInstanceOf(WalletTransferSelfException);
  });

  it('rejects transfer to self via userId', async () => {
    users.findByIdOrFail
      .mockResolvedValueOnce({ ...sender, walletPinHash: 'hashed-pin' }) // assertPin
      .mockResolvedValueOnce({ ...sender, status: UserStatus.ACTIVE }); // resolveRecipient

    await expect(
      service.transfer(sender, {
        userId: 'user-A',
        amount: 1000,
        pin: '123456',
      }),
    ).rejects.toBeInstanceOf(WalletTransferSelfException);
  });

  // ─── RECIPIENT RESOLUTION ─────────────────────────────────────

  it('rejects when recipient email not found', async () => {
    users.findActiveByEmail.mockResolvedValue(null);

    await expect(
      service.transfer(sender, {
        email: 'nonexist@example.com',
        amount: 1000,
        pin: '123456',
      }),
    ).rejects.toBeInstanceOf(WalletRecipientNotFoundException);
  });

  it('C4: an unclaimed sub-account (PENDING_ACTIVATION) cannot receive points, by e-mail or by id', async () => {
    users.findActiveByEmail.mockResolvedValue(null); // the by-email lookup only finds ACTIVE accounts
    await expect(
      service.transfer(sender, { email: 'pending@example.com', amount: 1000, pin: '123456' }),
    ).rejects.toBeInstanceOf(WalletRecipientNotFoundException);
    users.findByIdOrFail
      .mockResolvedValueOnce({ ...sender, walletPinHash: 'hashed-pin' }) // assertPin
      .mockResolvedValueOnce({ ...recipient, status: UserStatus.PENDING_ACTIVATION }); // resolveRecipient
    closure.isDescendantOf.mockResolvedValue(true);
    await expect(
      service.transfer(sender, { userId: 'user-B', amount: 1000, pin: '123456' }),
    ).rejects.toBeInstanceOf(WalletRecipientNotFoundException);
  });

  it('rejects userId recipient when not in network', async () => {
    users.findByIdOrFail
      .mockResolvedValueOnce({ ...sender, walletPinHash: 'hashed-pin' }) // assertPin
      .mockResolvedValueOnce({ ...recipient, status: UserStatus.ACTIVE }); // resolveRecipient
    closure.isDescendantOf.mockResolvedValue(false);

    await expect(
      service.transfer(sender, {
        userId: 'user-B',
        amount: 1000,
        pin: '123456',
      }),
    ).rejects.toBeInstanceOf(WalletRecipientUseEmailException);
  });

  it('allows userId recipient when in network', async () => {
    users.findByIdOrFail
      .mockResolvedValueOnce({ ...sender, walletPinHash: 'hashed-pin' }) // assertPin
      .mockResolvedValueOnce({ ...recipient, status: UserStatus.ACTIVE }); // resolveRecipient
    closure.isDescendantOf.mockResolvedValue(true);

    const result = await service.transfer(sender, {
      userId: 'user-B',
      amount: 1000,
      pin: '123456',
    });

    expect(result.data.recipient.userId).toBe('user-B');
  });

  it('rejects when no email or userId provided', async () => {
    await expect(
      service.transfer(sender, {
        amount: 1000,
        pin: '123456',
      }),
    ).rejects.toBeInstanceOf(WalletRecipientNotFoundException);
  });

  // ─── PREVIEW TRANSFER ─────────────────────────────────────────

  it('previewTransfer returns recipient info with network status', async () => {
    users.findActiveByEmail.mockResolvedValue(recipient);
    closure.isDescendantOf.mockResolvedValue(true);

    const result = await service.previewTransfer('user-A', {
      email: 'b@example.com',
    });

    expect(result.userId).toBe('user-B');
    expect(result.maskedEmail).toBe('b***@e***.com');
    expect(result.inNetwork).toBe(true);
  });

  it('N9: preview never returns the full email or name, nor a userId outside the network', async () => {
    users.findActiveByEmail.mockResolvedValue({
      ...recipient,
      email: 'alice.smith@example.com',
      fullName: 'Alice Smith',
    });
    closure.isDescendantOf.mockResolvedValue(false);

    const result = await service.previewTransfer('user-A', {
      email: 'alice.smith@example.com',
    });

    const json = JSON.stringify(result);
    expect(json).not.toContain('alice.smith');
    expect(json).not.toContain('Alice');
    expect(json).not.toContain('Smith');
    expect(json).not.toContain('user-B');
    expect(result).toEqual({
      userId: null,
      maskedEmail: 'a***@e***.com',
      maskedName: 'A*** S***',
      inNetwork: false,
    });
  });

  it('previewTransfer rejects self', async () => {
    users.findActiveByEmail.mockResolvedValue({
      id: 'user-A',
      email: 'a@example.com',
      fullName: 'Self',
      status: UserStatus.ACTIVE,
    });

    await expect(
      service.previewTransfer('user-A', { email: 'a@example.com' }),
    ).rejects.toBeInstanceOf(WalletTransferSelfException);
  });

  // ─── AUDIT ────────────────────────────────────────────────────

  it('logs audit on successful transfer', async () => {
    await service.transfer(sender, {
      email: 'b@example.com',
      amount: 3000,
      pin: '123456',
    });

    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'wallet.transfer',
        outcome: 'success',
        actorId: 'user-A',
        meta: expect.objectContaining({
          toUserId: 'user-B',
          amount: '3000.00',
        }),
      }),
    );
  });
});
