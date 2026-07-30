import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Category } from '../entities/category.entity';

@Injectable()
export class CategoriesRepository {
  constructor(
    @InjectRepository(Category)
    private readonly orm: Repository<Category>,
  ) {}

  async findAll(): Promise<Category[]> {
    return this.orm.find({ order: { name: 'ASC' } });
  }

  async findById(id: string): Promise<Category | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findByIds(ids: string[]): Promise<Category[]> {
    if (ids.length === 0) return [];
    return this.orm
      .createQueryBuilder('category')
      .where('category.id IN (:...ids)', { ids })
      .getMany();
  }

  async findBySlug(slug: string): Promise<Category | null> {
    return this.orm.findOne({ where: { slug } });
  }

  async insert(data: {
    id: string;
    slug: string;
    name: string;
    nameVi: string;
    nameTw?: string | null;
    parentId: string | null;
  }): Promise<Category> {
    const category = this.orm.create(data);
    return this.orm.save(category);
  }

  async save(category: Category): Promise<Category> {
    return this.orm.save(category);
  }

  async count(): Promise<number> {
    return this.orm.count();
  }
}
