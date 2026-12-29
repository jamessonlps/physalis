import { describe, expect, it } from 'vitest';
import { backupObjectsText, drillObjectsText, recoverObjectsLines } from './messages.ts';

describe('attachment sentences', () => {
  it('[ops:attachment-messages] backup-now says how many it copied and how many were already there, and only mentions the ones without an object if there are any', () => {
    expect(backupObjectsText({ objects_total: 12, objects_copied: 3, objects_reused: 9, objects_missing: 0 })).toBe('Attachments: 3 copies made, 9 were already in the destination.');
    expect(backupObjectsText({ objects_copied: 1, objects_reused: 1, objects_missing: 2 })).toBe('Attachments: 1 copy made, 1 was already in the destination. 2 without an object at the origin.');
    expect(backupObjectsText({ objects_copied: 0, objects_reused: 0 })).toBe('Attachments: 0 copies made, 0 were already in the destination.');
  });

  it('[ops:attachment-messages] without the attachment numbers in the details, backup-now says nothing about them', () => {
    expect(backupObjectsText({})).toBe('');
    expect(backupObjectsText({ tables: 24, objects_copied: 'text' })).toBe('');
  });

  it('[ops:attachment-messages] the tested restore says how many attachments it opened out of how many the backup brings, with Brazilian numbers', () => {
    expect(drillObjectsText(0, 0)).toBe('Attachments opened: 0 of 0.');
  });

  it('[ops:attachment-messages] the recovery says how many it restored and warns about the attachments of the database without a copy, in the singular and in the plural', () => {
    expect(recoverObjectsLines(4, 0)).toEqual(['Attachments restored: 4.']);
    expect(recoverObjectsLines(0, 1)).toEqual(['Attachments restored: 0.', 'Warning: 1 attachment in the database has no copy in this backup; downloading it will fail.']);
  });

  it('[ops:english-output] the numbers of the sentences: a comma in thousands, a dot in decimals, nothing localized', () => {
    expect(backupObjectsText({ objects_copied: 1200, objects_reused: 3400 })).toBe('Attachments: 1,200 copies made, 3,400 were already in the destination.');
    expect(drillObjectsText(10, 1500)).toBe('Attachments opened: 10 of 1,500.');
    expect(recoverObjectsLines(2000, 3)).toEqual(['Attachments restored: 2,000.', 'Warning: 3 attachments in the database have no copy in this backup; downloading them will fail.']);
  });
});
