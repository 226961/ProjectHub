param(
  [Parameter(Mandatory=$true)][string]$Executable,
  [Parameter(Mandatory=$true)][string]$DataDirectory,
  [Parameter(Mandatory=$true)][string]$TitlePrefix,
  [ValidateSet('inspect','cancel','choose','confirm')][string]$Action='inspect',
  [string]$Selection=''
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$OutputEncoding=[Console]::OutputEncoding
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root=[System.Windows.Automation.AutomationElement]::RootElement
$deadline=[DateTime]::UtcNow.AddSeconds(15)
$dialog=$null
$windows=@()
while([DateTime]::UtcNow -lt $deadline) {
  $processes=@(Get-CimInstance Win32_Process -Filter "name='ProjectHubTauri.exe'" | Where-Object {$_.ExecutablePath -eq $Executable -and $_.CommandLine -like "*$DataDirectory*"})
  if($processes.Count -eq 1) {
    $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,[int]$processes[0].ProcessId)
    $windows=$root.FindAll([System.Windows.Automation.TreeScope]::Children,$condition)
    # Owned file/message dialogs can be descendants of the main UIA window.
    # Search only this verified application's windows, never the whole desktop.
    $windowCondition=[System.Windows.Automation.AndCondition]::new($condition,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Window))
    foreach($window in $windows) {
      if($window.Current.Name.StartsWith($TitlePrefix,[StringComparison]::Ordinal)){$dialog=$window;break}
      if($window.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window){continue}
      $children=$window.FindAll([System.Windows.Automation.TreeScope]::Descendants,$windowCondition)
      foreach($child in $children){if($child.Current.Name.StartsWith($TitlePrefix,[StringComparison]::Ordinal)){$dialog=$child;break}}
      if($dialog){break}
    }
  }
  if($dialog){break};Start-Sleep -Milliseconds 100
}
if(-not $dialog){
  $observed=@()
  foreach($window in $windows){
    $observed+=@{title=$window.Current.Name;type=$window.Current.ControlType.ProgrammaticName;pid=$window.Current.ProcessId}
    $nested=$window.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Window))
    foreach($child in $nested){$observed+=@{nestedTitle=$child.Current.Name;pid=$child.Current.ProcessId}}
  }
  throw "Expected native dialog was not found: $TitlePrefix; processes=$($processes.Count); windows=$($observed|ConvertTo-Json -Compress)"
}
$nodes=$dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
$items=@();foreach($node in $nodes){$current=$node.Current;if(-not $current.IsOffscreen){$items+=@{name=$current.Name;id=$current.AutomationId;type=$current.ControlType.ProgrammaticName;enabled=$current.IsEnabled}}}
if($Action -eq 'inspect'){@{title=$dialog.Current.Name;controls=$items} | ConvertTo-Json -Depth 5;exit 0}
function Invoke-Button([string[]]$Names,[string[]]$Ids=@()) {
  foreach($node in $nodes){$x=$node.Current;if($x.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $x.IsEnabled -and (-not $x.IsOffscreen) -and (($Names -contains $x.Name) -or ($Ids -contains $x.AutomationId))){$pattern=$node.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$pattern.Invoke();return}}
  throw "Expected dialog button not found: $($Names -join ',')"
}
if($Action -eq 'cancel'){Invoke-Button @('取消','取消(C)','Cancel') @('2')}
elseif($Action -eq 'confirm'){Invoke-Button @('确定','确定(O)','OK') @('1')}
elseif($Action -eq 'choose'){
  $workspace=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
  $allowed=Join-Path $workspace 'artifacts\tmp\tauri'
  $path=[IO.Path]::GetFullPath($Selection)
  if($path.StartsWith('\\?\')){$path=$path.Substring(4)}
  if(-not $path.StartsWith($allowed+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Native test selection must remain inside the isolated Tauri test directory'}
  $field=$null
  foreach($node in $nodes){$x=$node.Current;$filenamePane=$x.ControlType -eq [System.Windows.Automation.ControlType]::Pane -and $x.AutomationId -eq '1001' -and $x.Name -match '\.(json|md)$';if($x.IsEnabled -and (-not $x.IsOffscreen) -and (($x.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and ($x.AutomationId -eq '1152' -or $x.Name -like '文件名*' -or $x.Name -like '文件夹*' -or $x.Name -like 'File name*' -or $x.Name -like 'Folder*')) -or $filenamePane)){$field=$node;break}}
  if(-not $field){throw "Native selection edit not found. Discovered: $($items|ConvertTo-Json -Depth 3 -Compress)"}
  $field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($path)
  Invoke-Button @('选择文件夹','选择文件夹(S)','Select Folder','保存','保存(S)','Save','打开','打开(O)','Open') @('1')
}
@{title=$TitlePrefix;action=$Action;passed=$true} | ConvertTo-Json -Compress
