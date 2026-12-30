// Adapted from extensions/pi-gui-process/runner-win.ps1. Keep stdin and stdout
// exclusive to JSONL. Only the guardian can write to the receipt pipe (stderr).
// No data from the caller is interpolated into the static PowerShell script.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnAgentStdio } from './cli.js';

const guardian = String.raw`
$ErrorActionPreference = 'Stop'
try {
  Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1"
  $s = $env:PI_CODEX_JOB | ConvertFrom-Json
  $env:PI_CODEX_JOB = $null
  Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class PiGuiJob {
  [StructLayout(LayoutKind.Sequential)] struct SECURITY { public int length; public IntPtr descriptor; public int inherit; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct STARTUP { public int cb; public string reserved, desktop, title; public int x,y,cx,cy,charsX,charsY,fill,flags; public short show,reserved2; public IntPtr data2,input,output,error; }
  [StructLayout(LayoutKind.Sequential)] struct STARTUPEX { public STARTUP startup; public IntPtr attributes; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS { public IntPtr process,thread; public uint pid,tid; }
  [StructLayout(LayoutKind.Sequential)] struct BASICLIMIT { public long processTime,jobTime; public uint flags; public UIntPtr min,max; public uint activeLimit; public UIntPtr affinity; public uint priority,scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct IOCOUNTERS { public ulong readOps,writeOps,otherOps,readBytes,writeBytes,otherBytes; }
  [StructLayout(LayoutKind.Sequential)] struct EXTENDEDLIMIT { public BASICLIMIT basic; public IOCOUNTERS io; public UIntPtr processMemory,jobMemory,peakProcess,peakJob; }
  [StructLayout(LayoutKind.Sequential)] struct ACCOUNTING { public long user,kernel,periodUser,periodKernel; public uint faults,total,active,terminated; }
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security,string name);
  [DllImport("kernel32",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int type,ref EXTENDEDLIMIT info,uint size);
  [DllImport("kernel32",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int type,out ACCOUNTING info,uint size,IntPtr length);
  [DllImport("kernel32",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
  [DllImport("kernel32",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder command,IntPtr pSecurity,IntPtr tSecurity,bool inherit,uint flags,IntPtr env,string cwd,ref STARTUPEX startup,out PROCESS info);
  [DllImport("kernel32",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
  [DllImport("kernel32",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
  [DllImport("kernel32")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32",SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFile(string file,uint access,uint share,ref SECURITY security,uint mode,uint flags,IntPtr template);
  [DllImport("kernel32")] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
  [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr process,uint code);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32",SetLastError=true)] static extern IntPtr GetStdHandle(int type);
  static void Check(bool value) { if(!value)throw new Exception("native_failure"); }
  static string Quote(string arg) {
    var b=new StringBuilder("\""); int slashes=0;
    foreach(char c in arg) { if(c=='\\'){slashes++;continue;} if(c=='\"')b.Append('\\',slashes*2+1);else b.Append('\\',slashes);b.Append(c);slashes=0; }
    b.Append('\\',slashes*2);return b.Append('"').ToString();
  }
  public static void Run(string command,string[] args,string cwd,string[] entries,string nonce) {
    IntPtr job=IntPtr.Zero,nul=IntPtr.Zero,env=IntPtr.Zero,list=IntPtr.Zero,handles=IntPtr.Zero;
    PROCESS process=new PROCESS();bool assigned=false;bool initialized=false;
    try {
      job=CreateJobObject(IntPtr.Zero,null);Check(job!=IntPtr.Zero);
      var limits=new EXTENDEDLIMIT();limits.basic.flags=0x2000; // KILL_ON_JOB_CLOSE
      Check(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(limits)));
      var security=new SECURITY {length=Marshal.SizeOf(typeof(SECURITY)),inherit=1};
      var input=GetStdHandle(-10);var output=GetStdHandle(-11);
      Check(SetHandleInformation(input,1,1)); Check(SetHandleInformation(output,1,1));
      nul=CreateFile("NUL",0x40000000,3,ref security,3,0,IntPtr.Zero);Check(nul!=new IntPtr(-1));
      IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);list=Marshal.AllocHGlobal(size);
      Check(InitializeProcThreadAttributeList(list,1,0,ref size));initialized=true;
      handles=Marshal.AllocHGlobal(IntPtr.Size*3);Marshal.WriteIntPtr(handles,0,input);Marshal.WriteIntPtr(handles,IntPtr.Size,output);Marshal.WriteIntPtr(handles,IntPtr.Size*2,nul);
      Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x20002),handles,new IntPtr(IntPtr.Size*3),IntPtr.Zero,IntPtr.Zero));
      var startup=new STARTUPEX();startup.startup.cb=Marshal.SizeOf(typeof(STARTUPEX));startup.startup.flags=0x100;startup.startup.input=input;startup.startup.output=output;startup.startup.error=nul;startup.attributes=list;
      var cmd=new StringBuilder(Quote(command));foreach(var arg in args)cmd.Append(" ").Append(Quote(arg));
      Array.Sort(entries,StringComparer.OrdinalIgnoreCase);env=Marshal.StringToHGlobalUni(String.Join("\0",entries)+"\0\0");
      // Suspended -> assigned -> resumed: no child can escape before ownership exists.
      Check(CreateProcess(command,cmd,IntPtr.Zero,IntPtr.Zero,true,0x08080404,env,cwd,ref startup,out process));
      Check(AssignProcessToJobObject(job,process.process));assigned=true;
      Check(ResumeThread(process.thread)!=0xffffffff);
      Check(WaitForSingleObject(process.process,0xffffffff)==0);
      uint code; Check(GetExitCodeProcess(process.process,out code));
      Check(TerminateJobObject(job,0));
      for(int pass=0;pass<120;pass++) {
        ACCOUNTING a;
        Check(QueryInformationJobObject(job,1,out a,(uint)Marshal.SizeOf(typeof(ACCOUNTING)),IntPtr.Zero));
        if(a.active==0 && a.total>0) {
          Console.Error.WriteLine(nonce+":"+code+":"+a.total+":0");
          Console.Error.Flush(); return;
        }
        System.Threading.Thread.Sleep(25);
      }
      throw new Exception("cleanup_unknown");
    } finally {
      if(process.process!=IntPtr.Zero&&!assigned)TerminateProcess(process.process,1);
      if(job!=IntPtr.Zero)CloseHandle(job);
      if(process.thread!=IntPtr.Zero)CloseHandle(process.thread);if(process.process!=IntPtr.Zero)CloseHandle(process.process);
      if(nul!=IntPtr.Zero&&nul!=new IntPtr(-1))CloseHandle(nul);
      if(list!=IntPtr.Zero){if(initialized)DeleteProcThreadAttributeList(list);Marshal.FreeHGlobal(list);}if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);if(env!=IntPtr.Zero)Marshal.FreeHGlobal(env);
    }
  }
}
"@
  [PiGuiJob]::Run($s.executable,[string[]]$s.args,$s.cwd,[string[]]$s.entries,$s.nonce)
  exit 0
} catch { exit 1 }
`;

const proofs = new WeakMap();
export function jobProof(child) { return proofs.get(child); }

export function launchCodexJob({ executable, args, cwd, env }) {
  const nonce = randomUUID();
  const system = path.join(process.env.SystemRoot, 'System32');
  const entries = Object.entries(env).map(([key, value]) => key + '=' + value);
  const child = spawnAgentStdio({
    executable: path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-Command', guardian],
    cwd: system,
    env: { ...env, WINDIR: process.env.SystemRoot, PATH: system,
      PI_CODEX_JOB: JSON.stringify({ executable, args, cwd, entries, nonce }) },
  });
  let receipt = '';
  child.stderr.on('data', bytes => {
    if (receipt.length < 120) receipt += bytes.toString('ascii');
  });
  child.once('close', (code, signal) => {
    const match = /^([a-f0-9-]+):(\d{1,10}):([1-9]\d{0,9}):0\r?\n$/.exec(receipt);
    if (code === 0 && !signal && match?.[1] === nonce) {
      proofs.set(child, Object.freeze({ method: 'windows_job', nativeExitCode: Number(match[2]),
        totalProcesses: Number(match[3]), activeProcesses: 0 }));
    }
  });
  return child;
}
