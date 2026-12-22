// Compare immutable Git objects only, never runtime values or a PR checkout.
import { activeReceipt } from './release-discovery.mjs';
import { github, backendRepo, webRepo, requireCheck as check } from './release-candidate.mjs';
import { tree, text } from './release-config.mjs';
import { schemaPaths, diffSchema } from './env-audit.mjs';
import { parseAssignments } from './env-host.mjs';

const docs =
  /^(?:README\.md|WOLFARI_[A-Z_]+\.md|docs\/(?:readme\/.+|(?:architecture|releases)\/[^/]+\.md))$/;
const migration = /^apps\/[^/]+\/migrations\/[^/]+\.sql$/;
const tools =
  /^(?:deployment\/|deploy\/|scripts\/(?:release-|wolfari-|operator-|install-wolfari|ops-|env-|config\.|trial\.))/;
const regular = /^100(?:644|755):[0-9a-f]{40}$/;

export function compareSettings(side, before, after, read) {
  const output = [];
  for (const path of schemaPaths[side]) {
    const a = before.get(path),
      b = after.get(path);
    check(regular.test(a) && regular.test(b), 'Missing or unsafe configuration source: ' + path);
    if (a === b) continue;
    const left = read(a.slice(7)),
      right = read(b.slice(7));
    const delta = diffSchema({ [path]: left }, { [path]: right });
    check(delta.status === 'OK', 'Configuration comparison inconclusive: ' + path);
    if (!delta.changed.length) continue;
    const app = /^apps\/([a-z-]+)\/\.env\.example$/.exec(path);
    const target =
      side === 'web'
        ? 'Web build'
        : app
          ? 'runtime ' + app[1]
          : 'runtime shared, review affected services';
    const label = target + ' / ' + path;
    if (!path.endsWith('.env.example')) {
      output.push(label + ' / validator changed, review required');
      continue;
    }
    const x = parseAssignments(left).values,
      y = parseAssignments(right).values;
    for (const k of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()) {
      if (x[k] === y[k] && Object.hasOwn(x, k) === Object.hasOwn(y, k)) continue;
      check(/^[A-Za-z_]\w{0,127}$/.test(k), 'Unexpected template key.');
      const type = !Object.hasOwn(x, k)
        ? 'added'
        : !Object.hasOwn(y, k)
          ? 'removed'
          : 'default changed';
      output.push(label + ' / ' + type + ' ' + k);
    }
  }
  return output;
}

export async function operatorDiff(configOnly, io) {
  const api = io.api ?? github,
    active = activeReceipt(await io.readOps(['version', '--json']));
  const pending = [],
    heads = new Map();
  let total = 0,
    onlyDocs = true;
  for (const [side, repo] of [
    ['backend', backendRepo],
    ['web', webRepo],
  ]) {
    const from = active[side],
      to = await io.mainSha(repo, api);
    check(/^[a-f0-9]{40}$/.test(to), 'Invalid main SHA');
    heads.set(repo, to);
    pending.push(side + ' ' + from + ' -> ' + to);
    if (from === to) continue;
    const compare = await api('repos/' + repo + '/compare/' + from + '...' + to + '?per_page=1');
    check(
      compare.status === 'ahead' &&
        compare.base_commit?.sha === from &&
        compare.merge_base_commit?.sha === from,
      'Main is not a verified descendant of the running release. Review history.',
    );
    // The compare API lists a limited number of changed paths. Inspect complete trees.
    const a = tree(api, repo, from, true),
      b = tree(api, repo, to, true);
    const paths = [...new Set([...a.keys(), ...b.keys()])]
      .filter((p) => a.get(p) !== b.get(p))
      .sort();
    total += paths.length;
    onlyDocs &&= paths.every(
      (p) => docs.test(p) && [a.get(p), b.get(p)].every((v) => v === undefined || regular.test(v)),
    );
    if (configOnly) {
      pending.push(...compareSettings(side, a, b, (id) => text(api, repo, id)));
    } else {
      pending.push(
        'Files changed=' +
          paths.length +
          ' migrations=' +
          paths.filter((p) => migration.test(p)).length +
          ' operations=' +
          paths.filter((p) => tools.test(p)).length,
      );
      for (const p of paths.slice(0, 40))
        pending.push(
          (a.has(p) ? (b.has(p) ? 'M ' : 'D ') : 'A ') +
            (/^[\w./@+ -]{1,190}$/.test(p) ? p : '[unusual path, review on GitHub]'),
        );
      if (paths.length > 40) pending.push('Showing first 40 files. Review the full comparison.');
      pending.push('https://github.com/' + repo + '/compare/' + from + '...' + to);
    }
  }
  const latest = activeReceipt(await io.readOps(['version', '--json']));
  check(
    latest.digest === active.digest &&
      latest.backend === active.backend &&
      latest.web === active.web,
    'Active release changed while comparing. Start again.',
  );
  for (const [repo, head] of heads)
    check((await io.mainSha(repo, api)) === head, 'Main changed while comparing. Start again.');
  for (const line of pending) io.log(line);
  if (configOnly)
    io.log(
      (pending.length === 2 ? 'No template or validator change. ' : '') +
        'Source contracts only. Use wolfari plan for host validation. No settings were applied.',
    );
  else
    io.log(
      !total
        ? 'No file changes.'
        : onlyDocs
          ? 'DOCS_ONLY: no application promotion needed.'
          : 'Review both repositories before promotion.',
    );
  return 0;
}
