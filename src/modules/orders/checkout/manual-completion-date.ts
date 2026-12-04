import { BadRequestException } from '@nestjs/common';

/** MQ-01: a typed completion date means 00:00 of that day in Asia/Taipei (the settlement time zone). */
export function manualCompletionInstant(date: string): Date {
  const at = new Date(`${date}T00:00:00+08:00`);
  // 2026-02-30 rolls over in Date: compare the Taipei calendar date back
  if (Number.isNaN(at.getTime()) || new Date(at.getTime() + 8 * 3600_000).toISOString().slice(0, 10) !== date) {
    throw new BadRequestException('completionDate is not a calendar date');
  }
  return at;
}
