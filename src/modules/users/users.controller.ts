import {
  Body,
  Controller,
  Get,
  Patch,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { badRequest } from '../../common/errors/http.exceptions';
import { UsersService } from './users.service';
import {
  ChangePasswordDto,
  RequestEmailOtpDto,
  UpdateProfileDto,
  VerifyEmailOtpDto,
} from './dto/profile.dto';

@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get current profile' })
  me(@Req() req: { user: { sub: string } }) {
    return this.users.getMe(req.user.sub);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update profile fields' })
  updateMe(@Req() req: { user: { sub: string } }, @Body() dto: UpdateProfileDto) {
    return this.users.updateProfile(req.user.sub, dto);
  }

  @Post('me/avatar')
  @UseInterceptors(
    FileInterceptor('avatar', { limits: { fileSize: 3 * 1024 * 1024 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload avatar (jpeg/png/webp ≤3MB → stored as WebP in MinIO)',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['avatar'],
      properties: {
        avatar: { type: 'string', format: 'binary' },
      },
    },
  })
  uploadAvatar(
    @Req() req: { user: { sub: string } },
    @UploadedFile() file?: { originalname: string; mimetype: string; buffer: Buffer },
  ) {
    if (!file?.buffer?.length) {
      throw badRequest('AVATAR_REQUIRED', 'Avatar file is required');
    }
    return this.users.uploadAvatar(req.user.sub, {
      mime: file.mimetype || 'application/octet-stream',
      buffer: file.buffer,
    });
  }

  @Post('me/email/request-otp')
  @ApiOperation({ summary: 'Request OTP for email change' })
  requestEmailOtp(@Req() req: { user: { sub: string } }, @Body() dto: RequestEmailOtpDto) {
    return this.users.requestEmailChangeOtp(req.user.sub, dto.email);
  }

  @Post('me/email/verify-otp')
  @ApiOperation({ summary: 'Verify OTP and change email' })
  verifyEmailOtp(@Req() req: { user: { sub: string } }, @Body() dto: VerifyEmailOtpDto) {
    return this.users.verifyEmailChangeOtp(req.user.sub, dto.email, dto.code);
  }

  @Patch('me/password')
  @ApiOperation({ summary: 'Change password' })
  changePassword(@Req() req: { user: { sub: string } }, @Body() dto: ChangePasswordDto) {
    return this.users.changePassword(req.user.sub, dto.currentPassword, dto.newPassword);
  }
}
