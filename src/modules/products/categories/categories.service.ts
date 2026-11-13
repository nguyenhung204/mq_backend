import { Injectable, OnModuleInit } from '@nestjs/common';
import {
  CategoryNotFoundException,
  CategoryParentCycleException,
  CategorySlugTakenException,
} from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { CategoriesRepository } from './categories.repository';
import { Category } from '../entities/category.entity';

const DEFAULT_CATEGORIES: Array<{
  slug: string;
  name: string;
  nameVi: string;
  nameTw: string;
}> = [
  { slug: 'electronics', name: 'Electronics', nameVi: 'Điện tử', nameTw: '電子產品' },
  { slug: 'fashion', name: 'Fashion', nameVi: 'Thời trang', nameTw: '時尚' },
  { slug: 'home-living', name: 'Home & Living', nameVi: 'Nhà cửa & đời sống', nameTw: '居家生活' },
  { slug: 'beauty', name: 'Beauty', nameVi: 'Làm đẹp', nameTw: '美妝' },
  { slug: 'toys', name: 'Toys', nameVi: 'Đồ chơi', nameTw: '玩具' },
];

@Injectable()
export class CategoriesService implements OnModuleInit {
  constructor(
    private readonly categoriesRepository: CategoriesRepository,
    private readonly audit: AuditLogger,
  ) {}

  async onModuleInit(): Promise<void> {
    const count = await this.categoriesRepository.count();
    if (count > 0) {
      return;
    }
    for (const item of DEFAULT_CATEGORIES) {
      await this.categoriesRepository.insert({
        id: this.toCategoryId(item.slug),
        slug: item.slug,
        name: item.name,
        nameVi: item.nameVi,
        nameTw: item.nameTw,
        parentId: null,
      });
    }
  }

  async list() {
    const items = await this.categoriesRepository.findAll();
    return {
      message: 'Categories retrieved successfully',
      data: { items: items.map((item) => this.toView(item)) },
    };
  }

  async create(
    actorId: string,
    input: {
      name: string;
      nameVi?: string;
      nameTw?: string;
      slug?: string;
      parentId?: string | null;
    },
  ) {
    const slug = (input.slug ?? this.slugify(input.name)).toLowerCase();
    const existing = await this.categoriesRepository.findBySlug(slug);
    if (existing) {
      throw new CategorySlugTakenException();
    }

    if (input.parentId) {
      await this.assertCategoryExists(input.parentId);
    }

    const saved = await this.categoriesRepository.insert({
      id: this.toCategoryId(slug),
      slug,
      name: input.name,
      nameVi: input.nameVi ?? input.name,
      nameTw: input.nameTw ?? null,
      parentId: input.parentId ?? null,
    });

    this.audit.info({
      action: 'admin.category.create',
      outcome: 'success',
      actorId,
      resourceType: 'category',
      resourceId: saved.id,
    });

    return {
      message: 'Category created successfully',
      data: this.toView(saved),
    };
  }

  async update(
    actorId: string,
    categoryId: string,
    input: {
      name?: string;
      nameVi?: string | null;
      nameTw?: string | null;
      parentId?: string | null;
    },
  ) {
    const category = await this.assertCategoryExists(categoryId);

    if (input.parentId) {
      if (input.parentId === categoryId) {
        throw new CategoryParentCycleException();
      }
      await this.assertCategoryExists(input.parentId);
    }

    if (input.name !== undefined) {
      category.name = input.name;
    }
    if (input.nameVi !== undefined) {
      category.nameVi = input.nameVi ?? category.name;
    }
    if (input.nameTw !== undefined) {
      category.nameTw = input.nameTw;
    }

    // P5: a re-parent is cycle-checked inside the repository (locked tx).
    const saved =
      input.parentId !== undefined
        ? await this.categoriesRepository.saveWithParent(
            category,
            input.parentId,
          )
        : await this.categoriesRepository.save(category);

    this.audit.info({
      action: 'admin.category.update',
      outcome: 'success',
      actorId,
      resourceType: 'category',
      resourceId: saved.id,
    });

    return {
      message: 'Category updated successfully',
      data: this.toView(saved),
    };
  }

  async assertCategoryExists(categoryId: string): Promise<Category> {
    const category = await this.categoriesRepository.findById(categoryId);
    if (!category) {
      throw new CategoryNotFoundException();
    }
    return category;
  }

  toView(category: Category) {
    return {
      id: category.id,
      slug: category.slug,
      name: category.name,
      nameVi: category.nameVi,
      nameTw: category.nameTw,
      parentId: category.parentId,
    };
  }

  private toCategoryId(slug: string): string {
    return `cat-${slug}`;
  }

  private slugify(value: string): string {
    return value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
  }
}
