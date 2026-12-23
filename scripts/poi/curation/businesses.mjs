// POI-CURATION: decisions for the restaurant, cafe and accommodation groups (pure, no I/O).
// These lists hold hundreds of thousands of records that nobody can read one by one, so a record is
// left out only when its name states another trade, an address, a long-term rental or an advert, when
// a copy stands beside it, or when the source itself doubts that it exists.
import { accented, distanceMeters, folded, phraseMatcher } from './text.mjs';

/** Nine to eleven digits however they are grouped ("0964 610 489", "0.965.732.754"). */
const PHONE = /(?<!\d)(?:\+?84|0)(?:[ .-]?\d){8,9}(?!\d)/;

export function compileBusinessRules(config) {
  const words = (name, anchor) => phraseMatcher(config[name].map(accented).sort((a, b) => b.length - a.length), { anchor });
  return {
    ...config, fitsName: words('fits'), otherStart: words('other_starts', 'start'), otherWord: words('other_words'),
    localityStart: words('locality_starts', 'start'), rental: words('rentals'), shortStay: words('short_stay'), advert: words('ads'),
  };
}

const phoneIn = (name) => PHONE.exec(name)?.[0].replace(/\D/g, '').replace(/^84/, '0');

/** Sets `advert_phone` where one phone number is written in many names ("Bánh kem Bát Xát 0965…"). */
export function markAdverts(rows, repeats) {
  const byPhone = Map.groupBy(rows.filter((row) => phoneIn(row.name_vi)), (row) => phoneIn(row.name_vi));
  for (const group of byPhone.values()) if (group.length >= repeats) for (const row of group) row.advert_phone = true;
  return rows;
}

/** Sets `copy_of` on records with the same name and group next to a more trusted one. */
export function markCopies(rows, meters) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.business_group}|${folded(row.name_vi)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const trust = (row) => (row.evidence ? 2 : 0) + (row.confidence ?? 0);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => trust(b) - trust(a) || (a.key < b.key ? -1 : 1));
    const kept = [];
    for (const row of group) {
      const near = kept.find((other) => distanceMeters(row, other) <= meters);
      if (near) row.copy_of = near.key;
      else kept.push(row);
    }
  }
  return rows;
}

/** Decision for one record, or null to keep it in its list. */
export function decideBusiness(row, rules) {
  if (row.evidence || row.tier <= 3) return null;
  // NFKC reads decorative letters ("𝐂𝐨𝐟𝐟𝐞𝐞") as plain ones.
  const name = accented(row.name_vi.normalize('NFKC'));
  const out = (reason, evidence = {}) => ({
    explore_status: 'EXCLUDED', role: 'UNKNOWN', reasons: [reason], method: 'rule', evidence, decided_by: `rule:${reason}`,
  });
  const hit = (matcher) => matcher.exec(name)?.[0].trim();
  const plain = folded(name);
  const fits = rules.fitsName.test(name) || rules.fits_inside.some((word) => plain.includes(word));
  if (row.advert_phone || (!fits && PHONE.test(row.name_vi))) return out('business_advert', { matched: 'phone' });
  if (rules.advert.test(name)) return out('business_advert', { matched: hit(rules.advert) });
  if (row.business_group === 'accommodation' && rules.rental.test(name) && !rules.shortStay.test(name))
    return out('long_term_rental', { matched: hit(rules.rental) });
  if (rules.otherStart.test(name)) return out('other_trade', { matched: hit(rules.otherStart) });
  if (!fits && rules.otherWord.test(name)) return out('other_trade', { matched: hit(rules.otherWord) });
  if (!fits && rules.localityStart.test(name)) return out('address_not_business', { matched: hit(rules.localityStart) });
  if (row.copy_of) return out('duplicate_record', { copy_of: row.copy_of });
  const floor = fits ? rules.min_confidence : rules.min_confidence_without_fit;
  if (row.confidence !== null && row.confidence < floor)
    return out(fits ? 'weak_confidence' : 'weak_confidence_unclear_name', { confidence: row.confidence });
  return null;
}
