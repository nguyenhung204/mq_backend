import { MultipartFilesUpload } from '../../../common/decorators/multipart-files-upload.decorator';
import {
  RMA_EVIDENCE_FIELD,
  RMA_EVIDENCE_MAX_BYTES,
  RMA_EVIDENCE_MAX_COUNT,
  RMA_REFUND_PROOF_FIELD,
  RMA_REFUND_PROOF_MAX_BYTES,
} from '../../../common/constants/order.constants';

/** RMA evidence upload — binds RMA image limits to common multipart helper. */
export function RmaEvidenceUpload() {
  return MultipartFilesUpload({
    field: RMA_EVIDENCE_FIELD,
    maxCount: RMA_EVIDENCE_MAX_COUNT,
    maxBytes: RMA_EVIDENCE_MAX_BYTES,
  });
}

/** Single refund-transfer proof image (seller → buyer). */
export function RmaRefundProofUpload() {
  return MultipartFilesUpload({
    field: RMA_REFUND_PROOF_FIELD,
    maxCount: 1,
    maxBytes: RMA_REFUND_PROOF_MAX_BYTES,
  });
}
