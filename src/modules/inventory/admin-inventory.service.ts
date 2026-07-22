import { Injectable } from '@nestjs/common';
import { InventorySlipStatus } from '../../common/constants/inventory-slip-status';
import { InventorySlipNotFoundException } from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { InventorySlipItemRepository } from './inventory-slip-item.repository';
import { InventorySlipRepository } from './inventory-slip.repository';
import { InventorySlipService } from './inventory-slip.service';

export interface AdminListSlipsInput extends PaginationInput {
  status?: InventorySlipStatus;
  shopId?: string;
}

@Injectable()
export class AdminInventoryService {
  constructor(
    private readonly slipRepo: InventorySlipRepository,
    private readonly itemRepo: InventorySlipItemRepository,
    private readonly slipService: InventorySlipService,
  ) {}

  async listSlips(input: AdminListSlipsInput) {
    const result = await this.slipRepo.listAdmin({
      shopId: input.shopId,
      status: input.status,
      page: input.page,
      pageSize: input.pageSize,
    });

    const itemsBySlip = await this.itemRepo.findBySlipIds(
      result.items.map((s) => s.id),
    );

    return {
      message: 'Inventory slips retrieved successfully',
      data: toPaginatedData(
        result.items.map((s) =>
          this.slipService.toView(s, itemsBySlip.get(s.id) ?? []),
        ),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getSlip(slipId: string) {
    const slip = await this.slipRepo.findById(slipId);
    if (!slip) throw new InventorySlipNotFoundException();
    const items = await this.itemRepo.findBySlipId(slip.id);

    return {
      message: 'Inventory slip retrieved successfully',
      data: this.slipService.toView(slip, items),
    };
  }

  async approveSlip(actorId: string, slipId: string) {
    return this.slipService.processAsAdmin(actorId, slipId, 'approve');
  }

  async rejectSlip(actorId: string, slipId: string) {
    return this.slipService.processAsAdmin(actorId, slipId, 'reject');
  }
}
