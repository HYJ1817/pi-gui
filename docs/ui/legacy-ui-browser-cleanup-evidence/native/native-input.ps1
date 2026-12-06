param([int]$OwnerPid)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class NativeP2 {
 [StructLayout(LayoutKind.Sequential)] public struct POINT {public int x; public int y;}
 [StructLayout(LayoutKind.Sequential)] public struct RECT {public int left;public int top;public int right;public int bottom;}
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,ref RECT r);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,ref RECT r);
 [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int hgt,bool repaint);
 public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc proc,IntPtr lParam);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
 public static IntPtr FindWindowForProcess(uint pid) {IntPtr found=IntPtr.Zero;long area=0; EnumWindows((hwnd,lparam)=>{uint wp;GetWindowThreadProcessId(hwnd,out wp);RECT r=new RECT();if(wp==pid&&IsWindowVisible(hwnd)&&GetWindowRect(hwnd,ref r)){long a=(long)(r.right-r.left)*(r.bottom-r.top);if(a>area){area=a;found=hwnd;}}return true;},IntPtr.Zero);return found;}
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd,ref POINT p);
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd,int nCmdShow);
}
"@
[NativeP2]::SetProcessDPIAware() | Out-Null
$taskWindow = [NativeP2]::FindWindowForProcess($OwnerPid)
if($taskWindow -eq [IntPtr]::Zero){$taskWindow = (Get-Process -Id $OwnerPid).MainWindowHandle}
[NativeP2]::ShowWindow($taskWindow,9) | Out-Null
[NativeP2]::SetForegroundWindow($taskWindow) | Out-Null
@{ready=$true;handle=[string]$taskWindow} | ConvertTo-Json -Compress
while($taskLine=[Console]::ReadLine()) {
 try {
  $taskCmd = $taskLine | ConvertFrom-Json
  $taskWindow = [NativeP2]::FindWindowForProcess($OwnerPid)
  if($taskCmd.action -eq 'quit'){break}
  if($taskCmd.action -eq 'bounds' -or $taskCmd.action -eq 'resize') {
   $taskRect = New-Object NativeP2+RECT
   [NativeP2]::GetWindowRect($taskWindow,[ref]$taskRect) | Out-Null
   if($taskCmd.action -eq 'resize') { [NativeP2]::MoveWindow($taskWindow,30,30,[int]$taskCmd.width,[int]$taskCmd.height,$true) | Out-Null }
   [NativeP2]::GetWindowRect($taskWindow,[ref]$taskRect) | Out-Null
   $taskClient = New-Object NativeP2+RECT
   [NativeP2]::GetClientRect($taskWindow,[ref]$taskClient) | Out-Null
   @{left=$taskRect.left;top=$taskRect.top;width=($taskRect.right-$taskRect.left);height=($taskRect.bottom-$taskRect.top);clientWidth=$taskClient.right;clientHeight=$taskClient.bottom} | ConvertTo-Json -Compress
   continue
  }
  [NativeP2]::SetForegroundWindow($taskWindow) | Out-Null
  $taskPoint = New-Object NativeP2+POINT
  $taskPoint.x=[int]$taskCmd.x; $taskPoint.y=[int]$taskCmd.y
  $taskMapped=[NativeP2]::ClientToScreen($taskWindow,[ref]$taskPoint)
  $taskForeground=[NativeP2]::GetForegroundWindow() -eq $taskWindow
  if($taskMapped -and $taskForeground){
   [NativeP2]::SetCursorPos($taskPoint.x,$taskPoint.y) | Out-Null
   [NativeP2]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
   [NativeP2]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  }
  @{ok=($taskMapped -and $taskForeground);foreground=$taskForeground;x=$taskPoint.x;y=$taskPoint.y} | ConvertTo-Json -Compress
 }catch{@{ok=$false;error='native_input_failed'} | ConvertTo-Json -Compress}
}
