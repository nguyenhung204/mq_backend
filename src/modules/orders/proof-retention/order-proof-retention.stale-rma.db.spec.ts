import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { RmaStatus } from '../../../common/constants/rma-status';
import {
  dropScratchDb,
  openScratchDb,
} from '../../../common/testing/scratch-db';
import { OrderProofKind } from '../entities/order-proof-file.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { RmaRepository } from '../rma/rma.repository';
import { OrderProofRetentionJob } from './order-proof-retention.job';

/**
 * Review round 3 N1: the retention job deletes files from storage (slow) and then updated the RMA it had read
 * BEFORE: a buyer confirmation in between was reverted (COMPLETED -> REFUND_SENT). It must change only the
 * proof columns of the fresh row.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)(
  'OrderProofRetentionJob vs a concurrent RMA transition (real DB)',
  () => {
    jest.setTimeout(120000);
    let ds: DataSource;
    let repo: RmaRepository;
    const U = (n: number) =>
      `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    let seq = 0;

    beforeAll(async () => {
      ds = await openScratchDb('t_ret_stale', {
        entities: [RmaRequest],
        synchronize: true,
      });
      repo = new RmaRepository(ds.getRepository(RmaRequest));
    });
    afterAll(async () => {
      await dropScratchDb(ds, 't_ret_stale');
    });

    async function rma(
      status: RmaStatus,
      evidence: string[],
      proof: string | null,
    ) {
      seq += 1;
      const id = U(100 + seq);
      await ds.query(
        `INSERT INTO rma_requests (id, order_id, buyer_id, shop_id, status, reason, bank_info, evidence_urls, refund_proof_url) VALUES ($1,$2,$3,$4,$5,'r','{"bankName":"b","accountNumber":"1","accountName":"a"}',$6,$7)`,
        [id, U(1), U(2), U(3), status, JSON.stringify(evidence), proof],
      );
      return id;
    }
    const row = async (id: string) =>
      (
        await ds.query(
          'SELECT status, evidence_urls, evidence_purged_count, refund_proof_url, refund_proof_purged_at FROM rma_requests WHERE id = $1',
          [id],
        )
      )[0];

    function jobWith(
      files: Array<Record<string, unknown>>,
      onDelete: () => Promise<void>,
    ) {
      const proofFiles = {
        findDueForPurge: jest
          .fn()
          .mockResolvedValueOnce(files)
          .mockResolvedValue([]),
        findPaymentDueForPurge: jest.fn().mockResolvedValue([]),
        stampPurge: jest.fn(),
        findClosedAt: jest.fn(),
      };
      const rmaImages = {
        tryDeleteUrls: jest.fn(async () => {
          await onDelete();
          return true;
        }),
      };
      const j = new OrderProofRetentionJob(
        proofFiles as never,
        { findById: jest.fn().mockResolvedValue(null) } as never,
        repo,
        { tryDeleteByUrl: jest.fn() } as never,
        rmaImages as never,
        {
          toUser: jest.fn(),
          toShopOwner: jest.fn(),
          dispatch: jest.fn(),
        } as never,
        ds as never,
        logger as never,
      );
      return { j, proofFiles };
    }

    it.each([
      [RmaStatus.REFUND_SENT, RmaStatus.COMPLETED],
      [RmaStatus.REFUND_PENDING, RmaStatus.REFUND_SENT],
    ])(
      'a %s RMA that became %s while the files were deleted keeps its new status; the purge is applied to the fresh evidence list (5 rounds)',
      async (from, to) => {
        for (let i = 0; i < 5; i += 1) {
          const id = await rma(from, ['old.webp', 'keep.webp'], 'proof.webp');
          const { j } = jobWith(
            [
              {
                id: `f${seq}`,
                kind: OrderProofKind.RMA_EVIDENCE,
                orderId: U(1),
                rmaId: id,
                url: 'old.webp',
                uploadedAt: new Date(0),
              },
              {
                id: `g${seq}`,
                kind: OrderProofKind.RMA_REFUND,
                orderId: U(1),
                rmaId: id,
                url: 'proof.webp',
                uploadedAt: new Date(0),
              },
            ],
            async () => {
              // the buyer confirms / the seller marks sent while storage is being cleaned, and a new upload arrives
              await ds.query(
                `UPDATE rma_requests SET status = $2, evidence_urls = '["old.webp","keep.webp","new.webp"]' WHERE id = $1`,
                [id, to],
              );
            },
          );
          await j.purgeDue(new Date());
          const r = await row(id);
          expect(r.status).toBe(to);
          expect(JSON.parse(r.evidence_urls as string)).toEqual([
            'keep.webp',
            'new.webp',
          ]); // purged file gone, the newer upload kept
          expect(r.evidence_purged_count).toBe(1);
          expect(r.refund_proof_url).toBeNull();
          expect(r.refund_proof_purged_at).not.toBeNull();
        }
      },
    );

    describe('RmaRepository proof-field updates (evidence list / refund proof)', () => {
      it('concurrent appends keep every upload (no lost update), status never changes, a closed request refuses', async () => {
        const id = await rma(RmaStatus.REQUESTED, ['a.webp'], null);
        await Promise.all(
          ['b.webp', 'c.webp', 'd.webp', 'e.webp'].map((u) =>
            repo.mutateProofFields(
              id,
              (f) => ({ evidenceUrls: [...(f.evidenceUrls ?? []), u] }),
              [RmaStatus.PENDING, RmaStatus.REQUESTED],
            ),
          ),
        );
        const r = await row(id);
        expect(
          (JSON.parse(r.evidence_urls as string) as string[]).sort(),
        ).toEqual(['a.webp', 'b.webp', 'c.webp', 'd.webp', 'e.webp']);
        expect(r.status).toBe(RmaStatus.REQUESTED);
        await ds.query(
          `UPDATE rma_requests SET status = 'APPROVED' WHERE id = $1`,
          [id],
        );
        expect(
          await repo.mutateProofFields(id, () => ({ evidenceUrls: [] }), [
            RmaStatus.PENDING,
            RmaStatus.REQUESTED,
          ]),
        ).toBeNull();
        expect(
          JSON.parse((await row(id)).evidence_urls as string),
        ).toHaveLength(5);
      });

      it('patchIf writes only the given columns and only in the given statuses (refund proof)', async () => {
        const id = await rma(RmaStatus.REFUND_PENDING, [], null);
        expect(
          await repo.patchIf(id, [RmaStatus.REFUND_SENT], {
            refundProofUrl: 'x',
          }),
        ).toBe(0);
        expect(
          await repo.patchIf(id, [RmaStatus.REFUND_PENDING], {
            refundProofUrl: 'x.webp',
            refundProofPurgedAt: null,
          }),
        ).toBe(1);
        const r = await row(id);
        expect(r).toMatchObject({
          status: RmaStatus.REFUND_PENDING,
          refund_proof_url: 'x.webp',
        });
      });
    });
  },
);
