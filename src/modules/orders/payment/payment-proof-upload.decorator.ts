import { MultipartFilesUpload } from '../../../common/decorators/multipart-files-upload.decorator';
import {
  PAYMENT_PROOF_FIELD,
  PAYMENT_PROOF_MAX_BYTES,
} from '../../../common/constants/order.constants';

/** Single payment-proof image upload (max 1 file). */
export function PaymentProofUpload() {
  return MultipartFilesUpload({
    field: PAYMENT_PROOF_FIELD,
    maxCount: 1,
    maxBytes: PAYMENT_PROOF_MAX_BYTES,
  });
}
