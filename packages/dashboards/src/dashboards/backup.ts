import { histogram, metric } from '../names.ts';
import { ANY_IS_BAD, bigNumber, delta, limits, nullAs, sel, series } from '../kit.ts';
import type { DashboardSpec } from '../kit.ts';
import { BACKUP_LATE, L, UIDS, backupAge, link, spanCount, spans } from '../shared.ts';

const RUNS = metric('physalis.backup.runs');
const DURATION = histogram('physalis.backup.duration');
const SIZE = metric('physalis.backup.size');

export const backup: DashboardSpec = {
  uid: UIDS.backup,
  title: 'Backup and operations',
  description: 'The last successful backup, the duration and the size over time, the failures by trigger, the tested restore and the migrations. The last success only exists in the scheduler process, after the first backup.',
  rows: [
    {
      title: 'Now',
      cells: [
        bigNumber({
          title: 'Last backup',
          description: 'How long ago the last successful backup finished. Yellow above 24 h; red above 26 h (the alert threshold).',
          unit: 'dtdurations',
          queries: [{ expr: backupAge, legend: 'last backup', instant: true }],
          steps: limits(24 * 3600, BACKUP_LATE),
          mappings: [nullAs('No backup yet', 'text')],
          noValue: 'No backup yet',
          w: 6,
          h: 5,
        }),
        bigNumber({
          title: 'Size of the last backup',
          description: 'The size of the last completed backup (the largest across triggers).',
          unit: 'bytes',
          queries: [{ expr: `max(${SIZE}${sel()})`, legend: 'size', instant: true }],
          noValue: 'No backup yet',
          w: 6,
          h: 5,
        }),
        bigNumber({
          title: 'Failures in 24 h',
          description: 'Backups that failed in the last 24 hours (any trigger). Above zero fires the "Backup failed" alert: see the ops logs.',
          unit: 'none',
          queries: [{ expr: `sum(${delta(RUNS, '', '24h', `${L.outcome}="failed"`)}) or vector(0)`, legend: 'failures', instant: true }],
          steps: ANY_IS_BAD,
          links: [link.logs],
          w: 6,
          h: 5,
        }),
        bigNumber({
          title: 'Tested restores',
          description: 'Tested restores (the scheduler does one per month; prod:restore-drill does one on demand) in the chosen interval, from the trace metrics.',
          unit: 'none',
          queries: [{ expr: `sum(${spanCount('span_name', '$__range', spans(['backup.restore_drill']))}) or vector(0)`, legend: 'restores', instant: true }],
          w: 6,
          h: 5,
        }),
      ],
    },
    {
      title: 'History',
      cells: [
        series({
          title: 'Runs by trigger and outcome',
          description: 'Backups in each interval, by trigger (scheduled, before migration, manual) and outcome (ok, failed).',
          unit: 'none',
          queries: [{ expr: delta(RUNS, `${L.trigger}, ${L.outcome}`, '$__interval'), legend: '{{physalis_trigger}} · {{physalis_outcome}}' }],
          bars: true,
          interval: '1m',
          noValue: 'No backup in the interval',
          w: 12,
          h: 8,
        }),
        series({
          title: 'Average duration by trigger',
          description: 'How long each backup took, on average, by trigger.',
          unit: 's',
          queries: [{ expr: `${delta(DURATION.sum, L.trigger, '$__interval')} / ${delta(DURATION.count, L.trigger, '$__interval')} > 0`, legend: '{{physalis_trigger}}' }],
          interval: '1m',
          noValue: 'No backup in the interval',
          w: 12,
          h: 8,
        }),
        series({
          title: 'Size over time',
          description: 'The size of the last completed backup of each trigger. A big jump is worth a look at what went into the database or the attachments.',
          unit: 'bytes',
          queries: [{ expr: `max by (${L.trigger}) (${SIZE}${sel()})`, legend: '{{physalis_trigger}}' }],
          min: 0,
          noValue: 'No backup yet',
          w: 12,
          h: 8,
        }),
        series({
          title: 'Restores, migrations and key rotation',
          description: 'The tested restore, the migrations (with the backup before each one), the recovery and the master key rotation, by outcome, from the trace metrics.',
          unit: 'none',
          queries: [
            {
              expr: spanCount('span_name, status_code', '$__interval', spans(['backup.restore_drill', 'backup.migrate', 'backup.restore', 'backup.rotate_key'])),
              legend: '{{span_name}} · {{status_code}}',
            },
          ],
          bars: true,
          interval: '1m',
          noValue: 'Nothing in the interval',
          w: 12,
          h: 8,
        }),
      ],
    },
  ],
};
