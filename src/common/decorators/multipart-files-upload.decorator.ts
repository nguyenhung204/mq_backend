import { applyDecorators, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import { memoryStorage } from 'multer';

export interface MultipartFilesUploadOptions {
  field: string;
  maxCount: number;
  maxBytes: number;
}

/** Swagger multipart + Multer memory upload for a file array field. */
export function MultipartFilesUpload(options: MultipartFilesUploadOptions) {
  const { field, maxCount, maxBytes } = options;

  return applyDecorators(
    ApiConsumes('multipart/form-data'),
    ApiBody({
      schema: {
        type: 'object',
        required: [field],
        properties: {
          [field]: {
            type: 'array',
            items: { type: 'string', format: 'binary' },
            maxItems: maxCount,
          },
        },
      },
    }),
    UseInterceptors(
      FilesInterceptor(field, maxCount, {
        storage: memoryStorage(),
        limits: {
          fileSize: maxBytes,
          files: maxCount,
        },
      }),
    ),
  );
}
