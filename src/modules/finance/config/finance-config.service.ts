import { BadRequestException, Injectable } from '@nestjs/common';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { FinanceConfigStatus } from '../../../common/constants/finance-config-status';
import {
  FinanceConfigNotFoundException,
  FinanceConfigNotPendingException,
  ForbiddenActionException,
} from '../../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../../common/pagination';
import { assertMakerChecker } from '../../../common/rbac/maker-checker';
import { resolvePermissionScope } from '../../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { DEFAULT_POINT_USD_VALUE } from '../../../common/constants/wallet.constants';
import { parseStrictDecimalString } from '../../../common/money/money.util';
import { resolvePointUsdValue } from '../../commission/points-conversion';
import { CreateFinanceConfigDto } from '../dto/finance-config.dto';
import { FinanceConfig } from '../entities/finance-config.entity';
import { FinanceCryptoService } from '../shared/finance-crypto.service';
import {
  FinanceConfigRepository,
  ListFinanceConfigsFilter,
} from './finance-config.repository';

@Injectable()
export class FinanceConfigService {
  constructor(
    private readonly repo: FinanceConfigRepository,
    private readonly crypto: FinanceCryptoService,
    private readonly audit: AuditLogger,
  ) {}

  async create(actor: AuthUser, dto: CreateFinanceConfigDto) {
    this.assertCanManage(actor);
    const platformFeePercent = this.assertPercent(
      'platformFeePercent',
      dto.platformFeePercent,
    );
    const commissionPercent = this.assertPercent(
      'commissionPercent',
      dto.commissionPercent,
    );
    const pointUsdValue = await this.resolvePointUsdValueInput(dto.pointUsdValue);
    const saved = await this.repo.insert({
      platformFeePercent,
      commissionPercent,
      pointUsdValue,
      gatewayName: dto.gatewayName?.trim() || null,
      apiKeyEnc: dto.apiKey ? this.crypto.encrypt(dto.apiKey) : null,
      secretKeyEnc: dto.secretKey ? this.crypto.encrypt(dto.secretKey) : null,
      createdByUserId: actor.id,
    });

    this.audit.info({
      action: 'admin.finance.config.create',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'finance_config',
      resourceId: saved.id,
    });

    return {
      message: 'Finance config submitted for approval',
      data: this.toView(saved),
    };
  }

