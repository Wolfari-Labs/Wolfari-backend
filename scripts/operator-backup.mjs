import { createInterface } from 'node:readline/promises';
import { activeReceipt } from './release-discovery.mjs';
import { idleWindow } from './release-ops.mjs';
import { requestBackup } from './release-admin.mjs';
import { ReleaseError, requireCheck as check } from './release-candidate.mjs';

async function ask(message) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await terminal.question(message);
  } finally {
    terminal.close();
  }
}

async function preflight(io) {
  await (io.idleWindow ?? idleWindow)();
  const active = activeReceipt(await io.readOps(['version', '--json']));
  const { status, stdout } = await io.readOps(['backup', 'status', '--json']);
  const report = JSON.parse(stdout);
  const [setup, local] = report.results ?? [];
  check(
    [0, 1].includes(status) &&
      report.ok === (status === 0) &&
      Array.isArray(report.results) &&
      report.results.length === 2 &&
      setup.check === 'backup-setup' &&
      setup.serviceReady === true &&
      ['OK', 'DISABLED'].includes(setup.code) &&
      setup.ok === (setup.code === 'OK') &&
      setup.timerEnabled === setup.ok &&
      local.check === 'backup-local' &&
      ['OK', 'MISSING', 'STALE'].includes(local.code) &&
      local.ok === (local.code === 'OK') &&
      report.ok === (setup.ok && local.ok) &&
      local.confirmedOffsite === false &&
      local.restoreVerified === false &&
      (local.code === 'MISSING'
        ? local.ageHours === undefined
        : Number.isSafeInteger(local.ageHours) &&
          local.ageHours >= 0 &&
          local.ageHours >= 36 === (local.code === 'STALE')),
    'Backup not ready. Check wolfari backup status, unit, recipient and previous attempts.',
  );
  return active.digest;
}

export async function createBackup(io) {
  check(io.interactive, 'Interactive terminal required. Backup not requested.');
  const digest = await preflight(io);
  io.log(
    'Cold backup stops application writers and storage. A failure may leave services down. Verify recovery key custody and the maintenance window.',
  );
  io.log('Active archive ' + digest);
  const now = io.now ?? Date.now,
    start = now();
  const confirmation = await (io.ask ?? ask)(
    'Type BACKUP ' + digest.slice(0, 12) + ' to request downtime: ',
  );
  check(
    confirmation === 'BACKUP ' + digest.slice(0, 12) && now() - start < 300000,
    'Canceled or expired. No backup requested.',
  );
  check(
    (await preflight(io)) === digest && now() - start < 300000,
    'Release changed or consent expired. No backup requested.',
  );
  const unknown =
    'Backup request unconfirmed. Inspect the systemd job and backup status before any retry.';
  try {
    const result = await (io.requestBackup ?? requestBackup)(digest);
    check(result.status === 0 && result.stdout === 'QUEUED', unknown);
  } catch {
    throw new ReleaseError(unknown);
  }
  io.log(
    'QUEUED only. Check wolfari backup status and health after completion. Verify SHA-256, offsite copy and isolated restore separately.',
  );
  return 0;
}
