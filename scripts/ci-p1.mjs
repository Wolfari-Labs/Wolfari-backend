// This small helper is local to each repo. A PR may select public data from its
// fixed peer, but never a repository name, executable or shell expression.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

export function peerRef(body, peer) {
  const label = 'Wolfari-' + peer + '-SHA';
  const lines = (body ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trimStart().toLowerCase().startsWith(label.toLowerCase()));
  if (!lines.length) return 'main';
  const match = lines[0].trim().match(new RegExp('^' + label + ':[ \\t]*([0-9a-f]{40})$', 'i'));
  if (lines.length !== 1 || !match || /^0+$/.test(match[1]))
    throw new Error('Specify exactly one ' + label + ': <full commit SHA> line in the PR body.');
  return match[1].toLowerCase();
}

// Never skip CI, packaging or approval based on a path heuristic. A push may
// follow an unreleased code change or overlap a push to the other repository.
export function docsOnly(files) {
  return (
    files.length > 0 &&
    files.every((path) =>
      /^(?:README\.md|WOLFARI_[A-Z_]+\.md|docs\/readme\/.+|docs\/(?:releases|architecture)\/[^/]+\.md)$/.test(
        path,
      ),
    )
  );
}

if (import.meta.main) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
    const peer = process.argv[2];
    if (!['Web', 'Backend'].includes(peer)) throw new Error('Unknown partner');
    const ref = peerRef(event.pull_request.body, peer);
    appendFileSync(process.env.GITHUB_OUTPUT, 'ref=' + ref + '\n');
  } else if (
    process.env.GITHUB_EVENT_NAME === 'push' &&
    process.env.GITHUB_REF === 'refs/heads/main'
  ) {
    const { before, after } = event;
    if (/^[0-9a-f]{40}$/.test(before) && !/^0+$/.test(before) && after === process.env.GITHUB_SHA) {
      try {
        const files = execFileSync('git', [
          'diff',
          '--no-renames',
          '--name-only',
          '-z',
          before,
          after,
          '--',
        ])
          .toString()
          .split('\0')
          .filter(Boolean);
        if (docsOnly(files))
          appendFileSync(
            process.env.GITHUB_STEP_SUMMARY,
            'Only documentation changed in this push. Packaging remains enabled for both main heads. Run `wolfari diff` against production before deciding to skip publication.\n',
          );
      } catch {
        console.log('Documentation-only classification unavailable. Continue all checks.');
      }
    }
  }
}
