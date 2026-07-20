import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../auth/guards/jwt-auth.guard';
import { UsersService } from './users.service';

@ApiTags('UsersAdmin')
@ApiBearerAuth()
@Controller('admin/users')
export class UsersAdminController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermissions('users:list')
  @ApiOperation({ summary: 'List users (paginated)' })
  list(
    @Query('page') page = '1',
    @Query('pageSize') pageSize = '20',
  ) {
    return this.users.listUsers(Number(page) || 1, Number(pageSize) || 20);
  }

  @Post(':userId/lock')
  @RequirePermissions('users:lock')
  @ApiOperation({ summary: 'Lock user and invalidate sessions' })
  lock(@Req() req: { user: { sub: string } }, @Param('userId') userId: string) {
    return this.users.lockUser(req.user.sub, userId);
  }

  @Post(':userId/unlock')
  @RequirePermissions('users:unlock')
  @ApiOperation({ summary: 'Unlock user' })
  unlock(@Req() req: { user: { sub: string } }, @Param('userId') userId: string) {
    return this.users.unlockUser(req.user.sub, userId);
  }

  @Delete(':userId')
  @HttpCode(204)
  @RequirePermissions('users:delete')
  @ApiOperation({
    summary: 'Soft-delete user (status=DELETED, free email, force logout)',
  })
  async remove(@Req() req: { user: { sub: string } }, @Param('userId') userId: string) {
    await this.users.deleteUser(req.user.sub, userId);
  }
}
