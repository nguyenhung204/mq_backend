import { Injectable } from '@nestjs/common';
import {
  addCents,
  centsBigIntToString,
  mulCentsInt,
  parseDecimalToCentsBigInt,
  subCents,
} from '../../../common/money/money.util';
import { LandingCostRequestDto } from '../dto/landing-cost.dto';

@Injectable()
export class LandingCostService {
  calculate(dto: LandingCostRequestDto) {
    let itemsSubtotalCents = 0n;
    const lineItems = dto.items.map((item, index) => {
      const unitCents = parseDecimalToCentsBigInt(item.unitPrice, 2);
      const qty = item.quantity;
      const discountCents = parseDecimalToCentsBigInt(item.discount ?? '0', 2);
      const subtotalCents = mulCentsInt(unitCents, qty);
      const rawLineTotal = subCents(subtotalCents, discountCents);
      const lineTotalCents = rawLineTotal > 0n ? rawLineTotal : 0n;
      itemsSubtotalCents = addCents(itemsSubtotalCents, lineTotalCents);
      return {
        index,
        unitPrice: centsBigIntToString(unitCents, 2),
        quantity: qty,
        discount: centsBigIntToString(discountCents, 2),
        subtotal: centsBigIntToString(subtotalCents, 2),
        lineTotal: centsBigIntToString(lineTotalCents, 2),
      };
    });

    const shippingFeeCents = parseDecimalToCentsBigInt(dto.shippingFee ?? '0', 2);
    const vatAmountCents = parseDecimalToCentsBigInt(dto.vatAmount ?? '0', 2);
    const packagingFeeCents = parseDecimalToCentsBigInt(dto.packagingFee ?? '0', 2);
    const promoDiscountCents = parseDecimalToCentsBigInt(dto.promoDiscount ?? '0', 2);

    const grossCents = addCents(
      addCents(itemsSubtotalCents, shippingFeeCents),
      addCents(vatAmountCents, packagingFeeCents),
    );
    const rawFinalCents = subCents(grossCents, promoDiscountCents);
    const finalAmountCents = rawFinalCents > 0n ? rawFinalCents : 0n;

    return {
      message: 'Landing cost calculated successfully',
      data: {
        items: lineItems,
        breakdown: {
          itemsSubtotal: centsBigIntToString(itemsSubtotalCents, 2),
          shippingFee: centsBigIntToString(shippingFeeCents, 2),
          vatAmount: centsBigIntToString(vatAmountCents, 2),
          packagingFee: centsBigIntToString(packagingFeeCents, 2),
          promoDiscount: centsBigIntToString(promoDiscountCents, 2),
        },
        finalAmount: centsBigIntToString(finalAmountCents, 2),
      },
    };
  }
}
