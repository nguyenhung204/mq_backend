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

describe('SUB_ACCOUNT_CLAIM template (C4)', () => {
  const r = new MailTemplateRenderer();

  it('names the owner, carries the code and tells the holder how to accept or refuse', () => {
    const html = r.render('SUB_ACCOUNT_CLAIM', { ownerName: 'Ann Owner', code: '123456', ttlMinutes: '10' });
    expect(html).toContain('Ann Owner');
    expect(html).toContain('123456');
    expect(html).toMatch(/Forgot password/);
    expect(html).toMatch(/Decline account/);
    expect(r.getSubject('SUB_ACCOUNT_CLAIM')).toMatch(/confirm/i);
  });

  it('escapes the owner name (it is user text)', () => {
    const html = r.render('SUB_ACCOUNT_CLAIM', { ownerName: '<script>alert(1)</script>', code: '1', ttlMinutes: '1' });
    expect(html).not.toContain('<script>');
  });
});
