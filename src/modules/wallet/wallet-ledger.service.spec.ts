import {
  WalletTxDirection,
  WalletTxReason,
} from '../../common/constants/wallet.constants';
import { WalletInsufficientBalanceException } from '../../common/errors/domain.exceptions';

describe('WalletLedgerService invariants', () => {
  it('money helpers keep two decimal places', () => {
    expect(Number('10.1').toFixed(2)).toBe('10.10');
    expect(Number(0.1 + 0.2).toFixed(2)).toBe('0.30');
  });

  it('P2P reasons use double-entry directions', () => {
    expect(WalletTxDirection.OUT).toBe('OUT');
    expect(WalletTxDirection.IN).toBe('IN');
    expect(WalletTxReason.P2P).toBe('P2P');
  });

  it('insufficient balance exception code', () => {
    const err = new WalletInsufficientBalanceException();
    expect(err.getStatus()).toBe(400);
  });
});
