// POI-CURATION: name helpers shared by the queues, rules and entity builder (pure, no I/O).
import { foldText } from '../overture-taxonomy.mjs';

/**
 * Lower case with Vietnamese accents kept and punctuation as single spaces. Decisions use this
 * form because folding merges unrelated words: "chùa" (pagoda) and "chữa" (repair), "thác"
 * (waterfall) and "thạc" (master's degree).
 */
export function accented(value) {
  const text = String(value ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  // One spelling for both tone placements: "toà" → "tòa", "thuỷ" → "thủy".
  return text.replace(/(o[àáảãạèéẻẽẹ]|u[ỳýỷỹỵ])(?!\p{L})/gu, (pair) => {
    const [base, tone] = pair[1].normalize('NFD');
    return (pair[0] + tone).normalize('NFC') + base;
  });
}

/** Accent-free form used for search and candidate generation only. */
export const folded = foldText;

/** Whole-phrase matcher over space-separated text. */
export function phraseMatcher(phrases, { anchor = 'any' } = {}) {
  const body = phrases.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  if (!body) return /(?!)/u;
  return anchor === 'start' ? new RegExp(`^(?:${body})(?= |$)`, 'u')
    : anchor === 'end' ? new RegExp(`(?:^| )(?:${body})$`, 'u')
      : new RegExp(`(?:^| )(?:${body})(?= |$)`, 'u');
}

export function distanceMeters(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) *
      Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** poi_entities.search_text: every name folded, in first-seen order, joined by " | ". */
export function entitySearchText(names) {
  return [...new Set(names.map(foldText).filter(Boolean))].join(' | ');
}
