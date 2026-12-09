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
# 原生窗口标题和按钮会分阶段出现；启动后给 WebView/Win32 对话框留出时间。
$deadline=[DateTime]::UtcNow.AddSeconds(30)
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
Start-Sleep -Milliseconds 1000
$nodes=$dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
$items=@();foreach($node in $nodes){$current=$node.Current;if(-not $current.IsOffscreen){$items+=@{name=$current.Name;id=$current.AutomationId;type=$current.ControlType.ProgrammaticName;enabled=$current.IsEnabled}}}
if($Action -eq 'inspect'){@{title=$dialog.Current.Name;controls=$items} | ConvertTo-Json -Depth 5;exit 0}
# 对话框标题可能先于可操作控件出现；每次重新取控件树，限定等待时间，避免把暂态 Pane 误判为按钮。
function Invoke-Button([string[]]$Names,[string[]]$Ids=@()) {
  $deadline=[DateTime]::UtcNow.AddSeconds(30)
  while([DateTime]::UtcNow -lt $deadline) {
    $nodes=$dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
    foreach($node in $nodes){$x=$node.Current;if($x.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $x.IsEnabled -and (-not $x.IsOffscreen) -and (($Names -contains $x.Name) -or ($Ids -contains $x.AutomationId))){$pattern=$null;if($node.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){$pattern.Invoke();return}}}
    Start-Sleep -Milliseconds 100
  }
  throw "Expected dialog button not found within 30 seconds: $($Names -join ',')"
}
if($Action -eq 'cancel'){Invoke-Button @('取消','取消(C)','Cancel') @('2')}
elseif($Action -eq 'confirm'){Invoke-Button @('确定','确定(O)','OK') @('1')}
elseif($Action -eq 'choose'){
  $workspace=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
  $allowed=Join-Path $workspace 'artifacts\tmp\tauri'
  $path=[IO.Path]::GetFullPath($Selection)
  if($path.StartsWith('\\?\')){$path=$path.Substring(4)}
  if(-not $path.StartsWith($allowed+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Native test selection must remain inside the isolated Tauri test directory'}
  $fieldPattern=$null
  $deadline=[DateTime]::UtcNow.AddSeconds(10)
  while(-not $fieldPattern -and [DateTime]::UtcNow -lt $deadline) {
    $nodes=$dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
    foreach($node in $nodes){$x=$node.Current;$filenamePane=$x.ControlType -eq [System.Windows.Automation.ControlType]::Pane -and $x.AutomationId -eq '1001' -and $x.Name -match '\.(json|md)$';if($x.IsEnabled -and (-not $x.IsOffscreen) -and (($x.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and ($x.AutomationId -eq '1152' -or $x.Name -like '文件名*' -or $x.Name -like '文件夹*' -or $x.Name -like 'File name*' -or $x.Name -like 'Folder*')) -or $filenamePane)){if($node.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$fieldPattern)){break}}}
    if(-not $fieldPattern){Start-Sleep -Milliseconds 100}
  }
  if(-not $fieldPattern){throw "Native selection edit not available within 10 seconds. Discovered: $($items|ConvertTo-Json -Depth 3 -Compress)"}
  $fieldPattern.SetValue($path)
  Invoke-Button @('选择文件夹','选择文件夹(S)','Select Folder','保存','保存(S)','Save','打开','打开(O)','Open') @('1')
}
@{title=$TitlePrefix;action=$Action;passed=$true} | ConvertTo-Json -Compress
