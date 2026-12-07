export type SeriesScopeLevel = 'store' | 'tenant';

export interface SeriesDefinition {
  name: string;
  prefix?: string;
  include_year: boolean;
  pad_width: number;
  start: number;
  scope_level: SeriesScopeLevel;
}

export interface AllocateInput {
  series: string;
  document_type: string;
  document_id: string;
}

export interface AllocateResult {
  series: string;
  number: string;
  value: number;
  issued_at: string;
  created: boolean;
}

export interface VoidInput {
  series: string;
  document_type: string;
  document_id: string;
  number: string;
  reason?: string;
}

export interface VoidResult {
  voided: true;
  voided_at: string;
}

export interface IssuedNumber {
  series: string;
  number: string;
  value: number;
  document_type: string;
  document_id: string;
  issued_at: string;
  voided_at: string | null;
  void_reason: string | null;
}
