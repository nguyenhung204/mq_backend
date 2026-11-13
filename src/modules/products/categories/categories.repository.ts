import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { CategoryParentCycleException } from '../../../common/errors/domain.exceptions';
import { Category } from '../entities/category.entity';

/** Far deeper than any real catalogue; bounds the recursive CTE. */
export const CATEGORY_MAX_DEPTH = 32;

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

  /**
   * Find a category and all its descendants (children, grandchildren...).
   * Returns array of category IDs including the given ID itself.
   * P5: the depth cap makes the walk terminate even if bad data already
   * contains a parent cycle (UNION ALL alone would recurse forever).
   */
  async findDescendantIds(
    categoryId: string,
    manager: EntityManager = this.orm.manager,
  ): Promise<string[]> {
    const rows: Array<{ id: string }> = await manager.query(
      `
      WITH RECURSIVE descendants AS (
        SELECT id, 0 AS depth FROM categories WHERE id = $1
        UNION ALL
        SELECT c.id, d.depth + 1 FROM categories c
        INNER JOIN descendants d ON c.parent_id = d.id
        WHERE d.depth < ${CATEGORY_MAX_DEPTH}
      )
      SELECT DISTINCT id FROM descendants
      `,
      [categoryId],
    );
    return rows.map((r) => r.id);
  }

  /**
   * P5: re-parent under a tree-wide advisory lock so two concurrent moves
   * (A under B and B under A) cannot both pass the cycle check.
   */
  async saveWithParent(
    category: Category,
    parentId: string | null,
  ): Promise<Category> {
    return this.orm.manager.transaction(async (manager) => {
      await manager.query(
        `SELECT pg_advisory_xact_lock(hashtext('categories_tree'))`,
      );
      if (parentId) {
        const descendants = await this.findDescendantIds(category.id, manager);
        if (descendants.includes(parentId)) {
          throw new CategoryParentCycleException();
        }
      }
      category.parentId = parentId;
      return manager.save(Category, category);
    });
  }
}