  async list(filter: ListFinanceConfigsFilter) {
    const result = await this.repo.list(filter);
    return {
      message: 'Finance configs retrieved successfully',
      data: toPaginatedData(
        result.items.map((c) => this.toView(c)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getActive() {
    const active = await this.repo.findActive();
    return {
      message: 'Active finance config retrieved successfully',
      data: active ? this.toView(active) : null,
    };
  }

  async approve(actor: AuthUser, configId: string) {
    this.assertCanApprove(actor);
    const cfg = await this.findOrFail(configId);
    const { selfApproved } = assertMakerChecker(actor, cfg.createdByUserId);
    if (cfg.status !== FinanceConfigStatus.PENDING_APPROVAL) {
      throw new FinanceConfigNotPendingException();
    }

    await this.repo.deactivateAllActive();
    cfg.status = FinanceConfigStatus.ACTIVE;
    cfg.rejectionReason = null;
    cfg.reviewedByUserId = actor.id;
    cfg.reviewedAt = new Date();
    cfg.activatedAt = new Date();
    const saved = await this.repo.save(cfg);

    this.audit.info({
      action: 'admin.finance.config.approve',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'finance_config',
      resourceId: saved.id,
      meta: { selfApproved },
    });

    return {
      message: 'Finance config activated',
      data: this.toView(saved),
    };
  }

  async reject(actor: AuthUser, configId: string, reason: string) {
    this.assertCanApprove(actor);
    const cfg = await this.findOrFail(configId);
    const { selfApproved } = assertMakerChecker(actor, cfg.createdByUserId);
    if (cfg.status !== FinanceConfigStatus.PENDING_APPROVAL) {
      throw new FinanceConfigNotPendingException();
    }

    cfg.status = FinanceConfigStatus.REJECTED;
    cfg.rejectionReason = reason.trim();
    cfg.reviewedByUserId = actor.id;
    cfg.reviewedAt = new Date();
    const saved = await this.repo.save(cfg);

    this.audit.info({
      action: 'admin.finance.config.reject',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'finance_config',
      resourceId: saved.id,
      meta: { selfApproved },
    });

    return {
      message: 'Finance config rejected',
      data: this.toView(saved),
    };
  }

  /** Used by payout calculation. */
  async requireActive(): Promise<FinanceConfig> {
    const active = await this.repo.findActive();
    if (!active) {
      throw new FinanceConfigNotFoundException();
    }
    return active;
  }

  /**
   * Global fund percent as fraction (0–1).
   * Reads from active finance_configs.commissionPercent (stored as "2.0000" = 2%).
   * Falls back to 0.02 if no active config.
   */
  async getGlobalFundPercent(): Promise<number> {
    const active = await this.repo.findActive();
    if (!active) return 0.02;
    const pct = Number(active.commissionPercent);
    // 0 is a valid percent (M13: [0, 100]): an admin who saves 0% means no fund, not the 2% fallback. Only a missing or
    // unreadable value falls back.
    if (!Number.isFinite(pct) || pct < 0) return 0.02;
    return pct / 100;
  }

  /** Active 1 PTS = N USD; falls back to 0.99999 when no config. */
  async getPointUsdValue(): Promise<number> {
    const active = await this.repo.findActive();
    return resolvePointUsdValue(active?.pointUsdValue);
  }

  toView(cfg: FinanceConfig) {
    return {
      id: cfg.id,
      platformFeePercent: cfg.platformFeePercent,
      commissionPercent: cfg.commissionPercent,
      pointUsdValue: this.formatPointUsdStored(cfg.pointUsdValue),
      gatewayName: cfg.gatewayName,
      hasApiKey: Boolean(cfg.apiKeyEnc),
      hasSecretKey: Boolean(cfg.secretKeyEnc),
      status: cfg.status,
      rejectionReason: cfg.rejectionReason,
      createdByUserId: cfg.createdByUserId,
      reviewedByUserId: cfg.reviewedByUserId,
      reviewedAt: cfg.reviewedAt?.toISOString() ?? null,
      activatedAt: cfg.activatedAt?.toISOString() ?? null,
      createdAt: cfg.createdAt.toISOString(),
      updatedAt: cfg.updatedAt.toISOString(),
    };
  }

  private async findOrFail(id: string): Promise<FinanceConfig> {
    const cfg = await this.repo.findById(id);
    if (!cfg) throw new FinanceConfigNotFoundException();
    return cfg;
  }

  private formatPointUsdStored(raw: string | null | undefined): string {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return String(DEFAULT_POINT_USD_VALUE);
    return String(Number(n.toFixed(8)));
  }

  /** M13: a percent must be a finite number in [0, 100] with at most 2 decimals. */
  private assertPercent(field: string, raw: string): string {
    const res = parseStrictDecimalString(raw, {
      allowZero: true,
      allowNegative: false,
      maxDecimals: 2,
      maxValue: '100',
    });
    if (!res.ok) {
      throw new BadRequestException(
        `${field} must be a number between 0 and 100 (${res.message})`,
      );
    }
    return res.canonical;
  }

  private async resolvePointUsdValueInput(raw: string | undefined): Promise<string> {
    if (raw === undefined) {
      const active = await this.repo.findActive();
      return this.formatPointUsdStored(active?.pointUsdValue);
    }
    const res = parseStrictDecimalString(raw, {
      allowZero: false,
      allowNegative: false,
      maxDecimals: 8,
      maxValue: '100',
    });
    if (!res.ok) {
      throw new BadRequestException(
        `pointUsdValue must be a number greater than 0 and at most 100 (${res.message})`,
      );
    }
    return String(Number(res.canonical));
  }

  private assertCanManage(actor: AuthUser): void {
    if (
      resolvePermissionScope(actor.roles, Permission.CONFIG_FEE) !==
      PermissionScope.ALL
    ) {
      throw new ForbiddenActionException();
    }
  }

  private assertCanApprove(actor: AuthUser): void {
    const scope = resolvePermissionScope(actor.roles, Permission.CONFIG_FEE);
    if (
      scope !== PermissionScope.ALL &&
      scope !== PermissionScope.APPROVE
    ) {
      throw new ForbiddenActionException();
    }
  }
}
