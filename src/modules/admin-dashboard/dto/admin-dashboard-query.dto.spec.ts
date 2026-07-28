import { parseDashboardSections } from './admin-dashboard-query.dto';

describe('parseDashboardSections', () => {
  it('defaults to queues and snapshot when omitted', () => {
    expect(parseDashboardSections()).toEqual(new Set(['queues', 'snapshot']));
    expect(parseDashboardSections('')).toEqual(
      new Set(['queues', 'snapshot']),
    );
  });

  it('parses comma-separated sections', () => {
    expect(parseDashboardSections('queues')).toEqual(new Set(['queues']));
    expect(parseDashboardSections('snapshot')).toEqual(new Set(['snapshot']));
    expect(parseDashboardSections('queues,snapshot')).toEqual(
      new Set(['queues', 'snapshot']),
    );
  });

  it('ignores unknown sections and falls back to default if empty', () => {
    expect(parseDashboardSections('foo,bar')).toEqual(
      new Set(['queues', 'snapshot']),
    );
  });
});
