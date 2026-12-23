<#
Builds the core with Signal on Windows (x64) into core/bin: atriumd.exe and signal_ffi.dll.

Signal needs libsignal, a Rust library. This script builds it once as a DLL (about five minutes)
and then compiles the core against it. It installs nothing: the extra tools are portable, are
checked against a fixed SHA-256 and stay in -Work, which you can delete afterwards.

You need: Go, Rust (rustup, stable), git, and Visual Studio 2022 or 2026, or its Build Tools, with
"Desktop development with C++".

  powershell -ExecutionPolicy Bypass -File core\scripts\build-signal.ps1
#>
param(
  [string]$Work = (Join-Path $env:LOCALAPPDATA 'atrium-signal-build'),
  [int]$Jobs = [Math]::Max(1, [int]([Environment]::ProcessorCount / 2)),
  [string]$Version = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$core = Split-Path -Parent $PSScriptRoot

function Invoke-Checked([string]$What, [scriptblock]$Run) {
  & $Run
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)" }
}

$tools = @(
  @{ Name = 'llvm-mingw'; File = 'llvm-mingw.zip'
     Url = 'https://github.com/mstorsjo/llvm-mingw/releases/download/20261215/llvm-mingw-20261215-ucrt-x86_64.zip'
     Hash = '3a8a99a53ba23f48e8f9c41214e3170a97aeb1b0b7d9dd2eb4e2c514669a2797' },
  @{ Name = 'cmake'; File = 'cmake.zip'
     Url = 'https://github.com/Kitware/CMake/releases/download/v4.5.2/cmake-4.5.2-windows-x86_64.zip'
     Hash = '146cb18047db605762c0ac1297fc52236d6d03ac0b866a40bbd680534d96d01d' },
  @{ Name = 'protoc'; File = 'protoc.zip'
     Url = 'https://github.com/protocolbuffers/protobuf/releases/download/v37.1/protoc-37.1-win64.zip'
     Hash = '45c8ba4bd45cee831504da9a1bd410e5c50e3a48bf658553de5586071e7640c0' },
  @{ Name = 'nasm'; File = 'nasm.zip'
     Url = 'https://www.nasm.us/pub/nasm/releasebuilds/2.16.03/win64/nasm-2.16.03-win64.zip'
     Hash = '3ee4782247bcb874378d02f7eab4e294a84d3d15f3f6ee2de2f47a46aa7226e6' },
  @{ Name = 'libclang'; File = 'libclang.zip'
     Url = 'https://files.pythonhosted.org/packages/0b/2d/3f480b1e1d31eb3d6de5e3ef641954e5c67430d5ac93b7fa7e07589576c7/libclang-18.1.1-py2.py3-none-win_amd64.whl'
     Hash = '4dd2d3b82fab35e2bf9ca717d7b63ac990a3519c7e312f19fa8e86dcc712f7fb' }
)

New-Item -ItemType Directory -Force -Path $Work | Out-Null
foreach ($t in $tools) {
  $dir = Join-Path $Work $t.Name
  if (Test-Path (Join-Path $dir '.done')) { continue }
  Write-Host "Getting $($t.Name)"
  $zip = Join-Path $Work $t.File
  Invoke-WebRequest -UseBasicParsing -Uri $t.Url -OutFile $zip
  $hash = (Get-FileHash -Algorithm SHA256 $zip).Hash
  if ($hash -ne $t.Hash) { throw "$($t.Name) has another checksum than expected: $hash" }
  if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
  New-Item -ItemType Directory -Path $dir | Out-Null
  # tar comes with Windows and is much faster than Expand-Archive.
  Invoke-Checked "Unpacking $($t.Name)" { & "$env:SystemRoot\System32\tar.exe" -xf $zip -C $dir }
  Remove-Item $zip
  New-Item -ItemType File -Path (Join-Path $dir '.done') | Out-Null
}
function Get-ToolDir([string]$Name, [string]$File) {
  $hit = Get-ChildItem -Recurse -File -Filter $File (Join-Path $Work $Name) | Select-Object -First 1
  if (-not $hit) { throw "$File is missing in $Name" }
  $hit.DirectoryName
}
$mingw = Get-ToolDir 'llvm-mingw' 'x86_64-w64-mingw32-clang.exe'
$cmake = Get-ToolDir 'cmake' 'cmake.exe'
$protoc = Get-ToolDir 'protoc' 'protoc.exe'
$nasm = Get-ToolDir 'nasm' 'nasm.exe'
$clang = Get-ToolDir 'libclang' 'libclang.dll'

