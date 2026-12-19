[CmdletBinding()]
param(
 [string]$Root='G:\footwear-omnichannel',
 [Parameter(Mandatory=$true)][string]$SourceCommit,
 [string]$Version='1.4.0',
 [ValidateSet('STAGING','LIVE')][string]$Channel='STAGING',
 [string]$ApiUrl='https://walkify-api.onrender.com/api/v1',
 [string]$DatasetId='walkify-staging'
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version 2.0
if ($env:OS -ne 'Windows_NT') { throw 'Run this Windows x64 installer builder on Windows.' }
if ($SourceCommit -cnotmatch '^[0-9a-f]{40}$') { throw 'A full Git commit SHA is required.' }
if ($Version -cnotmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') { throw 'A stable numeric installer version is required.' }
if (([version]$Version).Major -gt 65535 -or ([version]$Version).Minor -gt 65535 -or ([version]$Version).Build -gt 65535) { throw 'Windows file version components must be at most 65535.' }
$Channel=$Channel.ToUpperInvariant()
$Root=(Resolve-Path -LiteralPath $Root).Path
$releaseParent=Join-Path $Root 'local-backups'
[IO.Directory]::CreateDirectory($releaseParent) | Out-Null
$releaseRoot=Join-Path $releaseParent ('POS_RELEASE_'+$Channel+'_'+$Version+'_'+(Get-Date -Format 'yyyyMMdd_HHmmssfff')+'_'+$PID)
[IO.Directory]::CreateDirectory($releaseRoot) | Out-Null
$work=Join-Path $releaseRoot 'source'
$artifacts=Join-Path $releaseRoot 'installer'
[IO.Directory]::CreateDirectory($artifacts) | Out-Null
$added=$false
$success=$false

function Run-Logged {
 param([string]$Exe,[string[]]$CommandArgs,[string]$LogName,[string]$Label)
 $log=Join-Path $releaseRoot $LogName
 $prior=$ErrorActionPreference
 try {
  $ErrorActionPreference='Continue'
  & $Exe @CommandArgs *> $log
  $exitCode=$LASTEXITCODE
 } finally { $ErrorActionPreference=$prior }
 if ($exitCode -ne 0) {
  if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 80 | Write-Host }
  throw "$Label failed. See $log"
 }
 Write-Host "$Label : PASSED" -ForegroundColor Green
}
function Write-Utf8([string]$File,[string]$Content){
 [IO.File]::WriteAllText($File,$Content,(New-Object Text.UTF8Encoding($false)))
}

Push-Location -LiteralPath $Root
try {
 $actual=(& git.exe rev-parse --verify "$SourceCommit^{commit}").Trim()
 if ($LASTEXITCODE -ne 0 -or $actual -cne $SourceCommit) { throw 'Requested source commit is unavailable.' }
 Run-Logged 'git.exe' @('worktree','add','--detach',$work,$SourceCommit) 'worktree.log' 'Isolated source checkout'
 $added=$true
 Push-Location -LiteralPath $work
 try {
  $head=(& git.exe rev-parse HEAD).Trim()
  if ($LASTEXITCODE -ne 0 -or $head -cne $SourceCommit) { throw 'Isolated source commit mismatch.' }
  # Validate the exact requested public profile before dependency installation.
  $engine=Join-Path $releaseRoot 'configure-pos.cjs'
  Write-Utf8 $engine @'
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const root=process.cwd();
const pos=path.join(root,'apps','pos-desktop');
const [channel,apiUrl,datasetId,version,mode]=process.argv.slice(2);
const loader=require(path.join(pos,'electron','deployment-profile.cjs'));
const profile=loader.validateProfile({channel,apiUrl,datasetId});
console.log('Validated profile: '+profile.channel+' / '+profile.datasetId+' / '+profile.apiUrl);
if(mode==='validate')process.exit(0);
const read=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const write=(f,o)=>fs.writeFileSync(f,JSON.stringify(o,null,2)+'\n');
const pkgFile=path.join(pos,'package.json');
const pkg=read(pkgFile);
const lockFile=path.join(root,'package-lock.json');
const lock=read(lockFile);
if(!lock.packages?.['apps/pos-desktop'])throw new Error('POS workspace missing from lockfile');
const split=v=>v.split('.').map(Number);
const old=split(pkg.version),next=split(version);
if(old.length!==3||next.length!==3||old.some(n=>!Number.isSafeInteger(n))||next.some(n=>!Number.isSafeInteger(n)))throw new Error('Stable package version required');
const compare=next[0]-old[0]||next[1]-old[1]||next[2]-old[2];
if(compare<=0)throw new Error('Release version must be newer than the source package version '+pkg.version);
pkg.version=version;
lock.packages['apps/pos-desktop'].version=version;
write(pkgFile,pkg);write(lockFile,lock);
write(path.join(pos,'electron','deployment-profile.json'),{channel,apiUrl,datasetId});
const builderFile=path.join(pos,'electron-builder.json');
const builder=read(builderFile);
if(channel==='LIVE'){
 // Separate installed application identity and shortcuts for staging vs live.
 builder.appId='pk.royalstep.pos.live';
 builder.productName='Walkify POS Live';
 builder.executableName='Walkify POS Live';
 builder.nsis.shortcutName='Walkify POS Live';
 builder.nsis.artifactName='Walkify-POS-Live-Setup-${version}.${ext}';
}
write(builderFile,builder);
console.log('Isolated build metadata: '+version+' / '+profile.storageNamespace);
'@
  Run-Logged 'node.exe' @($engine,$Channel,$ApiUrl,$DatasetId,$Version,'validate') 'profile-validation.log' 'Deployment profile validation'
  Run-Logged 'npm.cmd' @('ci','--workspace','@footwear/pos-desktop','--include-workspace-root','--no-audit','--no-fund') 'npm-ci.log' 'Locked POS dependency installation'
  Run-Logged 'node.exe' @($engine,$Channel,$ApiUrl,$DatasetId,$Version,'configure') 'profile-configuration.log' 'Isolated version and profile configuration'
  Run-Logged 'npm.cmd' @('run','build','--workspace','@footwear/pos-desktop') 'pos-build.log' 'Desktop POS production build'
  # Never publish generated binaries automatically.
  Run-Logged 'npm.cmd' @('run','dist','--workspace','@footwear/pos-desktop','--','--publish','never') 'pos-package.log' 'Windows x64 NSIS installer'
  $output=Join-Path $work 'apps\pos-desktop\release'
  $packageName=if($Channel -eq 'LIVE'){"Walkify-POS-Live-Setup-$Version.exe"}else{"Walkify-POS-Setup-$Version.exe"}
  $installer=Join-Path $output $packageName
  $asar=Join-Path $output 'win-unpacked\resources\app.asar'
  if (!(Test-Path -LiteralPath $installer -PathType Leaf) -or !(Test-Path -LiteralPath $asar -PathType Leaf)) {
   throw 'Expected installer or packaged app.asar missing.'
  }
  if ((Get-Item -LiteralPath $installer).Length -lt 1MB) { throw 'Installer output is unexpectedly small.' }
  $inspect=Join-Path $releaseRoot 'inspect-pos.cjs'
  Write-Utf8 $inspect @'
'use strict';
const path=require('node:path');
const assert=require('node:assert/strict');
const [archive,channel,apiUrl,datasetId,version]=process.argv.slice(2);
const locations=[process.cwd(),path.join(process.cwd(),'apps','pos-desktop')];
for(const dep of ['electron-builder','app-builder-lib']){
 try{locations.push(path.dirname(require.resolve(dep,{paths:locations})));}catch{}
}
let asar;
for(const dep of ['@electron/asar','asar']){
 try{asar=require(require.resolve(dep,{paths:locations}));break;}catch{}
}
if(!asar)throw new Error('Packaged archive inspection dependency unavailable');
const list=asar.listPackage(archive).map(v=>v.replace(/\\/g,'/').replace(/^\//,''));
const read=f=>asar.extractFile(archive,path.normalize(f)).toString('utf8');
const pkg=JSON.parse(read('package.json'));
const profile=JSON.parse(read('electron/deployment-profile.json'));
assert.equal(pkg.version,version);
assert.equal(pkg.main,'electron/main.cjs');
assert.deepEqual(profile,{channel,apiUrl,datasetId});
for(const f of ['electron/main.cjs','electron/preload.cjs','electron/offline-authority.cjs','electron/deployment-profile.cjs','dist/index.html']){
 assert(list.includes(f),'Missing '+f);
}
assert(list.some(f=>/(^|\/)sql\.js\/dist\/sql-wasm\.wasm$/.test(f)),'Missing SQL.js WASM');
const renderer=list.filter(f=>/^dist\/assets\/.*\.js$/.test(f)).map(read).join('\n');
assert(renderer.includes(apiUrl),'Renderer endpoint missing');
assert(renderer.includes(datasetId),'Renderer dataset ID missing');
assert(renderer.includes(version),'Renderer installer version missing');
if(channel==='LIVE')assert(!renderer.includes('https://walkify-api.onrender.com/api/v1'),'Staging endpoint leaked into live renderer');
console.log('Archive profile, version, renderer, Electron entrypoints and SQL.js WASM verified');
'@
  Run-Logged 'node.exe' @($inspect,$asar,$Channel,$ApiUrl,$DatasetId,$Version) 'archive-verification.log' 'Embedded deployment and application archive'
  $delivered=Join-Path $artifacts $packageName
  Copy-Item -LiteralPath $installer -Destination $delivered
  $hash=(Get-FileHash -LiteralPath $delivered -Algorithm SHA256).Hash.ToLowerInvariant()
  if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant() -cne $hash) { throw 'Installer copy checksum mismatch.' }
  $sig=Get-AuthenticodeSignature -LiteralPath $delivered
  Write-Utf8 (Join-Path $artifacts 'SHA256SUMS.txt') "$hash  $packageName`r`n"
  $metadata=[ordered]@{
   sourceCommit=$SourceCommit;channel=$Channel;datasetId=$DatasetId;apiUrl=$ApiUrl;version=$Version;
   platform='win32';arch='x64';installer=$packageName;sha256=$hash;
   bytes=(Get-Item -LiteralPath $delivered).Length;signatureStatus=([string]$sig.Status);
   createdAtUtc=(Get-Date).ToUniversalTime().ToString('o');installedAndAuthenticatedRuntimeVerified=$false
  }
  Write-Utf8 (Join-Path $artifacts 'release-manifest.json') ($metadata|ConvertTo-Json -Depth 5)
  $success=$true
  Write-Host "Installer: $delivered"
  Write-Host "SHA256: $hash"
  Write-Host "Authenticode signature: $($sig.Status)"
  Write-Host 'Physical terminal installation, printing, offline recovery and authenticated runtime verification: PENDING'
 } finally { Pop-Location }
} finally {
 if ($added -and $success) {
  try { Run-Logged 'git.exe' @('worktree','remove','--force',$work) 'worktree-cleanup.log' 'Isolated build workspace cleanup' }
  catch { Write-Warning "Artifact verified; isolated build workspace retained at $work" }
 } elseif ($added) {
  Write-Warning "Build did not complete. Isolated checkout and logs retained: $releaseRoot"
 }
 Pop-Location
 Write-Host "POS release logs and artifacts: $releaseRoot"
}
