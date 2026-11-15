import { Injectable } from '@nestjs/common';
import { SettingsService } from '../settings/settings.service';
import {
  buildWindowPeriods,
  quarterLockState,
  QuarterLockState,
} from './dividend-quarter';

/** R8: is a dividend quarter locked? Reads the XX history so a locked quarter never reopens. */
@Injectable()
export class DividendLockService {
  constructor(private readonly settings: SettingsService) {}

  async state(quarter: string, now: Date): Promise<QuarterLockState & { editWindowDays: number }> {
    const editWindowDays = await this.settings.getDividendEditWindowDays();
    const history = await this.settings.history('dividendEditWindowDays', 200);
    const periods = buildWindowPeriods(
      history.map((h) => ({
        oldValue: h.oldValue as number | null,
        newValue: h.newValue as number | null,
        at: new Date(h.at),
      })),
      editWindowDays,
    );
    return { ...quarterLockState(quarter, now, periods), editWindowDays };
  }
}
