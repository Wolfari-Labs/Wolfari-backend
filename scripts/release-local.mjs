// Keep private control state and temporary archives outside source and key storage.
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { requireCheck as check } from './release-candidate.mjs';

const reason = 'Unsafe local release path. Use a private local directory without links.';
export function checkLocal(path, file = false, mayCreate = false) {
  check(
    isAbsolute(path) &&
      resolve(path) === path &&
      !/(?:^|[\\/])wolfari-deploy(?:[\\/]|$)/i.test(path),
    reason,
  );
  const windows = process.platform === 'win32';
  if (windows) {
    check(/^[a-z]:\\/i.test(path) && !/[~:"*?<>\r\n]|[. ](?:\\|$)/.test(path.slice(2)), reason);
    // Query the drive without opening any mapped target. Reparse points (including
    // cloud placeholders) are refused component by component before touching children.
    execFileSync(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        String.raw`
        $ErrorActionPreference='Stop'
        $p=$env:WOLFARI_LOCAL_PATH
        $d=$p.Substring(0,2)
        if ([IO.DriveInfo]::new($d).DriveType -ne 'Fixed') { exit 1 }
        $mapped=& 'C:\Windows\System32\subst.exe'
        if ($LASTEXITCODE -ne 0 -or ($mapped | Where-Object { $_.StartsWith($d,[StringComparison]::OrdinalIgnoreCase) })) { exit 1 }
        $part=$d
        foreach ($name in $p.Substring(3).Split('\')){
          $part=$part+'\'+$name
          try { $attr=[IO.File]::GetAttributes($part) }
          catch [IO.FileNotFoundException] { exit 0 }
          catch [IO.DirectoryNotFoundException] { exit 0 }
          if (($attr -band 0x441400) -ne 0) { exit 1 }
        }
      `,
      ],
      {
        env: { PATHEXT: '.EXE', SystemRoot: 'C:\\Windows', WOLFARI_LOCAL_PATH: path },
        cwd: 'C:\\Windows',
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10000,
      },
    );
  } else check(!/^\/mnt\//i.test(path), reason);
  const root = parse(path).root;
  let part = root;
  for (const name of path.slice(root.length).split(windows ? '\\' : '/')) {
    part = join(part, name);
    const info = lstatSync(part, { throwIfNoEntry: false });
    if (!info && mayCreate) return;
    check(
      info &&
        !info.isSymbolicLink() &&
        (part === path && file ? info.isFile() && info.nlink === 1 : info.isDirectory()),
      reason,
    );
  }
  const canonical = realpathSync.native(path);
  check(windows ? canonical.toLowerCase() === path.toLowerCase() : canonical === path, reason);
}

export async function withPackageDirectory(callback) {
  // Windows often supplies an 8.3 TEMP alias. Use a separate canonical
  // per-user directory chosen by the installer, or the long LocalAppData path.
  const parent =
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? join(
          process.env.LOCALAPPDATA,
          tmpdir() === join(process.env.LOCALAPPDATA, 'Wolfari', 'tmp') ? 'Wolfari/tmp' : 'Temp',
        )
      : tmpdir();
  checkLocal(parent);
  const path = await mkdtemp(join(parent, 'wolfari-plan-'));
  checkLocal(path);
  const identity = lstatSync(path);
  try {
    return await callback(path);
  } finally {
    checkLocal(path);
    const current = lstatSync(path);
    check(
      current.dev === identity.dev && current.ino === identity.ino && dirname(path) === parent,
      reason,
    );
    const files = await readdir(path);
    check(
      files.every((f) => ['candidate.zip', 'release.tar.gz'].includes(f)),
      reason,
    );
    for (const name of files) {
      const file = join(path, name);
      checkLocal(file, true);
      await unlink(file);
    }
    await rmdir(path);
  }
}
