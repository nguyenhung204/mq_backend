import { Injectable } from '@nestjs/common';
import { LandingCostRequestDto } from '../dto/landing-cost.dto';

@Injectable()
export class LandingCostService {
  calculate(dto: LandingCostRequestDto) {
    const lineItems = dto.items.map((item, index) => {
      const unit = Number(item.unitPrice);
      const qty = item.quantity;
      const discount = Number(item.discount ?? '0');
      const subtotal = unit * qty;
      const lineTotal = Math.max(0, subtotal - discount);
      return {
        index,
        unitPrice: unit.toFixed(2),
        quantity: qty,
        discount: discount.toFixed(2),
        subtotal: subtotal.toFixed(2),
        lineTotal: lineTotal.toFixed(2),
      };
    });

    const itemsSubtotal = lineItems.reduce(
      (sum, l) => sum + Number(l.lineTotal),
      0,
    );
    const shippingFee = Number(dto.shippingFee ?? '0');
    const vatAmount = Number(dto.vatAmount ?? '0');
    const packagingFee = Number(dto.packagingFee ?? '0');
    const promoDiscount = Number(dto.promoDiscount ?? '0');

    const finalAmount = Math.max(
      0,
      itemsSubtotal + shippingFee + vatAmount + packagingFee - promoDiscount,
    );

    return {
      message: 'Landing cost calculated successfully',
      data: {
        items: lineItems,
        breakdown: {
          itemsSubtotal: itemsSubtotal.toFixed(2),
          shippingFee: shippingFee.toFixed(2),
          vatAmount: vatAmount.toFixed(2),
          packagingFee: packagingFee.toFixed(2),
          promoDiscount: promoDiscount.toFixed(2),
        },
        finalAmount: finalAmount.toFixed(2),
      },
    };
  }
}
