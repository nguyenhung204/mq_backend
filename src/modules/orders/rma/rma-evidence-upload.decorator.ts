import { MultipartFilesUpload } from '../../../common/decorators/multipart-files-upload.decorator';
import {
  RMA_EVIDENCE_FIELD,
  RMA_EVIDENCE_MAX_BYTES,
  RMA_EVIDENCE_MAX_COUNT,
} from '../../../common/constants/order.constants';

/** RMA evidence upload — binds RMA image limits to common multipart helper. */
export function RmaEvidenceUpload() {
  return MultipartFilesUpload({
    field: RMA_EVIDENCE_FIELD,
    maxCount: RMA_EVIDENCE_MAX_COUNT,
    maxBytes: RMA_EVIDENCE_MAX_BYTES,
  });
}
