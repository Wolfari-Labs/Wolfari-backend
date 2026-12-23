// Run on the server with the Identity environment loaded:
//   node dist/admin-cli.js grant|revoke --email <address> --reason "<10-500 characters>"
import 'reflect-metadata';
import { openDatabase } from '@wolfari/database';
import { AdminRoleError, setAdminRole } from './admin-role';

async function main() {
  const [command, emailFlag, email, reasonFlag, reason, ...rest] = process.argv.slice(2);
  if (
    !['grant', 'revoke'].includes(command ?? '') ||
    emailFlag !== '--email' ||
    !email ||
    reasonFlag !== '--reason' ||
    !reason ||
    rest.length
  )
    throw new AdminRoleError(
      'Usage: admin-cli.js grant|revoke --email <address> --reason "<text>"',
    );
  const db = openDatabase(process.env, 'identity');
  try {
    const id = await setAdminRole(db, { email, grant: command === 'grant', reason });
    // The email stays out of the output: server logs may capture it.
    console.log(`PASS ${command} ADMIN for account ${id}`);
  } finally {
    await db.onApplicationShutdown();
  }
}

main().catch((error: unknown) => {
  // Driver errors can carry the connection string or row values.
  console.error(error instanceof AdminRoleError ? error.message : 'ADMIN_ROLE_CHANGE_FAILED');
  process.exitCode = 1;
});
