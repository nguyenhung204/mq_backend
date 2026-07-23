import { randomBytes } from 'crypto';

export function generateOrderCode(now = new Date()): string {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = randomBytes(2).toString('hex').toUpperCase();
  return `ORD-${day}-${suffix}`;
}

export function toMoneyString(value: number): string {
  return value.toFixed(2);
}

export function moneyAdd(...parts: string[]): string {
  const sum = parts.reduce((acc, p) => acc + Number(p), 0);
  return toMoneyString(sum);
}

export function moneyMul(unit: string, qty: number): string {
  return toMoneyString(Number(unit) * qty);
}
