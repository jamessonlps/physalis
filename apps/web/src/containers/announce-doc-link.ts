import { toast } from '@physalis/ui';

import {
  DOC_LINK_FAILED_TITLE,
  DOC_UNLINK_FAILED_TITLE,
  docLinkedToast,
  docLinkRefusalText,
  docUnlinkedToast,
  type DocLinkResult,
  type DocLinkSide,
} from '../api/presenters/item-references';
import { failureDescription } from './use-task-actions';

export function announceDocLink(side: DocLinkSide, action: 'link' | 'unlink', outcome: DocLinkResult, ref: string): void {
  if (outcome === 'ok') {
    const { title, description } = action === 'link' ? docLinkedToast(side, ref) : docUnlinkedToast(side, ref);
    toast(title, { description });
    return;
  }
  const title = action === 'link' ? DOC_LINK_FAILED_TITLE : DOC_UNLINK_FAILED_TITLE;
  toast.error(title, { description: outcome === 'failed' ? failureDescription(null) : docLinkRefusalText(outcome, side) });
}
