export type SoftLabel = 'idea' | 'reference' | 'task' | 'event' | 'mixed' | 'unknown';
export type AiProvider = 'local' | 'deepseek' | 'opencode-go';
export type DecisionType = 'ambiguous_time' | 'unclear_intent' | 'conflict' | 'duplicate';
export type CardState = 'generating' | 'failed' | 'needs_decision' | 'organized' | 'trashed';

export interface DecisionOption {
  label: string;
  value: string;
}

export interface AiTask {
  text: string;
  due_text: string | null;
  due_date: string | null;
  due_at: string | null;
  evidence: string;
  confidence: number;
}

export interface AiEvent {
  title: string;
  start_text: string | null;
  start_at: string | null;
  end_text: string | null;
  end_at: string | null;
  all_day: boolean;
  location: string | null;
  participants: string[];
  evidence: string;
  confidence: number;
}

export interface AiDecision {
  type: DecisionType;
  question: string;
  reason: string;
  options: DecisionOption[];
}

/** The validated v0.1 metadata payload produced from one original text. */
export interface OrganizePayload {
  schema_version: '0.1';
  title: string;
  summary: string;
  soft_label: SoftLabel;
  tags: string[];
  key_points: string[];
  tasks: AiTask[];
  events: AiEvent[];
  decision: AiDecision | null;
}

export type MetadataField = 'title' | 'summary' | 'tags' | 'key_points';

export interface TaskRecord {
  id: string;
  cardId: string;
  originRevisionId: string | null;
  text: string;
  dueText: string | null;
  dueDate: string | null;
  dueAt: string | null;
  evidence: string | null;
  confidence: number | null;
  doneAt: string | null;
  removedAt: string | null;
  userLocked: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EventRecord {
  id: string;
  cardId: string;
  originRevisionId: string | null;
  title: string;
  startText: string | null;
  startAt: string | null;
  endText: string | null;
  endAt: string | null;
  allDay: boolean;
  location: string | null;
  participants: string[];
  evidence: string | null;
  confidence: number | null;
  removedAt: string | null;
  userLocked: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DecisionRecord {
  id: string;
  cardId: string;
  revisionId: string | null;
  type: DecisionType;
  question: string;
  reason: string;
  options: DecisionOption[];
  status: 'pending' | 'resolved' | 'dismissed';
  resolvedOption: { index: number; label: string; value: string } | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface RawItem {
  id: string;
  text: string;
  contentType: 'text' | 'url';
  sourceUrl: string | null;
  sourceChannel: string;
  capturedAt: string;
  createdAt: string;
}

export interface RevisionInfo {
  id: string;
  revisionNo: number;
  provider: string;
  promptVersion: string;
  schemaVersion: string;
  appliedAt: string | null;
  createdAt: string;
  active: boolean;
}

export interface FeedTask {
  id: string;
  text: string;
  done: boolean;
  dueAt: string | null;
  dueDate: string | null;
  dueText: string | null;
}

export interface FeedEvent {
  id: string;
  title: string;
  startAt: string | null;
  endAt: string | null;
  allDay: boolean;
  location: string | null;
}

export interface FeedCard {
  id: string;
  rawId: string;
  state: CardState;
  title: string;
  summary: string;
  softLabel: SoftLabel;
  tags: string[];
  keyPoints: string[];
  lockedFields: MetadataField[];
  tasks: FeedTask[];
  events: FeedEvent[];
  decision: DecisionRecord | null;
  rawText: string;
  rawPreview: string;
  sourceUrl: string | null;
  sourceChannel: string;
  capturedAt: string;
  updatedAt: string;
  version: number;
  provider: string | null;
  errorMessage: string | null;
}

export interface CardDetail extends FeedCard {
  raw: RawItem;
  base: {
    title: string;
    summary: string;
    soft_label: SoftLabel;
    tags: string[];
    key_points: string[];
  } | null;
  revision: RevisionInfo | null;
  revisions: RevisionInfo[];
  evidenceByTask: Record<string, { evidence: string | null; confidence: number | null }>;
  evidenceByEvent: Record<string, { evidence: string | null; confidence: number | null }>;
  trashedAt: string | null;
}

export type EditableTaskInput = {
  id?: string;
  text: string;
  dueText?: string | null;
  dueDate?: string | null;
  dueAt?: string | null;
};

export type EditableEventInput = {
  id?: string;
  title: string;
  startAt?: string | null;
  endAt?: string | null;
  allDay?: boolean;
  location?: string | null;
};

export interface CardEditInput {
  baseVersion?: number;
  title: string;
  summary: string;
  tags: string[];
  keyPoints: string[];
  tasks: EditableTaskInput[];
  events: EditableEventInput[];
}

export interface AgendaItem {
  key: string;
  kind: 'event' | 'task';
  id: string;
  cardId: string;
  cardTitle: string;
  title: string;
  location: string | null;
  allDay: boolean;
  dateKey: string;
  timeLabel: string;
  sortKey: string;
  bucket: 'overdue' | 'today' | 'upcoming';
  dueText: string | null;
}

export interface AgendaData {
  today: { key: string; label: string };
  timezone: string;
  overdue: AgendaItem[];
  todayItems: AgendaItem[];
  upcoming: AgendaItem[];
}

export interface OverviewStrip {
  agenda: { kind: 'overdue' | 'today' | 'upcoming'; label: string; detail: string } | null;
  pending: { count: number; title: string } | null;
}

export interface SearchMatch {
  field: string;
  fieldLabel: string;
  snippet: string;
  matchStart: number;
  matchLength: number;
}

export interface SearchResult {
  card: FeedCard;
  matches: SearchMatch[];
}
