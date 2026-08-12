import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFiles,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { RemoveRmaEvidenceDto } from '../dto/remove-rma-evidence.dto';
import { MarkRefundedDto } from '../dto/review-rma.dto';
import { RmaEvidenceUpload } from './rma-evidence-upload.decorator';
import { RmaService } from './rma.service';

@ApiTags('Rma')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('rma')
export class RmaController {
  constructor(private readonly rmaService: RmaService) {}

  @Post(':rmaId/evidence')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @RmaEvidenceUpload()
  @ApiOperation({
    summary:
      'Upload RMA evidence images (multipart field images, max 5 total while PENDING)',
  })
  uploadEvidence(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.rmaService.uploadEvidence(
      user.id,
      user.roles,
      rmaId,
      files,
    );
  }

  @Delete(':rmaId/evidence')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Remove evidence URLs while RMA is PENDING' })
  removeEvidence(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: RemoveRmaEvidenceDto,
  ) {
    return this.rmaService.removeEvidence(
      user.id,
      user.roles,
      rmaId,
      dto.urls,
    );
  }

  @Post(':rmaId/return-shipped')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Buyer/seller mark approved RMA return shipped' })
  markReturnShipped(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.markReturnShipped(
      user.id,
      user.roles,
      rmaId,
      dto.note,
    );
  }

  @Post(':rmaId/return-received')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Seller mark RMA return received; refund pending' })
  markReturnReceived(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.markReturnReceived(
      user.id,
      user.roles,
      rmaId,
      dto.note,
    );
  }

  @Post(':rmaId/refund-sent')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Seller mark RMA refund sent' })
  markRefundSent(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.markRefundSent(user.id, user.roles, rmaId, dto.note);
  }

  @Post(':rmaId/confirm-completed')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Buyer confirm RMA completed' })
  confirmCompleted(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.confirmCompleted(
      user.id,
      user.roles,
      rmaId,
      dto.note,
    );
  }
}
