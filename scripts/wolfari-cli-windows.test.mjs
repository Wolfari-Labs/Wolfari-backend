import { checkLocal } from './release-local.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

test(
  'Windows PowerShell 5.1: per-session install, update, fresh shells, hostile cwd, uninstall',
  { skip: process.platform !== 'win32', timeout: 120000 },
  (t) => {
    checkLocal(tmpdir());
    const root = mkdtempSync(join(tmpdir(), 'wf-cli-'));
    t.after(() => {
      assert.equal(dirname(root), tmpdir());
      checkLocal(root);
      rmSync(root, { force: true, recursive: true });
    });
    const checkout = join(root, 'reviewed clone');
    const scripts = join(checkout, 'scripts');
    const tools = join(root, 'tools');
    const foreign = join(root, 'Thư mục riêng');
    const other = join(root, 'unrelated');
    const protectedCwd = join(root, 'Wolfari-Deploy');
    for (const path of [
      tools,
      scripts,
      foreign,
      other,
      protectedCwd,
      join(other, '.git'),
      join(checkout, '.git'),
    ])
      mkdirSync(path, { recursive: true });
    const windows = process.env.SystemRoot;
    const system = join(windows, 'System32');
    const ps = join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const git = execFileSync(join(system, 'where.exe'), ['git.exe'], {
      cwd: system,
      encoding: 'utf8',
      env: { SystemRoot: windows, PATH: process.env.PATH },
    }).split(/\r?\n/)[0];
    const env = {
      SystemRoot: windows,
      WINDIR: windows,
      USERPROFILE: root,
      HOME: root,
      APPDATA: root,
      LOCALAPPDATA: root,
      // PowerShell 5.1 can otherwise write its cache into the detached checkout
      // when this synthetic user has no registered LocalAppData shell folder.
      PSModuleAnalysisCachePath: join(root, 'ModuleAnalysisCache'),
      TMP: root,
      TEMP: root,
      PATH: [tools, dirname(process.execPath), dirname(git), system, windows, dirname(ps)].join(
        ';',
      ),
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
    };
    const options = { cwd: root, env, encoding: 'utf8', timeout: 100000, windowsHide: true };
    for (const file of [
      'install-wolfari.ps1',
      'wolfari-cli-launcher.cs',
      'wolfari-cli.mjs',
      'config.mjs',
      'trial-health.mjs',
      'cli-entrypoint.mjs',
      'release-candidate.mjs',
    ]) {
      copyFileSync(join(import.meta.dirname, file), join(scripts, file));
    }
    for (const file of [
      'release-discovery.mjs',
      'release-ops.mjs',
      'release-admin.mjs',
      'release-config.mjs',
      'operator-changes.mjs',
      'operator-backup.mjs',
      'release-local.mjs',
      'env-audit.mjs',
      'env-host.mjs',
      'inspect-candidate.py',
    ]) {
      copyFileSync(join(import.meta.dirname, file), join(scripts, file));
    }
    mkdirSync(join(checkout, 'deployment'));
    for (const file of ['release-window.py', 'install-release.sh', 'request-backup.py'])
      copyFileSync(
        join(import.meta.dirname, '..', 'deployment', file),
        join(checkout, 'deployment', file),
      );
    copyFileSync(join(import.meta.dirname, '..', 'package.json'), join(checkout, 'package.json'));
    // Real Git index and detached commit in an isolated test clone. The origin is
    // only local metadata. No network operations or inherited Git configuration.
    const localGit = (...args) =>
      execFileSync(git, ['-C', checkout, ...args], {
        ...options,
        env: {
          ...env,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: 'NUL',
          GIT_ALLOW_PROTOCOL: 'file',
        },
      }).trim();
    localGit('init', '-q', '--initial-branch=main');
    localGit('config', 'core.autocrlf', 'false');
    localGit('config', 'remote.origin.url', 'https://github.com/Wolfari-Labs/Wolfari-backend.git');
    localGit('add', '--', 'scripts', 'deployment', 'package.json');
    localGit(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'Test operator checkout',
    );
    const sha = localGit('rev-parse', 'HEAD');
    localGit('update-ref', 'refs/remotes/origin/main', sha);
    localGit('checkout', '-q', '--detach', sha);
    const stub = join(root, 'stub.cs');
    writeFileSync(
      stub,
      `
      using System;
      using System.IO;
      class Stub {
        static int Main(string[] args) {
          if(Path.GetFileNameWithoutExtension(Environment.GetCommandLineArgs()[0]) != "ssh" ||
             Path.GetFileName(Environment.CurrentDirectory) != "reviewed clone" ||
             Environment.GetEnvironmentVariable("GH_TOKEN") != null ||
             Environment.GetEnvironmentVariable("GIT_DIR") != null ||
             Environment.GetEnvironmentVariable("NODE_OPTIONS") != null ||
             Array.IndexOf(args,"StrictHostKeyChecking=yes") == -1 ||
             Array.IndexOf(args,"UpdateHostKeys=no") == -1 ||
             args[args.Length-2] != "admin@invalid.example")
            return 98;
          if(args[args.Length-1] == "sudo -n /usr/local/sbin/wolfari-ops backup status --json") {
            Console.WriteLine(@"{""ok"":true,""results"":[{""check"":""backup-setup"",""ok"":true,""code"":""OK"",""policy"":""MANUAL"",""serviceReady"":true,""timerEnabled"":false},{""check"":""backup-local"",""ok"":true,""code"":""OK"",""ageHours"":72,""confirmedOffsite"":false,""restoreVerified"":false}]}");
            return 0;
          }
          if(args[args.Length-1] != "sudo -n /usr/local/sbin/wolfari-ops logs identity" &&
             args[args.Length-1] != "sudo -n /usr/local/sbin/wolfari-ops logs identity --since 1h --level error")
            return 98;
          Console.WriteLine("LOG logs code=NO_MATCHING_RECORDS_IN_SAMPLE");
          return 0;
        }
      }`,
    );
    const gh = join(tools, 'gh.exe');
    execFileSync(
      join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      ['/nologo', '/noconfig', '/out:' + gh, stub],
      options,
    );
    for (const name of ['ssh', 'python']) copyFileSync(gh, join(tools, name + '.exe'));
    const canary = 'FAKE_PRIVATE_CANARY';
    for (const dir of [foreign, other, protectedCwd]) {
      writeFileSync(join(dir, '.env'), canary);
      writeFileSync(join(dir, 'package.json'), 'invalid json');
      writeFileSync(join(dir, 'node_modules.js'), 'throw Error("' + canary + '")');
      for (const name of ['node', 'git', 'ssh', 'gh', 'python'])
        writeFileSync(join(dir, name + '.exe'), 'not executable');
    }
    const driver = join(root, 'test.ps1');
    writeFileSync(
      driver,
      '\ufeff' +
        String.raw`
$ErrorActionPreference='Stop'
if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) { throw 'Requires PS 5.1' }
$original=$env:Path
$bin=Join-Path $PSScriptRoot 'Wolfari\bin'
$installer=Join-Path $PSScriptRoot 'reviewed clone\scripts\install-wolfari.ps1'
$fixture=@{SessionRoot=$PSScriptRoot; ReviewedCommit='${sha}'}
function Assert-Blocked([scriptblock]$body){
    $failed=$false
    try { & $body } catch { $failed=$true }
    if (!$failed) {throw 'Expected rejection'}
}
function wolfari { throw 'collision' }
Assert-Blocked { & $installer @fixture }
Remove-Item -LiteralPath Function:\wolfari
if ($env:Path -cne $original) {throw 'Conflict modified PATH'}
& $installer @fixture
& $installer @fixture
& $installer @fixture -Action Update
if ($env:Path -cne ($original+';'+$bin)) {throw 'PATH changed'}
if ((Get-Command wolfari -All).Source -ne (Join-Path $bin 'wolfari.exe')) {throw 'Resolution failed'}
$admin=Join-Path $PSScriptRoot 'Wolfari\admin.json'
$key=Join-Path $PSScriptRoot 'fixture.key'
[IO.File]::WriteAllText($key,'fake-key')
[IO.File]::WriteAllText($admin,(@{target='admin@invalid.example';key=$key}|ConvertTo-Json -Compress))
Assert-Blocked { & $installer -SessionRoot (Join-Path $PSScriptRoot 'Wolfari-Deploy') -ReviewedCommit $fixture.ReviewedCommit }
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'Wolfari-Deploy\Wolfari')) {throw 'Protected root modified'}
$env:GH_TOKEN='${canary}'
$env:GIT_DIR='.'
$env:NODE_OPTIONS='--require=./node_modules.js'
foreach($dir in @('Thư mục riêng','unrelated','Wolfari-Deploy')){
    Push-Location -LiteralPath (Join-Path $PSScriptRoot $dir)
    try {
        $result = & "$PSHOME\powershell.exe" -NoProfile -NonInteractive -Command 'wolfari logs identity; exit $LASTEXITCODE'
        if ($LASTEXITCODE -ne 0 -or "$result" -notmatch 'No matching records') {throw "Fresh shell failed: $result"}
        $filtered = & wolfari logs identity --since 1h --level error
        if ($LASTEXITCODE -ne 0 -or "$filtered" -notmatch 'No matching records') {throw 'Filtered logs failed'}
        & wolfari logs identity --since '1h&whoami'
        if ($LASTEXITCODE -ne 2) {throw 'Injected filter'}
        & wolfari backup create
        if ($LASTEXITCODE -ne 1) {throw 'Noninteractive backup'}
        $backup = & wolfari backup status
        if ($LASTEXITCODE -ne 0 -or "$backup" -notmatch 'policy=MANUAL' -or "$backup" -notmatch 'ageHours=72') {throw 'Manual backup status'}
        & wolfari 'logs' 'identity&calc'
        if ($LASTEXITCODE -ne 2) {throw 'Injected command'}
        & wolfari version extra
        if ($LASTEXITCODE -ne 2) {throw 'Invalid args'}
        & wolfari deploy
        if ($LASTEXITCODE -ne 1) {throw 'Noninteractive deploy'}
    } finally { Pop-Location }
}
$plan = & wolfari plan
if ($LASTEXITCODE -ne 1 -or "$plan" -notmatch 'GitHub API unavailable') {throw 'Expected mock gh failure'}
$script=Join-Path $PSScriptRoot 'reviewed clone\scripts\wolfari-cli.mjs'
$before=[IO.File]::ReadAllBytes($script)
$mtime=[IO.File]::GetLastWriteTimeUtc($script)
$other=$before.Clone()
$other[0]=35
[IO.File]::WriteAllBytes($script,$other)
[IO.File]::SetLastWriteTimeUtc($script,$mtime)
& wolfari --help
if ($LASTEXITCODE -ne 1) {throw 'Same-length edited source ran'}
[IO.File]::WriteAllBytes($script,$before)
$dirty=Join-Path $PSScriptRoot 'reviewed clone\dirty'
[IO.File]::WriteAllText($dirty,'changed')
& wolfari --help
if ($LASTEXITCODE -ne 1) {throw 'Dirty checkout'}
[IO.File]::Delete($dirty)
$env:Path += ';C:\Later'
& $installer -SessionRoot $PSScriptRoot -Action Uninstall
& $installer -SessionRoot $PSScriptRoot -Action Uninstall
if ($env:Path -cne ($original+';C:\Later') -or !(Test-Path -LiteralPath $admin)) {throw 'Uninstall changed unrelated state'}
$env:Path=$original+';'+$bin
& $installer @fixture
& $installer -SessionRoot $PSScriptRoot -Action Uninstall
if ($env:Path -cne ($original+';'+$bin)) {throw 'Removed pre-existing PATH'}
Write-Output 'PS 5.1 PASS'
`,
    );
    const output = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-File', driver], options);
    assert.match(output, /PS 5.1 PASS/);
    assert.ok(!output.includes(canary));
    assert.equal(existsSync(join(root, 'Wolfari', 'bin', 'wolfari.exe')), false);
  },
);
