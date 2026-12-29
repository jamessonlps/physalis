import type { UndoMoveKind } from '@physalis/contracts';
import type { NamedPlace } from '../../hierarchy/domain/list-path.ts';

export interface MoveBackRequest {
  readonly place: (NamedPlace & { readonly spaceId: string }) | null;
  readonly position: string;
}

export interface MoveBackTarget {
  readonly kind: UndoMoveKind;
  readonly id: string;
  readonly request: MoveBackRequest;
}
