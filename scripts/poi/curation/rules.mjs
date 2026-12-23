// POI-CURATION: turns data/poi/curation/rules.json into explore decisions (pure, no I/O).
// Names are judged with their accents; see accented() for why folding is not enough.
import { compileBusinessRules, decideBusiness } from './businesses.mjs';
import { accented, folded, phraseMatcher } from './text.mjs';

/** Place names that contain a destination word (hồ, đình, điện, phủ) without naming one. */
const LOCALITIES = /(?:thành phố|thanh pho|tp) (?:hồ chí minh|ho chi minh)|(?:hồ chí minh|ho chi minh) city|(?:mỹ|ba) đình|điện biên(?: phủ)?|phủ lý|tp hcm/gu;
const PHONE = /(?:^|\D)(?:\+?84|0)(?:[ .-]?\d){8,9}(?!\d)/;

/** `businesses` is needed only for rows with a `business_group`. */
export function compileRules(config, businesses = null) {
  const accentedOnly = new Set(config.accented_only.map(accented));
  /** A phrase also matches typed without accents, unless that spelling is another common word. */
  const matcher = (phrases, anchor) => phraseMatcher([...new Set(phrases.flatMap((phrase) => {
    const text = accented(phrase);
    return accentedOnly.has(text) ? [text] : [text, folded(phrase)];
  }))].sort((a, b) => b.length - a.length), { anchor });
  return {
    business: businesses && compileBusinessRules(businesses),
    contains: matcher(config.protect.contains, 'any'),
    starts: matcher(config.protect.starts, 'start'),
    rules: config.rules.map((rule) => ({
      ...rule,
      categories: rule.categories ? new Set(rule.categories) : null,
      except: rule.except ? matcher(rule.except, 'any') : null,
      match: rule.pattern === 'phone' ? null : matcher(rule.phrases, rule.anchor),
    })),
    subjectCategories: new Set(config.review_without_subject.categories),
    subjects: matcher(config.review_without_subject.subjects, 'any'),
    worshipCategories: new Set(config.worship_needs_evidence.categories),
    worshipNames: matcher(config.worship_needs_evidence.starts, 'start'),
    // Accents required: "Den Coffee" is not "Đền …".
    misfiledNames: phraseMatcher(config.worship_filed_elsewhere.starts.map(accented), { anchor: 'start' }),
    misfiledExcept: phraseMatcher(config.worship_filed_elsewhere.except.map(accented)),
  };
}

/** A pagoda, shrine or church the source filed as a restaurant, hotel, shop or service. */
export function isMisfiledWorship(name_vi, compiled) {
  const name = accented(name_vi);
  return compiled.misfiledNames.test(name) && !compiled.misfiledExcept.test(name);
}

const hasHero = (row) => (row.photos ?? []).some((photo) => photo.role === 'hero');
const hasIdentifier = (row) => Object.keys(row.links ?? {}).length > 0;

function firstRule(row, name, compiled, { headed, heritage, subject }) {
  for (const rule of compiled.rules) {
    if (rule.categories && !rule.categories.has(row.category)) continue;
    if (rule.except?.test(name)) continue;
    // "Chùa … Trung tâm …" is still a pagoda: weak words never outweigh a destination noun.
    if (rule.status === 'REVIEW' && (headed || heritage) && !rule.also_headed) continue;
    if (rule.unless_subject && subject) continue;
    const hit = rule.match ? rule.match.exec(name)?.[0].trim() : PHONE.exec(row.name_vi)?.[0].trim();
    if (hit) return { rule, hit };
  }
  return null;
}

/**
 * Automatic decision for one tourism record, or null to keep the default behaviour.
 * A record with destination evidence is never excluded by a rule: a conflicting name sends it to
 * REVIEW instead, where a hand decision can settle it.
 */
export function decide(row, compiled) {
  if (row.business_group) return decideBusiness(row, compiled.business);
  const name = accented(row.name_vi);
  const golden = row.tier <= 3;
  const evidence = [golden && 'golden', hasHero(row) && 'accepted_hero', hasIdentifier(row) && 'external_identifier']
    .filter(Boolean);
  if (golden) return decision('ELIGIBLE', 'DESTINATION', evidence, 'destination_evidence', { evidence });
  // Records of other groups are read only to take misfiled worship places out of those lists.
  if (row.misfiled_worship)
    return evidence.length ? null
      : decision('EXCLUDED', 'UNKNOWN', ['worship_filed_elsewhere'], 'worship_filed_elsewhere', { category: row.category });
  const headed = compiled.starts.test(name);
  const heritage = compiled.contains.test(name);
  const subject = headed || heritage || compiled.subjects.test(name.replace(LOCALITIES, '')) || !/\p{Script=Latin}/u.test(name);
  // Vietnam has a pagoda, communal house or parish in almost every village. One without a photo,
  // an identifier or a hand decision is not offered while exploring; it is still found by name.
  const worship = !evidence.length && (compiled.worshipCategories.has(row.category) || compiled.worshipNames.test(name))
    ? decision('EXCLUDED', 'UNKNOWN', ['worship_without_evidence'], 'worship_without_evidence', { category: row.category }) : null;
  const found = firstRule(row, name, compiled, { headed, heritage, subject });
  if (found) {
    const { rule, hit } = found;
    const weak = [
      ...evidence,
      heritage && 'heritage_name',
      rule.anchor !== 'start' && headed && 'destination_head_noun',
    ].filter(Boolean);
    const matched = { matched: hit, ...(weak.length ? { protected_by: weak } : {}) };
    if (rule.status === 'EXCLUDED' && !weak.length)
      return decision('EXCLUDED', rule.role, [rule.name], rule.name, matched);
    if (worship) return worship;
    return decision('REVIEW', rule.role, [rule.name, ...(weak.length ? ['conflicting_evidence'] : [])], rule.name, matched);
  }
  if (evidence.length)
    return row.coord_pileup
      ? decision('REVIEW', 'DESTINATION', ['coord_pileup', 'conflicting_evidence'], 'coord_pileup', { evidence })
      : decision('ELIGIBLE', 'DESTINATION', evidence, 'destination_evidence', { evidence });
  if (worship) return worship;
  if (compiled.subjectCategories.has(row.category) && !subject)
    return decision('REVIEW', 'UNKNOWN', ['no_destination_word'], 'no_destination_word', { category: row.category });
  return null;
}

function decision(explore_status, role, reasons, rule, evidence) {
  return { explore_status, role, reasons, method: 'rule', evidence, decided_by: `rule:${rule}` };
}
