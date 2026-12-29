export type ExtractionOutcome = 'text' | 'empty' | 'unsupported' | 'too_large' | 'failed';

export interface ExtractedSection {
  readonly headings: readonly string[];
  readonly body: string;
  readonly page: number | null;
}

export interface ExtractionResult {
  readonly outcome: ExtractionOutcome;
  readonly sections: readonly ExtractedSection[];
  readonly truncated: boolean;
  readonly pageCount: number | null;
}