# The Go module says which libsignal it was written for.
Push-Location $core
try {
  Invoke-Checked 'go mod download' { go mod download go.mau.fi/mautrix-signal }
  $module = go list -m -f '{{.Dir}}' go.mau.fi/mautrix-signal
} finally { Pop-Location }
$versionFile = Get-Content -Raw (Join-Path $module 'pkg\libsignalgo\signalversion\version.go')
if ($versionFile -notmatch 'Version = "(v[0-9.]+)"') { throw 'The libsignal version is not in the Go module' }
$tag = $Matches[1]
$source = Join-Path $Work "libsignal-$tag"
$dll = Join-Path $source 'target\release\signal_ffi.dll'
if (-not (Test-Path $dll)) {
  if (-not (Test-Path $source)) {
    Write-Host "Getting libsignal $tag"
    Invoke-Checked 'git clone' { git -c advice.detachedHead=false clone --quiet --depth 1 --branch $tag https://github.com/signalapp/libsignal $source }
  }
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  $missing = 'Visual Studio 2022 or 2026 (or its Build Tools) with C++ is not installed'
  if (-not (Test-Path $vswhere)) { throw $missing }
  $found = & $vswhere -products * -version '[17.0,19.0)' -latest -format json `
    -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 | Out-String | ConvertFrom-Json
  if (-not $found) { throw $missing }
  $vs = @($found)[0].installationPath
  $generator = @{ '17' = 'Visual Studio 17 2022'; '18' = 'Visual Studio 18 2026' }[@($found)[0].installationVersion.Split('.')[0]]
  Write-Host "Building libsignal $tag with $Jobs jobs"
  $bat = Join-Path $Work 'build-libsignal.bat'
  @"
@echo off
call "$vs\VC\Auxiliary\Build\vcvars64.bat" || exit /b 1
set "PATH=$cmake;$protoc;$nasm;%PATH%"
set "PROTOC=$protoc\protoc.exe"
set "LIBCLANG_PATH=$clang"
set "CARGO_HOME=$Work\cargo"
set "CMAKE_GENERATOR=$generator"
set "C_INCLUDE_PATH=%INCLUDE%"
set "CPLUS_INCLUDE_PATH=%INCLUDE%"
set "RUSTFLAGS=-Ctarget-feature=+crt-static"
set RUSTUP_TOOLCHAIN=stable
set CARGO_BUILD_JOBS=$Jobs
set CARGO_PROFILE_RELEASE_LTO=thin
cd /d "$source" || exit /b 1
cargo rustc -p libsignal-ffi --release --crate-type cdylib
"@ | Set-Content -Encoding ascii $bat
  Invoke-Checked 'Building libsignal' { cmd.exe /c $bat }
}

# An import library for the DLL, and empty ones for what only other systems need.
$lib = Join-Path $Work 'lib'
New-Item -ItemType Directory -Force -Path $lib | Out-Null
Push-Location $lib
try {
  Invoke-Checked 'gendef' { & "$mingw\gendef.exe" $dll }
  Invoke-Checked 'dlltool' { & "$mingw\llvm-dlltool.exe" -m i386:x86-64 -d signal_ffi.def -l libsignal_ffi.a -D signal_ffi.dll }
  foreach ($name in 'dl', 'z', 'stdc++') {
    if (-not (Test-Path "lib$name.a")) { Invoke-Checked 'ar' { & "$mingw\llvm-ar.exe" rc "lib$name.a" } }
  }
} finally { Pop-Location }

Write-Host 'Building the core'
$saved = $env:CGO_ENABLED, $env:CC, $env:CXX, $env:CGO_LDFLAGS
Push-Location $core
try {
  $env:CGO_ENABLED = '1'
  $env:CC = "$mingw\x86_64-w64-mingw32-clang.exe".Replace('\', '/')
  $env:CXX = "$mingw\x86_64-w64-mingw32-clang++.exe".Replace('\', '/')
  $env:CGO_LDFLAGS = "`"-L$($lib.Replace('\', '/'))`""
  $flags = '-s -w'
  if ($Version) { $flags += " -X github.com/IAMichan/atrium/core/internal/version.Version=$Version" }
  Invoke-Checked 'go build' { go build -trimpath -tags 'signal,goolm' -ldflags $flags -o bin/atriumd.exe ./cmd/atriumd }
  Copy-Item $dll bin\signal_ffi.dll
  Invoke-Checked 'The new core' { & .\bin\atriumd.exe --version }
  # What AI agents start: small, and without the connectors.
  $env:CGO_ENABLED = '0'
  Invoke-Checked 'go build' { go build -trimpath -ldflags $flags -o bin/atrium-agent.exe ./cmd/atrium-agent }
} finally {
  Pop-Location
  $env:CGO_ENABLED, $env:CC, $env:CXX, $env:CGO_LDFLAGS = $saved
}
Write-Host "Done: $core\bin\atriumd.exe and signal_ffi.dll (keep them together)"
