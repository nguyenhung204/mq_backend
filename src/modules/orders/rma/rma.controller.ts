import { Idempotent } from '../../../common/decorators/idempotent.decorator';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFiles,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { ListRmaQueryDto } from '../dto/list-rma-query.dto';
import { RemoveRmaEvidenceDto } from '../dto/remove-rma-evidence.dto';
import {
  ApproveRmaDto,
  MarkRefundedDto,
  OpenDisputeDto,
  RejectRmaDto,
  ReturnShippedDto,
} from '../dto/review-rma.dto';
import { RmaEvidenceUpload, RmaRefundProofUpload } from './rma-evidence-upload.decorator';
import { RmaService } from './rma.service';

@ApiTags('Rma')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('rma')
export class RmaController {
  constructor(private readonly rmaService: RmaService) {}

  @Get()
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Shop RMA inbox (seller / warehouse)' })
  listShop(@CurrentUser() user: AuthUser, @Query() query: ListRmaQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.rmaService.listForShop(user.id, user.roles, {
      status: query.status,
      escalated: query.escalated,
      ...pagination,
    });
  }

  @Get('mine')
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Buyer RMA inbox (own returns)' })
  listMine(@CurrentUser() user: AuthUser, @Query() query: ListRmaQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.rmaService.listForBuyer(user.id, user.roles, {
      status: query.status,
      ...pagination,
    });
  }

  @Get(':rmaId')
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'RMA detail for buyer/seller/admin with access' })
  getById(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
  ) {
    return this.rmaService.getByIdForActor(user.id, user.roles, rmaId);
  }

  @Post(':rmaId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Seller (or admin override) approve REQUESTED RMA' })
  approve(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: ApproveRmaDto,
  ) {
    return this.rmaService.approve(user.id, user.roles, rmaId, dto.note, dto.refundAmount);
  }

  @Post(':rmaId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Seller (or admin override) reject REQUESTED RMA' })
  reject(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: RejectRmaDto,
  ) {
    return this.rmaService.reject(user.id, user.roles, rmaId, dto.note);
  }

  @Post(':rmaId/evidence')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @RmaEvidenceUpload()
  @ApiOperation({
    summary:
      'Upload RMA evidence images (multipart field images, max 5 total while REQUESTED)',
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
  @ApiOperation({ summary: 'Remove evidence URLs while RMA is REQUESTED' })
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
  @ApiOperation({ summary: 'Buyer mark return shipped with tracking' })
  markReturnShipped(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: ReturnShippedDto,
  ) {
    return this.rmaService.markReturnShipped(user.id, user.roles, rmaId, dto);
  }

  @Post(':rmaId/return-received')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Seller mark return received (inspection next)' })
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

  @Post(':rmaId/accept-return')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Seller accept return after inspection → REFUND_PENDING' })
  acceptReturn(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.acceptReturn(user.id, user.roles, rmaId, dto.note);
  }

  @Post(':rmaId/reject-return')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Seller reject return after inspection' })
  rejectReturn(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: RejectRmaDto,
  ) {
    return this.rmaService.rejectReturn(user.id, user.roles, rmaId, dto.note);
  }

  @Post(':rmaId/dispute')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Buyer open dispute after RETURN_REJECTED' })
  openDispute(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: OpenDisputeDto,
  ) {
    return this.rmaService.openDispute(user.id, user.roles, rmaId, dto.reason);
  }

  @Post(':rmaId/goods-return-shipped')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary:
      'Seller ship rejected goods back to buyer (GOODS_RETURN_PENDING → SHIPPED)',
  })
  shipGoodsToBuyer(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: ReturnShippedDto,
  ) {
    return this.rmaService.shipGoodsToBuyer(user.id, user.roles, rmaId, dto);
  }

  @Post(':rmaId/goods-return-tracking')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary:
      'Seller update / correct goods-return tracking (PENDING or SHIPPED)',
  })
  updateGoodsReturnTracking(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: ReturnShippedDto,
  ) {
    return this.rmaService.updateGoodsReturnTracking(
      user.id,
      user.roles,
      rmaId,
      dto,
    );
  }

  @Post(':rmaId/goods-return-issue')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary:
      'Buyer report not received / wrong tracking → escalate CS + notify seller',
  })
  reportGoodsReturnIssue(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: OpenDisputeDto,
  ) {
    return this.rmaService.reportGoodsReturnIssue(
      user.id,
      user.roles,
      rmaId,
      dto.reason,
    );
  }

  @Post(':rmaId/confirm-goods-received')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary: 'Buyer confirm goods received back → CLOSED + order DELIVERED',
  })
  confirmGoodsReceived(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.confirmGoodsReceived(
      user.id,
      user.roles,
      rmaId,
      dto.note,
    );
  }

  @Post(':rmaId/refund-proof')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  // BUG-015: with an Idempotency-Key the upload is stored once per key (a retry replays the first answer); without
  // one the last upload replaces the proof, as before. The key names the upload: another file needs another key.
  @Idempotent({ optional: true })
  @RmaRefundProofUpload()
  @ApiOperation({
    summary:
      'Seller upload refund transfer proof (multipart field proof) while REFUND_PENDING. Optional Idempotency-Key: one upload per key',
  })
  uploadRefundProof(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.rmaService.uploadRefundProof(
      user.id,
      user.roles,
      rmaId,
      files?.[0],
    );
  }

  @Post(':rmaId/refund-sent')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary: 'Seller mark external refund sent (requires refund proof uploaded)',
  })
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
  @ApiOperation({ summary: 'Buyer confirm refund received → COMPLETED' })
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
