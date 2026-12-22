# Run with Windows PowerShell 5.1 in a dedicated, reviewed clone.
[CmdletBinding()]
param(
    [ValidateSet('Install','Update','Uninstall')] [string]$Action = 'Install',
    [string]$ReviewedCommit,
    [string]$Node, [string]$Git, [string]$Gh, [string]$Ssh, [string]$Python,
    # Disposable fixture. Uses process PATH only and never opens a registry key.
    [string]$SessionRoot
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$session = $PSBoundParameters.ContainsKey('SessionRoot')
$local = if ($session) { $SessionRoot } else { [Environment]::GetFolderPath('LocalApplicationData') }
$checkout = [IO.Path]::GetDirectoryName($PSScriptRoot)
$base = [IO.Path]::Combine($local, 'Wolfari')
$bin = [IO.Path]::Combine($base, 'bin')
$tmp = [IO.Path]::Combine($base, 'tmp')
$exe = [IO.Path]::Combine($bin, 'wolfari.exe')
$receipt = [IO.Path]::Combine($base, 'launcher.json')
$utf8 = New-Object Text.UTF8Encoding($false)
$registry = $null
$subst = [IO.Path]::Combine([Environment]::SystemDirectory,'subst.exe')
$mapped = @(& $subst | ForEach-Object { $_.Substring(0,2) })
if ($LASTEXITCODE -ne 0) { throw 'Drive mappings unavailable.' }

function Assert-WolfariPath([string]$Path, [switch]$New, [switch]$Tool) {
    if ($Path -notmatch '^[A-Za-z]:\\' -or $Path -match '[~;%\r\n"]|[. ](\\|$)' -or
        $Path.Substring(2).Contains(':') -or $Path -match '\\Wolfari-Deploy(\\|$)' -or
        $mapped -contains $Path.Substring(0,2) -or
        [IO.Path]::GetFullPath($Path) -ne $Path -or
        [IO.DriveInfo]::new($Path.Substring(0,3)).DriveType -ne 'Fixed') {
        throw 'Use a canonical, fixed, local directory outside protected storage.'
    }
    $part = $Path.Substring(0,3)
    foreach ($item in $Path.Substring(3).Split('\')) {
        $part = [IO.Path]::Combine($part, $item)
        if ($New -and $part -eq $Path -and ![IO.File]::Exists($part) -and ![IO.Directory]::Exists($part)) {
            if ((Get-Item -Force -LiteralPath $part -ErrorAction SilentlyContinue)) { throw 'Unexpected file.' }
            return
        }
        $info = Get-Item -LiteralPath $part -Force
        if (($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (!$info.PSIsContainer -and !$Tool -and $info.LinkType)) { throw 'Refusing a linked path.' }
    }
}
function New-WolfariDirectory([string]$Path) {
    Assert-WolfariPath $Path -New
    if (![IO.Directory]::Exists($Path)) { [void][IO.Directory]::CreateDirectory($Path) }
    Assert-WolfariPath $Path
}
function Get-WolfariTool([string]$Name, [string]$Path) {
    if (!$Path) { $Path = (Get-Command ($Name + '.exe') -CommandType Application | Select-Object -First 1).Source }
    Assert-WolfariPath $Path -Tool
    if ([IO.Path]::GetFileName($Path) -ne ($Name + '.exe') -or ![IO.File]::Exists($Path) -or
        $Path.StartsWith($checkout + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Supply trusted external tool executables.'
    }
    return $Path
}
function Get-WolfariHash([string]$Path) {
    Assert-WolfariPath $Path
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}
function Write-WolfariNew([string]$Path, [string]$Text) {
    Assert-WolfariPath $Path -New
    $file = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $bytes = $utf8.GetBytes($Text)
        $file.Write($bytes, 0, $bytes.Length)
        $file.Flush($true)
    } finally { $file.Dispose() }
}

function Set-WolfariPath([string]$Value, [bool]$RemoveValue) {
    if ($session) { $env:Path = $Value; return }
    $current = $registry.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    if ($current -cne $raw -or ($null -ne $current -and $registry.GetValueKind('Path') -ne $kind)) {
        throw 'User PATH changed. Inspect it before retrying.'
    }
    if ($RemoveValue) { $registry.DeleteValue('Path', $false) }
    else { $registry.SetValue('Path', $Value, $kind) }
    # Notify Explorer. Existing terminals retain their process environment.
    if (!('WolfariEnvironment' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WolfariEnvironment {
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    public static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, string l, uint f, uint t, out IntPtr result);
}
'@
    }
    $result = [IntPtr]::Zero
    [void][WolfariEnvironment]::SendMessageTimeout([IntPtr]65535, 26, [IntPtr]::Zero, 'Environment', 2, 3000, [ref]$result)
}

function Invoke-WolfariInstaller {
    Assert-WolfariPath $local
    $exists = [IO.Directory]::Exists($base)
    if ($exists) { Assert-WolfariPath $base }
    if (!$exists -and $Action -eq 'Uninstall') { return }
    foreach ($cmd in @(Get-Command wolfari -All -ErrorAction SilentlyContinue)) {
        if ($cmd.CommandType -ne 'Application' -or $cmd.Source -ne $exe) { throw 'Another wolfari command exists.' }
    }
    if ($exists -and [IO.Directory]::Exists($bin)) {
        Assert-WolfariPath $bin
        if (@(Get-ChildItem -Force -LiteralPath $bin | Where-Object { $_.FullName -ne $exe }).Count) {
            throw 'Unexpected launcher directory contents.'
        }
    }
    $old = $null
    if ([IO.File]::Exists($receipt)) {
        Assert-WolfariPath $receipt
        $old = [IO.File]::ReadAllText($receipt) | ConvertFrom-Json
        if ($old.owner -cne 'wolfari-launcher-v1' -or $old.session -ne $session -or
            $old.added -isnot [bool] -or $old.absent -isnot [bool] -or $old.sha256 -cne (Get-WolfariHash $exe)) {
            throw 'Unknown or modified launcher. Keep the files and inspect ownership.'
        }
    } elseif ([IO.File]::Exists($exe)) { throw 'Unowned launcher. Nothing overwritten.' }
    if (!$old -and $Action -eq 'Uninstall') { return }
    if (!$old -and $Action -eq 'Update') { throw 'Install the launcher before updating it.' }
    if ($session) {
        $raw = $env:Path
    } else {
        $script:registry = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
        $raw = $registry.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $kind = if ($null -eq $raw) { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { $registry.GetValueKind('Path') }
        if ($kind -notin @('String','ExpandString')) { throw 'Unsupported user PATH type.' }
    }
    $entries = @(([string]$raw).Split(';') | Where-Object {
        [Environment]::ExpandEnvironmentVariables($_.Trim(' ','"')).TrimEnd('\','/') -eq $bin
    })
    if ($entries.Count -gt 1 -or ($old -and $old.added -and $entries.Count -eq 1 -and $entries[0] -cne $bin)) {
        throw 'Ambiguous launcher PATH ownership. Nothing changed.'
    }
    if ($Action -eq 'Uninstall') {
        if ($old.added -and $entries.Count) {
            $remaining = @($raw.Split(';') | Where-Object { $_ -cne $bin }) -join ';'
            Set-WolfariPath $remaining ($old.absent -and $remaining -eq '')
        }
        if ($old.sha256 -cne (Get-WolfariHash $exe)) { throw 'Launcher changed.' }
        [IO.File]::Delete($exe)
        Assert-WolfariPath $receipt
        [IO.File]::Delete($receipt)
        return
    }
    if ($ReviewedCommit -cnotmatch '^[0-9a-f]{40}$') { throw 'Supply the reviewed Backend main commit.' }
    $tools = @(
        (Get-WolfariTool 'node' $Node), (Get-WolfariTool 'git' $Git), (Get-WolfariTool 'gh' $Gh),
        (Get-WolfariTool 'ssh' $Ssh), (Get-WolfariTool 'python' $Python)
    )
    $src = [IO.Path]::Combine($PSScriptRoot, 'wolfari-cli-launcher.cs')
    Assert-WolfariPath $src
    $csc = [IO.Path]::Combine([Environment]::GetFolderPath('Windows'), 'Microsoft.NET\Framework64\v4.0.30319\csc.exe')
    Assert-WolfariPath $csc -Tool
    $gitExe = $tools[1]
    $head = & $gitExe -C $checkout rev-parse refs/remotes/origin/main 2>$null
    if ($LASTEXITCODE -ne 0 -or $head -cne $ReviewedCommit) { throw 'Review origin/main in the dedicated clone first.' }
    # Pin each executable source, even if Git's stat cache would miss a
    # same-length replacement. A dedicated clone uses core.autocrlf=false.
    $sources = @(
        'scripts/install-wolfari.ps1','scripts/wolfari-cli-launcher.cs','scripts/wolfari-cli.mjs',
        'scripts/release-ops.mjs','scripts/release-admin.mjs','scripts/release-discovery.mjs',
        'scripts/release-config.mjs','scripts/release-local.mjs','scripts/release-candidate.mjs','scripts/inspect-candidate.py',
        'scripts/operator-changes.mjs','scripts/operator-backup.mjs',
        'scripts/cli-entrypoint.mjs','scripts/env-host.mjs','scripts/env-audit.mjs',
        'scripts/config.mjs','scripts/trial-health.mjs','deployment/release-window.py',
        'deployment/install-release.sh','deployment/request-backup.py','package.json'
    )
    $pins = @($sources | ForEach-Object { $_ + '|' + (Get-WolfariHash ([IO.Path]::Combine($checkout,$_.Replace('/','\')))) })
    $refs = @($sources | ForEach-Object { $ReviewedCommit + ':' + $_ })
    $expected = @(& $gitExe -C $checkout rev-parse @refs 2>$null)
    if ($LASTEXITCODE -ne 0 -or $expected.Count -ne $sources.Count) { throw 'Missing reviewed source.' }
    $actual = @(& $gitExe -C $checkout hash-object --no-filters -- @sources 2>$null)
    if ($LASTEXITCODE -ne 0 -or ($actual -join ',') -cne ($expected -join ',')) { throw 'Source differs from Git. Use a clean LF checkout.' }
    $settings = [Convert]::ToBase64String($utf8.GetBytes((@($checkout,$ReviewedCommit,$local) + $tools + $pins -join [char]10)))
    if ($old -and $Action -eq 'Install' -and $old.settings -cne $settings) { throw 'Use -Action Update to change the reviewed checkout or tools.' }
    $nodeExe = $tools[0]
    $version = & $nodeExe --version 2>$null
    if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v24\.') { throw 'Node 24 required.' }
    New-WolfariDirectory $base
    New-WolfariDirectory $bin
    New-WolfariDirectory $tmp
    $stem = [IO.Path]::Combine($tmp, [Guid]::NewGuid().ToString('N'))
    $source = $stem + '.cs'
    $staged = $stem + '.exe'
    $manifest = $stem + '.json'
    $backup = $stem + '.previous'
    $committed = $false
    $stageHash = $null
    try {
        Write-WolfariNew $source ([IO.File]::ReadAllText($src).Replace('__WOLFARI_SETTINGS__', $settings))
        Assert-WolfariPath $staged -New
        & $csc /nologo /noconfig /target:exe /optimize+ /reference:System.dll /reference:System.Core.dll /reference:System.Web.Extensions.dll "/out:$staged" $source
        if ($LASTEXITCODE -ne 0) { throw 'Could not compile the launcher.' }
        Assert-WolfariPath $staged
        $stageHash = Get-WolfariHash $staged
        # Deny replacement while running the self-test. The random executable
        # must not have an adjacent runtime configuration.
        $guard = [IO.File]::Open($staged,'Open','Read','Read')
        try {
            if ([IO.File]::Exists($staged + '.config') -or $stageHash -cne (Get-WolfariHash $staged)) { throw 'Staged launcher changed.' }
            $help = & $staged --help
        } finally { $guard.Dispose() }
        if ($LASTEXITCODE -ne 0 -or ($help -join ' ') -notmatch 'wolfari deploy') { throw 'Reviewed checkout or launcher self-test failed.' }
        $added = !$entries.Count -or ($old -and $old.added)
        $absent = if ($old) { $old.absent } else { $null -eq $raw }
        if (!$old -or $Action -eq 'Update' -or !$entries.Count) {
            $record = @{owner='wolfari-launcher-v1'; session=$session; added=$added; absent=$absent; settings=$settings; sha256=$stageHash}
            Write-WolfariNew $manifest ($record | ConvertTo-Json -Compress)
            Assert-WolfariPath $exe -New
            Assert-WolfariPath $receipt -New
            if ($stageHash -cne (Get-WolfariHash $staged)) { throw 'Staged launcher changed.' }
            if ($old) {
                if ($old.sha256 -cne (Get-WolfariHash $exe)) { throw 'Launcher changed.' }
                [IO.File]::Replace($staged,$exe,$backup)
                try { [IO.File]::Replace($manifest,$receipt,$stem + '.receipt') }
                catch {
                    if ($old.sha256 -ceq (Get-WolfariHash $backup) -and $stageHash -ceq (Get-WolfariHash $exe)) {
                        [IO.File]::Replace($backup,$exe,$staged)
                    }
                    throw
                }
                $committed = $true
            } else {
                [IO.File]::Move($staged,$exe)
                try { [IO.File]::Move($manifest,$receipt) }
                catch {
                    if ((Get-WolfariHash $exe) -ceq $record.sha256) { [IO.File]::Delete($exe) }
                    throw
                }
            }
        }
        if (!$entries.Count) {
            $next = if ($raw) { $raw + ';' + $bin } else { $bin }
            Set-WolfariPath $next $false
        }
    } finally {
        $cleanup = @($source,$manifest)
        if ($stageHash -and [IO.File]::Exists($staged) -and $stageHash -ceq (Get-WolfariHash $staged)) { $cleanup += $staged }
        # A failed rollback must retain both prior files for manual recovery.
        if ($committed -and $old.sha256 -ceq (Get-WolfariHash $backup)) { $cleanup += @($backup,($stem + '.receipt')) }
        foreach ($file in $cleanup) {
            if ([IO.File]::Exists($file)) { Assert-WolfariPath $file; [IO.File]::Delete($file) }
        }
    }
}

# Strip process injection and repository overrides for compilation and self-test.
$removed = @{}
$previous = [Environment]::CurrentDirectory
try {
    foreach ($name in [Environment]::GetEnvironmentVariables().Keys) {
        if ($name -match '^(NODE_|GIT_|GH_|WOLFARI_|PYTHON)') {
            $removed[$name] = [Environment]::GetEnvironmentVariable($name)
            [Environment]::SetEnvironmentVariable($name, $null)
        }
    }
    Assert-WolfariPath $checkout
    [Environment]::CurrentDirectory = $checkout
    Push-Location -LiteralPath $checkout
    try { Invoke-WolfariInstaller } finally { Pop-Location }
    Write-Output ('Wolfari ' + $Action + ' complete. Open a new Windows PowerShell terminal.')
} finally {
    if ($null -ne $registry) { $registry.Dispose() }
    [Environment]::CurrentDirectory = $previous
    foreach ($name in $removed.Keys) { [Environment]::SetEnvironmentVariable($name, $removed[$name]) }
}
