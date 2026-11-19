import { MailTemplateRenderer } from './mail-template.renderer';

describe('ORDER_STALE_BILL_REMINDER template (C1-7)', () => {
  const r = new MailTemplateRenderer();

  it('renders the order code and the link, nothing else of the order', () => {
    const html = r.render('ORDER_STALE_BILL_REMINDER', {
      orderCode: 'MQ-123',
      link: 'https://shop.example/seller/orders',
    });
    expect(html).toContain('MQ-123');
    expect(html).toContain('https://shop.example/seller/orders');
    expect(r.getSubject('ORDER_STALE_BILL_REMINDER')).toMatch(/payment proof/i);
  });

  it('escapes variables', () => {
    const html = r.render('ORDER_STALE_BILL_REMINDER', { orderCode: '<b>x</b>', link: '"><script>' });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>x</b>');
  });
});
