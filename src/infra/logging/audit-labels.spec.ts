import {
  describeAuditAction,
  describeAuditOutcome,
} from './audit-labels';

describe('audit labels', () => {
  it('returns clear English copy for known actions', () => {
    expect(describeAuditAction('admin.shop.approve')).toEqual({
      title: 'Shop approved',
      summary: 'Admin approved a shop and granted Seller role',
      category: 'Shops',
    });
    expect(describeAuditOutcome('success')).toBe('Succeeded');
    expect(describeAuditOutcome('denied')).toBe('Denied');
  });

  it('falls back for unknown actions', () => {
    const copy = describeAuditAction('custom.thing_done');
    expect(copy.title).toContain('Custom');
    expect(copy.category).toBe('Other');
  });
});
