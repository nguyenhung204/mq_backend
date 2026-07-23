import { MultipartFilesUpload } from '../../../common/decorators/multipart-files-upload.decorator';
import {
  PRODUCT_IMAGE_FIELD,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MAX_COUNT,
} from './product-image.constants';

/** Product/variant gallery upload — binds product image limits to common multipart helper. */
export function ProductImageUpload() {
  return MultipartFilesUpload({
    field: PRODUCT_IMAGE_FIELD,
    maxCount: PRODUCT_IMAGE_MAX_COUNT,
    maxBytes: PRODUCT_IMAGE_MAX_BYTES,
  });
}
