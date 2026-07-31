import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Warehouse } from './entities/warehouse.entity';

export interface InsertWarehouseData {
  shopId: string;
  code: string;
  address?: string | null;
  countryCode?: string;
}

@Injectable()
export class WarehouseRepository {
  constructor(
    @InjectRepository(Warehouse)
    private readonly orm: Repository<Warehouse>,
  ) {}

  async findByShopAndCode(
    shopId: string,
    code: string,
  ): Promise<Warehouse | null> {
    return this.orm.findOne({ where: { shopId, code } });
  }

  async findById(id: string): Promise<Warehouse | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findAllByShop(shopId: string): Promise<Warehouse[]> {
    return this.orm.find({
      where: { shopId },
      order: { createdAt: 'ASC' },
    });
  }

  async insert(data: InsertWarehouseData): Promise<Warehouse> {
    const warehouse = this.orm.create({
      shopId: data.shopId,
      code: data.code,
      address: data.address ?? null,
      countryCode: data.countryCode ?? 'VN',
    });
    return this.orm.save(warehouse);
  }
}
