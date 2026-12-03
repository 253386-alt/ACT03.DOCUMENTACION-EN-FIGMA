import type {
  BlockType,
  ContentType,
  DocumentStatus,
  ExpectedType,
  FindingSeverity,
  TargetType,
} from './enums.ts';

export interface MetadataRule {
  field_key: string;
  expected_type: ExpectedType;
  is_required: boolean;
}

export interface Template {
  template_id: string;
  name: string;
  target_type: TargetType;
  is_default: boolean;
  allow_published_edit: boolean;
  metadata_contract: MetadataRule[];
  layout_structure: Record<string, unknown>;
  created_at: string;
}

export interface CanvasBlock {
  block_id: string;
  block_type: BlockType;
  order_index: number;
  content_payload: Record<string, unknown>;
  style_config?: Record<string, unknown>;
}

export interface Finding {
  line?: number;
  issue: string;
  severity?: FindingSeverity;
  block_id?: string;
}

export interface ReviewReport {
  report_id: string;
  findings: Finding[];
  audited_at: string;
}

export interface FrozenTemplate {
  layout_structure: Record<string, unknown>;
  metadata_contract: MetadataRule[];
  allow_published_edit: boolean;
}

export interface Document {
  document_id: string;
  site_id: string;
  slug: string;
  title: string;
  content_type: ContentType;
  status: DocumentStatus;
  template_id: string;
  frozen_template?: FrozenTemplate;
  metadata_values?: Record<string, unknown>;
  canvas_blocks: CanvasBlock[];
  latest_review?: ReviewReport;
  created_at: string;
  updated_at: string;
  published_at?: string;
}

export interface Page<T> {
  items: T[];
  next_cursor?: string;
}
