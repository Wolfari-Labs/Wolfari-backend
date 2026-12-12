/** Typed source snapshot. Editorial prose remains prose until a separate policy interprets it. */
export type DresscodeV13Style = {
  id: string;
  name: string;
  kind: string;
  family: string;
  audience: string;
  display: string;
  eligible: string;
  priority: number;
  recognition: string;
  group_mix: string;
  lookA: string;
  lookB: string;
  context: string;
  warning: string;
  trend: string;
  trend_note: string;
  trend_url: string;
  photo_brief: string;
  image_candidate: string;
  image_source: string;
  image_status: string;
  origin: string;
  alias: string;
  photo_gate: string;
  tags: string;
};

export type DresscodeV13Category = {
  category: string;
  display: string;
  group: string;
  candidates: string[];
  condition: string;
  fallback: string;
};

export type DresscodeV13Destination = {
  id: string;
  place: string;
  category: string;
  style_candidates: string[];
  distinctive_ids: string[];
  condition: string;
  source: string;
  culture: string[];
  concept: string[];
  activity: string[];
};

export type DresscodeV13Pair = {
  scope: 'Category' | 'Điểm đến';
  scope_id: string;
  scope_name: string;
  style_id: string;
  order: number;
  kind: string;
  reason: string;
  trigger: string;
  restriction: string;
  source: string;
};

export type DresscodeV13DistinctiveSuggestion = {
  place: string;
  category: string;
  name: string;
  style_id: string;
  type: string;
  slot: string;
  trigger: string;
  group_tip: string;
  caution: string;
  image_status: string;
  source: string;
};

export type DresscodeV13Source = {
  id: string;
  title: string;
  date: string;
  kind: string;
  note: string;
  url_or_file: string;
};

export type DresscodeV13Dataset = {
  dataset: string;
  version: string;
  as_of: string;
  design_intent: string;
  styles: DresscodeV13Style[];
  category_candidates: DresscodeV13Category[];
  destination_candidates: DresscodeV13Destination[];
  destination_specific_suggestions: DresscodeV13DistinctiveSuggestion[];
  recommendation_pairs: DresscodeV13Pair[];
  rules: { key: string; rule: string; priority: string }[];
  scoring_weights: { name: string; weight: number; input: string }[];
  sources: DresscodeV13Source[];
  metadata: {
    source_file: string;
    image_rights_verified: boolean;
    live_trend_label_authorized: boolean;
    status: string;
    scoring_note: string;
    scoring_formula: string;
    previous_version: string;
  };
};
