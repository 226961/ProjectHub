param([Parameter(Mandatory=$true)][string]$ExpectedFile)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$OutputEncoding=[Console]::OutputEncoding
$workspace=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$allowed=Join-Path $workspace 'artifacts\tmp\tauri'
$path=[IO.Path]::GetFullPath($ExpectedFile)
if(-not $path.StartsWith($allowed+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Clipboard fixture must remain inside the isolated Tauri test directory'}
$expected=[IO.File]::ReadAllText($path)
if(-not $expected){throw 'Clipboard fixture must not be empty'}
Add-Type -AssemblyName System.Windows.Forms
# Materialize clipboard data before Rust replaces it. Never log the original data.
$original=[System.Windows.Forms.Clipboard]::GetDataObject()
$snapshot=[System.Windows.Forms.DataObject]::new()
$formats=if($null -eq $original){@()}else{@($original.GetFormats($false))}
foreach($format in $formats){
  $value=$original.GetData($format,$false)
  if($value -is [IO.MemoryStream]){$value=[IO.MemoryStream]::new($value.ToArray())}
  elseif($value -is [byte[]]){$value=$value.Clone()}
  elseif($value -isnot [string]){throw 'Clipboard contains a format that cannot be safely preserved; test stopped before copying'}
  $snapshot.SetData($format,$false,$value)
}
[Console]::WriteLine('{"ready":true}')
$deadline=[DateTime]::UtcNow.AddSeconds(20)
$matched=$false
$restored=$false
try {
  while([DateTime]::UtcNow -lt $deadline){
    if([System.Windows.Forms.Clipboard]::GetText() -ceq $expected){$matched=$true;break}
    Start-Sleep -Milliseconds 100
  }
  if(-not $matched){throw 'Rust did not copy the exact saved snapshot to the native clipboard'}
} finally {
  # Do not overwrite content copied by the user while the test was running.
  if([System.Windows.Forms.Clipboard]::GetText() -ceq $expected){
    if($formats.Count -eq 0){[System.Windows.Forms.Clipboard]::Clear()}
    else{[System.Windows.Forms.Clipboard]::SetDataObject($snapshot,$true)}
    $restored=$true
  }
}
if(-not $restored){throw 'Clipboard changed externally; it was preserved instead of overwritten'}
@{passed=$matched;restored=$restored} | ConvertTo-Json -Compress
