/** Inert RefundCaseRecorder for specs that construct a service which now calls it (C2-1). */
export function refundCaseRecorderStub() {
  return {
    ensureForCancel: jest.fn().mockResolvedValue([]),
    ensureForRma: jest.fn().mockResolvedValue([]),
    syncRmaSent: jest.fn().mockResolvedValue([]),
    syncRmaCompleted: jest.fn().mockResolvedValue([]),
    isShopOwner: jest.fn().mockResolvedValue(false),
    publish: jest.fn().mockResolvedValue(undefined),
  };
}
