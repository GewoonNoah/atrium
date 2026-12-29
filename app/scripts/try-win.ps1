# Try a single Windows installer on its own runner. Run from the repository root.
param(
  [Parameter(Mandatory)][ValidateSet('nsis', 'msi', 'portable')][string]$Target,
  [Parameter(Mandatory)][string]$Files
)
$ErrorActionPreference = 'Stop'
function Try-App($exe) {
  $env:ATRIUM_EXE = $exe
  node app/scripts/smoke.mjs
  if ($LASTEXITCODE) { throw "$exe does not work" }
}
function Wait-Gone($exe) {
  for ($i = 0; $i -lt 60 -and (Test-Path $exe); $i++) { Start-Sleep 1 }
  if (Test-Path $exe) { throw "still there after uninstalling: $exe" }
}
if ($Target -eq 'nsis') {
  $dir = "$env:RUNNER_TEMP\atrium"
  $p = Start-Process "$Files\Atrium-win-x64.exe" -ArgumentList '/S', "/D=$dir" -Wait -PassThru
  if ($p.ExitCode) { throw "installer: exit code $($p.ExitCode)" }
  Try-App "$dir\Atrium.exe"
  Start-Process (Get-Item "$dir\Uninstall*.exe").FullName -ArgumentList '/S' -Wait
  Wait-Gone "$dir\Atrium.exe"
} elseif ($Target -eq 'msi') {
  $msi = (Resolve-Path "$Files\Atrium-win-x64.msi").Path
  $p = Start-Process msiexec -ArgumentList '/i', "`"$msi`"", '/qn' -Wait -PassThru
  if ($p.ExitCode) { throw "msi: exit code $($p.ExitCode)" }
  $exe = Get-ChildItem "$env:LOCALAPPDATA\Programs", $env:ProgramFiles -Recurse -Depth 2 -Filter Atrium.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $exe) { throw 'the msi installed no Atrium.exe' }
  Try-App $exe.FullName
  Start-Process msiexec -ArgumentList '/x', "`"$msi`"", '/qn' -Wait
  Wait-Gone $exe.FullName
} else {
  Try-App (Resolve-Path "$Files\Atrium-win-x64-portable.exe").Path
}
