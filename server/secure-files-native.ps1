$ErrorActionPreference = 'Stop'
if ([Console]::InputEncoding.CodePage -ne 65001) { [Console]::InputEncoding = [Text.UTF8Encoding]::new($false) }
if ([Console]::OutputEncoding.CodePage -ne 65001) { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) }

# The only pathname open is the fixed local volume anchor. That anchor is not a
# project-owned mutable component, so it permits WRITE sharing but not DELETE
# sharing. Every component after it is opened relative to a held directory
# handle, without following reparse points; project-owned ancestors deny WRITE
# and DELETE sharing through the writer. Publication uses TxF plus fresh object
# witnesses and post-commit verification. TxF supplies isolation and rollback;
# it is not, by itself, proof that the final writer remained bound to the
# authorized object.
# Resolve the built-in compiler cmdlet from the same fixed system module used
# by the private guardian; ambient module discovery is not part of this helper.
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1"
Add-Type -ReferencedAssemblies System.Web.Extensions -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Collections;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

public sealed class SecureFilesFailure : Exception {
  public string Code, Stage; public uint Status;
  public SecureFilesFailure(string code,string stage,uint status=0) : base(code) { Code=code; Stage=stage; Status=status; }
}

public sealed class SecureFilesNative : IDisposable {
  [StructLayout(LayoutKind.Sequential)] struct FT { public uint Lo,Hi; }
  [StructLayout(LayoutKind.Sequential)] struct BI { public uint Attr; public FT Creation,Access,Write; public uint Volume,SizeHi,SizeLo,Links,IdHi,IdLo; }
  [StructLayout(LayoutKind.Sequential)] struct US { public ushort Length,MaximumLength; public IntPtr Buffer; }
  [StructLayout(LayoutKind.Sequential)] struct OA { public uint Length; public IntPtr RootDirectory,ObjectName; public uint Attributes; public IntPtr SecurityDescriptor,SecurityQualityOfService; }
  [StructLayout(LayoutKind.Sequential)] struct IOSB { public IntPtr Status; public UIntPtr Information; }
  [DllImport("ntdll.dll")] static extern int NtCreateFile(out SafeFileHandle file,uint access,ref OA attrs,out IOSB iosb,IntPtr allocation,uint attr,uint share,uint disposition,uint options,IntPtr ea,uint ealen);
  [DllImport("ntdll.dll")] static extern int NtSetInformationFile(SafeFileHandle file,out IOSB iosb,IntPtr info,uint length,int type);
  [DllImport("ntdll.dll")] static extern int NtQueryDirectoryFile(SafeFileHandle file,IntPtr evt,IntPtr apc,IntPtr context,out IOSB iosb,IntPtr info,uint length,int type,[MarshalAs(UnmanagedType.U1)] bool single,IntPtr name,[MarshalAs(UnmanagedType.U1)] bool restart);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFileW(string p,uint a,uint share,IntPtr sec,uint disp,uint flags,IntPtr template);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out BI info);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint GetFileType(SafeFileHandle h);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint QueryDosDeviceW(string device,StringBuilder target,int length);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern uint GetDriveTypeW(string root);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetVolumeInformationByHandleW(SafeFileHandle h,StringBuilder label,uint length,out uint serial,out uint max,out uint flags,StringBuilder fs,uint fslen);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(SafeFileHandle h,byte[] bytes,uint count,out uint done,IntPtr ov);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(SafeFileHandle h,byte[] bytes,uint count,out uint done,IntPtr ov);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool FlushFileBuffers(SafeFileHandle h);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFilePointerEx(SafeFileHandle h,long distance,out long position,uint method);
  [DllImport("ktmw32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateTransaction(IntPtr security,IntPtr options,uint isolation,uint isolationFlags,uint reserved,uint timeout,string description);
  [DllImport("ktmw32.dll",SetLastError=true)] static extern bool CommitTransaction(IntPtr transaction);
  [DllImport("ktmw32.dll",SetLastError=true)] static extern bool RollbackTransaction(IntPtr transaction);
  [DllImport("ntdll.dll")] static extern IntPtr RtlGetCurrentTransaction();
  [DllImport("ntdll.dll")][return:MarshalAs(UnmanagedType.U1)] static extern bool RtlSetCurrentTransaction(IntPtr transaction);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
  const uint RA=0x80, SYNC=0x100000, DELETE=0x10000, READ=1, WRITE=2, ADD_FILE=2, ADD_DIR=4;
  const uint BASE_DIR=RA|SYNC|1, OPEN=1, CREATE=2, DIR=0x10, REPARSE=0x400;
  const int LIMIT=8388608;
  const int JSON_LIMIT=16777216, METADATA_LIMIT=4194304;
  const int CONTAINER_LIMIT=32768, TOKEN_LIMIT=262144, DEPTH_LIMIT=64;
  long readBytes,encodedReadBytes,metadataBytes,logicalMetadataBytes,scopeReferenceBytes;
  bool published;
  readonly Dictionary<string,SafeFileHandle> dirs=new Dictionary<string,SafeFileHandle>(StringComparer.OrdinalIgnoreCase);
  readonly Dictionary<string,uint> extra=new Dictionary<string,uint>(StringComparer.OrdinalIgnoreCase);
  readonly List<SafeFileHandle> held=new List<SafeFileHandle>();
  readonly List<Scope> authorized=new List<Scope>();
  readonly Dictionary<string,object> request;
  readonly List<object> wireScopes;
  readonly List<int> wireScopeBytes=new List<int>();
  readonly Dictionary<Scope,Dictionary<string,int>> wireScopeIndices=new Dictionary<Scope,Dictionary<string,int>>();
  readonly JavaScriptSerializer metadataJson=new JavaScriptSerializer{MaxJsonLength=METADATA_LIMIT,RecursionLimit=64};
  sealed class Scope { public string Full; public SafeFileHandle Handle; public List<object> Chain; public List<SafeFileHandle> ChainHandles; public Dictionary<string,object> Root; }
  sealed class ObjectRef { public Scope Scope; public string Path,Name; public SafeFileHandle Handle,Parent; public List<object> Parents; public List<SafeFileHandle> ParentHandles; public Dictionary<string,object> Target; }
  sealed class MutationCheck { public ObjectRef Target; public string Operation,Hash,ExpectedIdentity; public long Size; public bool Existed; }
  sealed class ReadResult { public string Metadata; public byte[] Raw; }
  sealed class MetadataList : List<object> {
    readonly SecureFilesNative owner;
    public MetadataList(SecureFilesNative operation){owner=operation;}
    public new void Add(object entry){owner.CountMetadata(entry);base.Add(entry);}
  }
  SecureFilesNative(Dictionary<string,object> value,bool compact=false) { request=value;if(compact)wireScopes=new List<object>(); }
  static void Refuse(string code,string stage,uint status=0) { throw new SecureFilesFailure(code,stage,status); }
  static Dictionary<string,object> Obj(object o) { return o as Dictionary<string,object>; }
  static object Get(Dictionary<string,object> o,string k) { object x; return o!=null && o.TryGetValue(k,out x)?x:null; }
  static string Text(object o) { return o==null?null:Convert.ToString(o,System.Globalization.CultureInfo.InvariantCulture); }
  static string Str(Dictionary<string,object> o,string k) { return Text(Get(o,k)); }
  static long Num(Dictionary<string,object> o,string k,long fallback=0) { object x=Get(o,k); return x==null?fallback:Convert.ToInt64(x); }
  static List<object> Array(object o) { var a=o as object[]; if(a!=null)return new List<object>(a); var b=o as ArrayList; if(b!=null)return new List<object>(b.ToArray()); return null; }
  static bool IsMissing(int status) { return unchecked((uint)status)==0xc0000034 || unchecked((uint)status)==0xc000003a; }
  static void Status(int status,string stage) { if(status<0)Refuse(IsMissing(status)?"secure_files_not_found":"secure_files_refused",stage,unchecked((uint)status)); }
  static void Win(bool ok,string stage) { if(!ok)Refuse("secure_files_refused",stage,unchecked((uint)Marshal.GetLastWin32Error())); }
  static string Component(string value) {
    if(String.IsNullOrEmpty(value)||value=="."||value==".."||value.Length>255||value.EndsWith(".")||value.EndsWith(" "))Refuse("secure_files_path_invalid","component");
    foreach(char c in value)if(c<32||c==127||"\\/:*?\"<>|".IndexOf(c)>=0)Refuse("secure_files_path_invalid","component");
    string stem=value.Split('.')[0].ToUpperInvariant();
    if(stem=="CON"||stem=="PRN"||stem=="AUX"||stem=="NUL"||(stem.Length==4&&(stem.StartsWith("COM")||stem.StartsWith("LPT"))&&stem[3]>='1'&&stem[3]<='9'))Refuse("secure_files_path_invalid","device");
    return value;
  }
  static string[] Relative(string value,bool root=false) {
    if(root&&(value=="."||value==""))return new string[0];
    if(value==null||value.Length>4096)Refuse("secure_files_path_invalid","relative");
    string[] parts=value.Replace('\\','/').Split('/'); foreach(string p in parts)Component(p); return parts;
  }
  static string Root(string value) {
    if(value==null||value.Length<3||!Char.IsLetter(value[0])||value[1]!=':'||(value[2]!='\\'&&value[2]!='/'))Refuse("secure_files_root_invalid","root");
    string full=Path.GetFullPath(value).TrimEnd('\\','/'); if(full.Length==2)full+="\\";
    if(full.Length>3)foreach(string p in full.Substring(3).Split('\\'))Component(p);
    return full;
  }
  static string Join(string r,string[] p,int count) { string at=r;for(int n=0;n<count;n++)at=Path.Combine(at,p[n]);return at; }
  static bool SameRoot(string a,string b) { return String.Equals(Root(a),Root(b),StringComparison.OrdinalIgnoreCase); }
  void Plan(string r,string relative,bool everyParent) {
    string[] p=Relative(relative);int first=everyParent?0:p.Length-1;
    for(int n=first;n<p.Length;n++) { string at=Join(Root(r),p,n);uint prior;extra.TryGetValue(at,out prior);extra[at]=prior|(everyParent?ADD_DIR:ADD_FILE); }
  }
  BI Stat(SafeFileHandle handle,bool? directory=null,string stage="stat") {
    BI i; Win(GetFileInformationByHandle(handle,out i),stage);
    if(GetFileType(handle)!=1||(i.Attr&REPARSE)!=0)Refuse("secure_files_type_refused","reparse_or_device");
    bool isdir=(i.Attr&DIR)!=0;
    if(directory.HasValue&&isdir!=directory.Value)Refuse("secure_files_type_refused","object_type");
    if(!isdir&&i.Links!=1)Refuse("secure_files_type_refused","hardlink");return i;
  }
  static string Identity(BI i) { return i.Volume.ToString("x8")+":"+i.IdHi.ToString("x8")+i.IdLo.ToString("x8"); }
  Dictionary<string,object> Info(SafeFileHandle handle,string name,bool includeHash=true) {
    BI i=Stat(handle);bool d=(i.Attr&DIR)!=0;
    var result=new Dictionary<string,object>{{"name",name},{"type",d?"dir":"file"},{"identity",Identity(i)},{"size",((long)i.SizeHi<<32)|i.SizeLo},{"lastWrite",(((ulong)i.Write.Hi<<32)|i.Write.Lo).ToString()},{"links",i.Links}};
    if(!d&&includeHash&&(((long)i.SizeHi<<32)|i.SizeLo)<=LIMIT)result["contentHash"]=ContentHash(handle,((long)i.SizeHi<<32)|i.SizeLo);
    return result;
  }
  string ContentHash(SafeFileHandle handle,long size) {
    if(size<0)Refuse("secure_files_budget","content_hash");
    long old;Win(SetFilePointerEx(handle,0,out old,1),"hash_tell");long ignored;Win(SetFilePointerEx(handle,0,out ignored,0),"hash_seek");
    using(var sha=SHA256.Create()){
      try {
        long left=size;var part=new byte[65536];
        while(left>0){uint done;Win(ReadFile(handle,part,(uint)Math.Min(left,part.Length),out done,IntPtr.Zero),"hash_read");if(done==0)Refuse("secure_files_refused","hash_short");sha.TransformBlock(part,0,(int)done,part,0);left-=done;}
        sha.TransformFinalBlock(new byte[0],0,0);
        return BitConverter.ToString(sha.Hash).Replace("-","").ToLowerInvariant();
      } finally { Win(SetFilePointerEx(handle,old,out ignored,0),"hash_restore"); }
    }
  }
  static string HashBytes(byte[] bytes) { using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant(); }
  SafeFileHandle Child(SafeFileHandle parent,string name,uint access,uint disposition,uint options,bool allowMissing=false) {
    Component(name);IntPtr chars=Marshal.StringToHGlobalUni(name),uni=IntPtr.Zero;
    try {
      var u=new US{Length=(ushort)(name.Length*2),MaximumLength=(ushort)(name.Length*2+2),Buffer=chars};uni=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(US)));Marshal.StructureToPtr(u,uni,false);
      var oa=new OA{Length=(uint)Marshal.SizeOf(typeof(OA)),RootDirectory=parent.DangerousGetHandle(),ObjectName=uni,Attributes=0x40};IOSB iosb;SafeFileHandle result;
      // Deny write and delete sharing for every project-owned component. This
      // blocks data writers and rename/delete, but Windows does not count
      // FILE_WRITE_ATTRIBUTES as write sharing; an empty directory can still be
      // converted to a reparse point. Final writers therefore revalidate every
      // held ancestor immediately before create/copy/delete instead of treating
      // share denial itself as reparse prevention.
      int status=NtCreateFile(out result,access|RA|SYNC,ref oa,out iosb,IntPtr.Zero,0,1,disposition,0x00200020|options,IntPtr.Zero,0);
      if(status<0) { if(result!=null)result.Dispose();if(allowMissing&&IsMissing(status))return null;Status(status,"relative_open"); }
      held.Add(result);Stat(result);return result;
    } finally { if(uni!=IntPtr.Zero)Marshal.FreeHGlobal(uni);Marshal.FreeHGlobal(chars); }
  }
  SafeFileHandle DirectoryAt(SafeFileHandle parent,string absolute,string name,bool create) {
    SafeFileHandle cached;if(dirs.TryGetValue(absolute,out cached))return cached;
    uint add;extra.TryGetValue(absolute,out add);
    SafeFileHandle h=Child(parent,name,BASE_DIR|add,OPEN,1,create);
    if(h==null){h=Child(parent,name,BASE_DIR|add,CREATE,1);published=true;/* SECURE_FILES_DIRECTORY_AFTER_CREATE */}
    Stat(h,true);dirs.Add(absolute,h);return h;
  }
  Scope OpenRoot(string input) {
    string full=Root(input),drive=full.Substring(0,2).ToUpperInvariant(),anchor=drive+"\\";SafeFileHandle h;
    if(!dirs.TryGetValue(anchor,out h)) {
      var device=new StringBuilder(1024);if(QueryDosDeviceW(drive,device,device.Capacity)==0||!System.Text.RegularExpressions.Regex.IsMatch(device.ToString(),@"^\\Device\\HarddiskVolume[0-9]+$")||GetDriveTypeW(anchor)!=3)Refuse("secure_files_unsupported","volume_mapping");
      uint add;extra.TryGetValue(anchor,out add);h=CreateFileW("\\\\?\\"+anchor,BASE_DIR|add,3,IntPtr.Zero,3,0x02200000,IntPtr.Zero);if(h.IsInvalid){h.Dispose();Win(false,"anchor_open");}held.Add(h);Stat(h,true);
      var fs=new StringBuilder(64);uint serial,max,flags;Win(GetVolumeInformationByHandleW(h,null,0,out serial,out max,out flags,fs,64),"volume_info");if(fs.ToString()!="NTFS")Refuse("secure_files_unsupported","filesystem");dirs.Add(anchor,h);
    }
    var chain=new List<object>{Info(h,anchor)};string at=anchor;
    if(full.Length>3)foreach(string name in full.Substring(3).Split('\\')) {at=Path.Combine(at,name);h=DirectoryAt(h,at,name,false);chain.Add(Info(h,name));}
    var handles=new List<SafeFileHandle>();
    // Rebuild the handle chain while retaining the same directory objects. The
    // cached anchor is already held; every project-owned component is held by
    // DirectoryAt above.
    SafeFileHandle walk=dirs[anchor];handles.Add(walk);string scan=anchor;
    if(full.Length>3)foreach(string name in full.Substring(3).Split('\\')) {scan=Path.Combine(scan,name);walk=dirs[scan];handles.Add(walk);}
    return new Scope{Full=full,Handle=h,Chain=chain,ChainHandles=handles,Root=Obj(chain[chain.Count-1])};
  }
  void RequireAuthorizedRoot(string root) {
    if(authorized.Count==0)return;
    foreach(Scope scope in authorized)if(SameRoot(scope.Full,root))return;
    Refuse("secure_files_authorization_required","root_scope");
  }
  void OpenAuthorizations() {
    object raw=Get(request,"authorizations"); if(raw==null)return;
    List<object> rows=Array(raw); if(rows==null||rows.Count>128)Refuse("secure_files_authorization_invalid","roots");
    foreach(object row in rows) {
      var item=Obj(row); if(item==null||Str(item,"root")==null||Get(item,"witness")==null)Refuse("secure_files_authorization_invalid","root_witness");
      Scope scope=OpenRoot(Str(item,"root")); RootMatch(scope,Get(item,"witness")); authorized.Add(scope);
    }
  }
  ObjectRef Resolve(Scope scope,string relative,uint access,bool missing=false,bool createParents=false,bool createFinalDir=false,bool includeHash=true,bool allowMissingParents=false) {
    string[] p=Relative(relative,true);SafeFileHandle at=scope.Handle;string absolute=scope.Full;var parents=new List<object>();var parentHandles=new List<SafeFileHandle>();
    for(int n=0;n<p.Length-1;n++) {
      absolute=Path.Combine(absolute,p[n]);
      try { at=DirectoryAt(at,absolute,p[n],createParents); }
      catch(SecureFilesFailure failure) {
        if(!allowMissingParents||failure.Code!="secure_files_not_found")throw;
        return new ObjectRef{Scope=scope,Path=String.Join("/",p),Name=p[p.Length-1],Parent=at,Parents=parents,ParentHandles=parentHandles,Target=new Dictionary<string,object>{{"name",p[p.Length-1]},{"type","missing"},{"identity",null},{"size",0},{"lastWrite",null},{"links",0}}};
      }
      parents.Add(Info(at,p[n]));parentHandles.Add(at);
    }
    SafeFileHandle target;string name=p.Length==0?Text(Get(scope.Root,"name")):p[p.Length-1];
    if(p.Length==0)target=at;
    else if(createFinalDir||(access&BASE_DIR)==BASE_DIR)target=DirectoryAt(at,Path.Combine(absolute,name),name,createFinalDir);
    else target=Child(at,name,access,OPEN,0,missing);
    var info=target==null?new Dictionary<string,object>{{"name",name},{"type","missing"},{"identity",null},{"size",0},{"lastWrite",null},{"links",0}}:Info(target,name,includeHash);
    return new ObjectRef{Scope=scope,Path=p.Length==0?".":String.Join("/",p),Name=name,Handle=target,Parent=at,Parents=parents,ParentHandles=parentHandles,Target=info};
  }
  void VerifySafeTree(ObjectRef target) {
    foreach(SafeFileHandle handle in target.Scope.ChainHandles)Stat(handle,true,"verify_chain");
    foreach(SafeFileHandle handle in target.ParentHandles)Stat(handle,true,"verify_parents");
    if(target.Parent!=null)Stat(target.Parent,true,"verify_parent");
  }
  Dictionary<string,object> Witness(ObjectRef o) {
    if(wireScopes==null)return new Dictionary<string,object>{{"version",1},{"path",o.Path},{"root",o.Scope.Root},{"rootChain",o.Scope.Chain},{"parents",o.Parents},{"target",o.Target}};
    // Resolve/Info already produced these values. Repeated values share only a
    // message-local wire record; no handle, scope or authorization survives it.
    Dictionary<string,int> indices;if(!wireScopeIndices.TryGetValue(o.Scope,out indices)){indices=new Dictionary<string,int>();wireScopeIndices.Add(o.Scope,indices);}
    string parents=metadataJson.Serialize(o.Parents);int index;
    if(!indices.TryGetValue(parents,out index)){
      if(wireScopes.Count>=1025)Refuse("secure_files_metadata_budget","witness_scopes");
      var scope=new Dictionary<string,object>{{"root",o.Scope.Root},{"rootChain",o.Scope.Chain},{"parents",o.Parents}};
      string encoded=CountMetadata(scope,false);index=wireScopes.Count;wireScopes.Add(scope);wireScopeBytes.Add(Encoding.UTF8.GetByteCount(encoded)-2);indices.Add(parents,index);
    }
    scopeReferenceBytes+=wireScopeBytes[index]-Encoding.UTF8.GetByteCount("\"scopeIndex\":"+index.ToString(System.Globalization.CultureInfo.InvariantCulture));
    return new Dictionary<string,object>{{"version",1},{"path",o.Path},{"scopeIndex",index},{"target",o.Target}};
  }
  string CountMetadata(object value,bool logical=true) {
    string serialized=metadataJson.Serialize(value);
    int bytes=Encoding.UTF8.GetByteCount(serialized)+1;metadataBytes+=bytes;if(logical)logicalMetadataBytes+=bytes;
    if(metadataBytes>METADATA_LIMIT-1024||logicalMetadataBytes+scopeReferenceBytes>METADATA_LIMIT-1024)Refuse("secure_files_metadata_budget","aggregate_metadata");
    return serialized;
  }
  void MatchInfo(Dictionary<string,object> actual,Dictionary<string,object> expected) {
    if(expected==null||Str(actual,"name")!=Str(expected,"name")||Str(actual,"type")!=Str(expected,"type")||Str(actual,"identity")!=Str(expected,"identity"))Refuse("secure_files_stale","identity");
    if(Str(actual,"type")=="file"&&(Num(actual,"size")!=Num(expected,"size")||Str(actual,"lastWrite")!=Str(expected,"lastWrite")||Num(actual,"links")!=Num(expected,"links")))Refuse("secure_files_stale","file_version");
    object expectedHash=Get(expected,"contentHash"); if(Str(actual,"type")=="file"&&expectedHash!=null&&Str(actual,"contentHash")!=Text(expectedHash))Refuse("secure_files_stale","content_hash");
  }
  void MatchList(List<object> actual,object expected) {var list=Array(expected);if(list==null||list.Count!=actual.Count)Refuse("secure_files_stale","chain");for(int n=0;n<actual.Count;n++)MatchInfo(Obj(actual[n]),Obj(list[n]));}
  void Match(ObjectRef actual,object raw,bool required=false) {
    if(raw==null){if(required)Refuse("secure_files_witness_required","authorization");return;}
    var expected=Obj(raw);if(expected==null||Num(expected,"version")!=1||Str(expected,"path")!=actual.Path)Refuse("secure_files_witness_invalid","authorization");
    MatchInfo(actual.Scope.Root,Obj(Get(expected,"root")));MatchList(actual.Scope.Chain,Get(expected,"rootChain"));MatchList(actual.Parents,Get(expected,"parents"));MatchInfo(actual.Target,Obj(Get(expected,"target")));
  }
  void RootMatch(Scope scope,object raw) {
    if(raw==null)return;var w=Obj(raw);if(w==null||Num(w,"version")!=1)Refuse("secure_files_witness_invalid","root_authorization");
    MatchInfo(scope.Root,Obj(Get(w,"root")));MatchList(scope.Chain,Get(w,"rootChain"));
  }
  byte[] Bytes(ObjectRef o,long max,long offset) {
    if(o.Handle==null)Refuse("secure_files_not_found","read");Stat(o.Handle,false);
    if(max<0||max>LIMIT||offset< -1)Refuse("secure_files_budget","read");long size=Num(o.Target,"size"),start=offset<0?Math.Max(0,size-max):Math.Min(size,offset);long position;
    Win(SetFilePointerEx(o.Handle,start,out position,0),"seek");var bytes=new byte[(int)Math.Min(max,size-start)];int count=0;
    while(count<bytes.Length){var tail=new byte[bytes.Length-count];uint done;Win(ReadFile(o.Handle,tail,(uint)tail.Length,out done,IntPtr.Zero),"read");if(done==0)break;Buffer.BlockCopy(tail,0,bytes,count,(int)done);count+=(int)done;}
    if(count!=bytes.Length)System.Array.Resize(ref bytes,count);return bytes;
  }
  void Disposition(SafeFileHandle h) {IntPtr b=Marshal.AllocHGlobal(1);try{Marshal.WriteByte(b,1);IOSB iosb;Status(NtSetInformationFile(h,out iosb,b,1,13),"delete");}finally{Marshal.FreeHGlobal(b);}}
  SafeFileHandle ChildTx(SafeFileHandle parent,string name,uint access) {
    Component(name);IntPtr chars=Marshal.StringToHGlobalUni(name),uni=IntPtr.Zero;
    try {
      var u=new US{Length=(ushort)(name.Length*2),MaximumLength=(ushort)(name.Length*2+2),Buffer=chars};uni=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(US)));Marshal.StructureToPtr(u,uni,false);
      var oa=new OA{Length=(uint)Marshal.SizeOf(typeof(OA)),RootDirectory=parent.DangerousGetHandle(),ObjectName=uni,Attributes=0x40};IOSB iosb;SafeFileHandle result;
      int status=NtCreateFile(out result,access|RA|SYNC,ref oa,out iosb,IntPtr.Zero,0,3,OPEN,0x00200060,IntPtr.Zero,0);
      if(status<0){if(result!=null)result.Dispose();Refuse("secure_files_replace_unsupported","transaction_open",unchecked((uint)status));}
      held.Add(result);Stat(result,false);return result;
    } finally {if(uni!=IntPtr.Zero)Marshal.FreeHGlobal(uni);Marshal.FreeHGlobal(chars);}
  }
  SafeFileHandle ChildTxCreate(SafeFileHandle parent,string name,uint access) {
    Component(name);IntPtr chars=Marshal.StringToHGlobalUni(name),uni=IntPtr.Zero;
    try {
      var u=new US{Length=(ushort)(name.Length*2),MaximumLength=(ushort)(name.Length*2+2),Buffer=chars};uni=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(US)));Marshal.StructureToPtr(u,uni,false);
      var oa=new OA{Length=(uint)Marshal.SizeOf(typeof(OA)),RootDirectory=parent.DangerousGetHandle(),ObjectName=uni,Attributes=0x40};IOSB iosb;SafeFileHandle result;
      int status=NtCreateFile(out result,access|RA|SYNC,ref oa,out iosb,IntPtr.Zero,0,3,CREATE,0x00200060,IntPtr.Zero,0);
      if(status<0){if(result!=null)result.Dispose();Refuse("secure_files_replace_unsupported","transaction_create_file",unchecked((uint)status));}
      held.Add(result);Stat(result,false);return result;
    } finally {if(uni!=IntPtr.Zero)Marshal.FreeHGlobal(uni);Marshal.FreeHGlobal(chars);}
  }
  SafeFileHandle OpenLock(Scope scope,string relative,object witness) {
    string[] parts=Relative(relative);if(parts.Length<1)Refuse("secure_files_lock_invalid","path");
    string parentPath=parts.Length==1?".":String.Join("/",parts,0,parts.Length-1);var parent=Resolve(scope,parentPath,BASE_DIR);Stat(parent.Handle,true);
    if(witness!=null)RootMatch(scope,witness);
    // CREATE_NEW + share-read only: existing lock, writers, and delete/rename
    // attempts all fail while this handle is held.
    SafeFileHandle lockHandle=Child(parent.Handle,parts[parts.Length-1],WRITE|DELETE,CREATE,0x1000);
    return lockHandle;
  }
  void WriteTxFile(SafeFileHandle file,byte[] bytes) {
    if(bytes==null||bytes.Length>LIMIT)Refuse("secure_files_budget","mutate_write");
    uint done;if(bytes.Length>0){Win(WriteFile(file,bytes,(uint)bytes.Length,out done,IntPtr.Zero),"mutate_write");if(done!=bytes.Length)Refuse("secure_files_replace_unsupported","mutate_short_write");}
    IntPtr eof=Marshal.AllocHGlobal(8);try{Marshal.WriteInt64(eof,bytes.Length);IOSB io;Status(NtSetInformationFile(file,out io,eof,8,20),"mutate_eof");}finally{Marshal.FreeHGlobal(eof);}
    Win(FlushFileBuffers(file),"mutate_flush");
  }
  void Transaction(Action action) {
    IntPtr tx=CreateTransaction(IntPtr.Zero,IntPtr.Zero,0,0,0,15000,"pi-gui secure publication");
    if(tx==IntPtr.Zero||tx==new IntPtr(-1))Refuse("secure_files_replace_unsupported","publication_transaction_create",unchecked((uint)Marshal.GetLastWin32Error()));
    IntPtr previous=RtlGetCurrentTransaction();bool ambient=false,committed=false;
    try {
      if(!RtlSetCurrentTransaction(tx)||RtlGetCurrentTransaction()!=tx)Refuse("secure_files_replace_unsupported","publication_transaction_ambient");ambient=true;
      action();
      if(!RtlSetCurrentTransaction(previous)||RtlGetCurrentTransaction()!=previous)Refuse("secure_files_replace_unsupported","publication_transaction_restore");ambient=false;
      if(!CommitTransaction(tx))Refuse("secure_files_replace_unsupported","publication_transaction_commit",unchecked((uint)Marshal.GetLastWin32Error()));committed=true;published=true;
    } finally {
      if(!committed){try{RollbackTransaction(tx);}catch{}}
      if(ambient){if(!RtlSetCurrentTransaction(previous))Refuse("secure_files_replace_unsupported","publication_transaction_restore");}
      CloseHandle(tx);
    }
  }
  void CreateNew(ObjectRef target,byte[] bytes) {
    Transaction(delegate {
      VerifySafeTree(target);
      using(var file=ChildTxCreate(target.Parent,target.Name,READ|WRITE|DELETE)) {
        WriteTxFile(file,bytes);
        /* SECURE_FILES_NEW_WRITE_BEFORE_COMMIT */
      }
    });
    VerifySafeTree(target);
    target.Handle=Child(target.Parent,target.Name,READ,OPEN,0x40);target.Target=Info(target.Handle,target.Name);
    if(Num(target.Target,"size")!=bytes.Length||Str(target.Target,"contentHash")!=HashBytes(bytes))Refuse("secure_files_stale","create_result");
  }
  void MoveObject(ObjectRef source,ObjectRef parent,string name) {
    /* SECURE_FILES_MOVE_BEFORE_COPY */
    object expected=source.Target;
    // Hash the pinned source immediately before releasing its nontransactional
    // pin. The digest is streamed, so large session files do not lose content
    // binding at the old 8 MiB witness budget. This detects replacement and
    // ordinary write-sharing races; it cannot freeze bytes for a process that
    // already holds a writable mapping, which is outside this mechanism's
    // proven Windows/NTFS qualification.
    string sourceHash=ContentHash(source.Handle,Num(Obj(expected),"size"));source.Handle.Dispose();source.Handle=null;
    Transaction(delegate {
      using(var input=ChildTx(source.Parent,source.Name,READ|DELETE)) {
        MatchInfo(Info(input,source.Name),Obj(expected));
        if(ContentHash(input,Num(Obj(expected),"size"))!=sourceHash)Refuse("secure_files_stale","move_source_hash");
        VerifySafeTree(parent);
        using(var output=ChildTxCreate(parent.Handle,name,READ|WRITE|DELETE|0x100)) {
          long left=Num(Obj(expected),"size");byte[] chunk=new byte[65536];
          while(left>0){uint got,wrote;Win(ReadFile(input,chunk,(uint)Math.Min(left,chunk.Length),out got,IntPtr.Zero),"move_read");if(got==0)Refuse("secure_files_stale","move_short_read");Win(WriteFile(output,chunk,got,out wrote,IntPtr.Zero),"move_write");if(got!=wrote)Refuse("secure_files_refused","move_short_write");left-=got;}
          Win(FlushFileBuffers(output),"move_flush");
          BI times=Stat(input,false);IntPtr basic=Marshal.AllocHGlobal(40);
          try {for(int n=0;n<40;n++)Marshal.WriteByte(basic,n,0);Marshal.WriteInt64(basic,0,unchecked((long)(((ulong)times.Creation.Hi<<32)|times.Creation.Lo)));Marshal.WriteInt64(basic,8,unchecked((long)(((ulong)times.Access.Hi<<32)|times.Access.Lo)));Marshal.WriteInt64(basic,16,unchecked((long)(((ulong)times.Write.Hi<<32)|times.Write.Lo)));IOSB io;Status(NtSetInformationFile(output,out io,basic,40,4),"move_timestamps");}finally{Marshal.FreeHGlobal(basic);}
          /* SECURE_FILES_MOVE_BEFORE_COMMIT */
          Disposition(input);
        }
      }
    });
    VerifySafeTree(parent);
    source.Handle=Child(parent.Handle,name,READ,OPEN,0x40);
    var moved=Info(source.Handle,name);
    if(Str(moved,"type")!="file"||Num(moved,"size")!=Num(Obj(expected),"size")||ContentHash(source.Handle,Num(moved,"size"))!=sourceHash)Refuse("secure_files_stale","move_result");
  }
  void VerifyMutations(List<MutationCheck> published) {
    foreach(MutationCheck item in published) {
      VerifySafeTree(item.Target);
      if(item.Operation=="write") {
        SafeFileHandle handle=Child(item.Target.Parent,item.Target.Name,READ,OPEN,0,false);
        if(handle==null)Refuse("secure_files_stale","mutate_result_missing");
        var actual=Info(handle,item.Target.Name);
        if(Str(actual,"type")!="file"||Num(actual,"size")!=item.Size||ContentHash(handle,item.Size)!=item.Hash)Refuse("secure_files_stale","mutate_result");
        if(item.Existed&&Str(actual,"identity")!=item.ExpectedIdentity)Refuse("secure_files_stale","mutate_result_identity");
      } else {
        SafeFileHandle handle=Child(item.Target.Parent,item.Target.Name,READ,OPEN,0,true);
        if(handle!=null)Refuse("secure_files_stale","mutate_remove_result");
      }
    }
  }
  object Mutate() {
    if(authorized.Count==0)Refuse("secure_files_authorization_required","mutate_scope");
    List<object> items=Array(Get(request,"items"));if(items==null||items.Count<1||items.Count>32)Refuse("secure_files_batch_invalid","mutate_items");
    var scopes=new Dictionary<string,Scope>(StringComparer.OrdinalIgnoreCase);var lockHandles=new List<SafeFileHandle>();
    var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    foreach(object raw in items){var item=Obj(raw);if(item==null||Get(item,"expected")==null)Refuse("secure_files_witness_required","mutate_item");string r=Str(item,"root");RequireAuthorizedRoot(r);string key=Root(r)+"\u0000"+String.Join("/",Relative(Str(item,"path")));if(!seen.Add(key))Refuse("secure_files_batch_invalid","duplicate_target");if(!scopes.ContainsKey(Root(r))){var scope=OpenRoot(r);scopes.Add(Root(r),scope);}}
    foreach(object raw in items){var item=Obj(raw);var scope=scopes[Root(Str(item,"root"))];RootMatch(scope,Get(item,"rootWitness"));}
    string volume=null;foreach(var scope in scopes.Values){string v=Str(scope.Root,"identity").Split(':')[0];if(volume==null)volume=v;else if(!String.Equals(volume,v,StringComparison.OrdinalIgnoreCase))Refuse("secure_files_unsupported","mutate_cross_volume");}
    try {
    object lockRaw=Get(request,"lock");if(lockRaw!=null){var lockObj=Obj(lockRaw);if(lockObj==null||Str(lockObj,"root")==null||Str(lockObj,"path")==null)Refuse("secure_files_lock_invalid","lock");RequireAuthorizedRoot(Str(lockObj,"root"));var ls=scopes.ContainsKey(Root(Str(lockObj,"root")))?scopes[Root(Str(lockObj,"root"))]:OpenRoot(Str(lockObj,"root"));RootMatch(ls,Get(lockObj,"rootWitness"));lockHandles.Add(OpenLock(ls,Str(lockObj,"path"),Get(lockObj,"rootWitness")));}
      // Resolve every mutation target before the transaction becomes ambient.
      // Directory handles opened while TxF is ambient become transaction
      // associated and cannot be reused as post-commit verification witnesses.
      // The prepared nontransactional parent chain is the stable object to
      // revalidate inside the transaction and after commit; the leaf pin itself
      // is released before the transactional writer is opened.
      var prepared=new List<ObjectRef>();
      foreach(object raw in items){var item=Obj(raw);var scope=scopes[Root(Str(item,"root"))];string operation=Str(item,"op"),rel=Str(item,"path");var expected=Obj(Get(item,"expected"));
        bool write=operation=="write", remove=operation=="remove";if(!write&&!remove)Refuse("secure_files_operation_invalid","mutate_item_op");
        var target=Resolve(scope,rel,READ,true,false,false,true);Match(target,expected,true);
        if(target.Handle!=null){
          if(write){long baselineSize=Num(target.Target,"size");target.Target["baselineHash"]=ContentHash(target.Handle,baselineSize);target.Target["baselineSize"]=baselineSize;}
          // The leaf pin denies writes through its original share mode. Release
          // it before TxF opens the writable old view; the transactional open
          // still proves identity, metadata and bytes before mutating them.
          target.Handle.Dispose();target.Handle=null;
        }
        prepared.Add(target);
      }
    IntPtr tx=CreateTransaction(IntPtr.Zero,IntPtr.Zero,0,0,0,15000,"pi-gui secure mutate");if(tx==IntPtr.Zero||tx==new IntPtr(-1))Refuse("secure_files_replace_unsupported","mutate_transaction_create",unchecked((uint)Marshal.GetLastWin32Error()));
    IntPtr previous=RtlGetCurrentTransaction();bool ambient=false,committed=false;
    try {
      // Read-only inputs are separately authorized and pinned for the complete
      // transaction. They must never be rewritten as a surrogate for a check.
      var checks=Array(Get(request,"checks"));if(Get(request,"checks")!=null&&(checks==null||checks.Count>128))Refuse("secure_files_batch_invalid","mutate_checks");
      if(checks!=null)foreach(object raw in checks){var check=Obj(raw);if(check==null||Get(check,"witness")==null)Refuse("secure_files_witness_required","mutate_check");string r=Str(check,"root"),rel=Str(check,"path");RequireAuthorizedRoot(r);string key=Root(r)+"\u0000"+String.Join("/",Relative(rel));if(seen.Contains(key))Refuse("secure_files_batch_invalid","check_is_mutation");var cs=scopes.ContainsKey(Root(r))?scopes[Root(r)]:OpenRoot(r);RootMatch(cs,Get(check,"rootWitness"));var input=Resolve(cs,rel,READ,true);Match(input,Get(check,"witness"),true);if(input.Handle==null)Refuse("secure_files_replace_unsupported","missing_input_cannot_be_pinned");}
      if(!RtlSetCurrentTransaction(tx)||RtlGetCurrentTransaction()!=tx)Refuse("secure_files_replace_unsupported","mutate_transaction_ambient");ambient=true;
      var published=new List<MutationCheck>();
        for(int itemIndex=0;itemIndex<items.Count;itemIndex++){var item=Obj(items[itemIndex]);string operation=Str(item,"op");var expected=Obj(Get(item,"expected"));var target=prepared[itemIndex];
        bool write=operation=="write", remove=operation=="remove";if(!write&&!remove)Refuse("secure_files_operation_invalid","mutate_item_op");
        string baselineHash=null;long baselineSize=0;
          object storedHash=Get(target.Target,"baselineHash"),storedSize=Get(target.Target,"baselineSize");
          if(write&&storedHash!=null){baselineSize=storedSize==null?0:Convert.ToInt64(storedSize);baselineHash=Text(storedHash);}
        VerifySafeTree(target);
        if(write){byte[] bytes=Convert.FromBase64String(Str(item,"bytes"));SafeFileHandle f;if(Str(target.Target,"type")=="missing"){f=ChildTxCreate(target.Parent,target.Name,READ|WRITE|DELETE);}else{if(Get(expected,"target")==null)Refuse("secure_files_witness_required","mutate_target");f=ChildTx(target.Parent,target.Name,READ|WRITE);}
          if(Str(target.Target,"type")=="file"){var actual=Info(f,target.Name);MatchInfo(actual,Obj(Get(expected,"target")));if(ContentHash(f,baselineSize)!=baselineHash)Refuse("secure_files_stale","mutate_source_hash");}
            WriteTxFile(f,bytes);
            f.Dispose();
          published.Add(new MutationCheck{Target=target,Operation="write",Hash=HashBytes(bytes),Size=bytes.Length,Existed=Str(target.Target,"type")=="file",ExpectedIdentity=Str(Obj(Get(expected,"target")),"identity")});
          } else {if(Str(target.Target,"type")!="file")Refuse("secure_files_not_found","mutate_remove");var f=ChildTx(target.Parent,target.Name,READ|DELETE);MatchInfo(Info(f,target.Name),Obj(Get(expected,"target")));Disposition(f);
            f.Dispose();
          published.Add(new MutationCheck{Target=target,Operation="remove",ExpectedIdentity=Str(Obj(Get(expected,"target")),"identity")});
        }
      }
      /* SECURE_FILES_MUTATE_BEFORE_COMMIT */
      if(!RtlSetCurrentTransaction(previous)||RtlGetCurrentTransaction()!=previous)Refuse("secure_files_replace_unsupported","mutate_transaction_restore");ambient=false;
      if(!CommitTransaction(tx))Refuse("secure_files_replace_unsupported","mutate_transaction_commit",unchecked((uint)Marshal.GetLastWin32Error()));committed=true;this.published=true;
      /* SECURE_FILES_MUTATE_AFTER_COMMIT */
      VerifyMutations(published);
      return new Dictionary<string,object>{{"committed",true}};
    } catch(SecureFilesFailure){throw;} catch{Refuse("secure_files_replace_unsupported","mutate_transaction_exception");return null;}
    finally {
      if(!committed){try{RollbackTransaction(tx);}catch{}}
      if(ambient){try{RtlSetCurrentTransaction(previous);}catch{}}
      CloseHandle(tx);
    }
    } finally {foreach(var h in lockHandles){try{Disposition(h);}catch{}h.Dispose();}}
  }
  void ReplaceExisting(ObjectRef target,Dictionary<string,object> expected,byte[] bytes) {
    if(bytes==null||bytes.Length>LIMIT)Refuse("secure_files_budget","write");
    if(Get(Obj(Get(expected,"target")),"contentHash")==null||Get(target.Target,"contentHash")==null)Refuse("secure_files_replace_unsupported","content_hash_budget");
    IntPtr tx=CreateTransaction(IntPtr.Zero,IntPtr.Zero,0,0,0,15000,"pi-gui secure file replace");
    if(tx==IntPtr.Zero||tx==new IntPtr(-1))Refuse("secure_files_replace_unsupported","transaction_create",unchecked((uint)Marshal.GetLastWin32Error()));
    IntPtr previous=IntPtr.Zero;SafeFileHandle txFile=null;bool committed=false,ambient=false;
    try {
      // Release the nontransactional read pin only after all scope checks. The
      // transaction-relative open is reauthorized by file ID, version and digest.
      target.Handle.Dispose();
      VerifySafeTree(target);
      previous=RtlGetCurrentTransaction();
      if(!RtlSetCurrentTransaction(tx)||RtlGetCurrentTransaction()!=tx)Refuse("secure_files_replace_unsupported","transaction_ambient");
      ambient=true;txFile=ChildTx(target.Parent,target.Name,READ|WRITE);
      if(!RtlSetCurrentTransaction(previous)||RtlGetCurrentTransaction()!=previous)Refuse("secure_files_replace_unsupported","transaction_restore");ambient=false;
      // Recheck the complete object witness from the transaction's old view.
      var locked=Info(txFile,target.Name);MatchInfo(locked,Obj(Get(expected,"target")));
      uint done;if(bytes.Length>0){Win(WriteFile(txFile,bytes,(uint)bytes.Length,out done,IntPtr.Zero),"transaction_write");if(done!=bytes.Length)Refuse("secure_files_replace_unsupported","transaction_short_write");}
      IntPtr eof=Marshal.AllocHGlobal(8);try{Marshal.WriteInt64(eof,bytes.Length);IOSB io;Status(NtSetInformationFile(txFile,out io,eof,8,20),"transaction_eof");}finally{Marshal.FreeHGlobal(eof);}
      Win(FlushFileBuffers(txFile),"transaction_flush");
      /* SECURE_FILES_TX_BEFORE_COMMIT */
      if(!CommitTransaction(tx))Refuse("secure_files_replace_unsupported","transaction_commit",unchecked((uint)Marshal.GetLastWin32Error()));
      committed=true;published=true;txFile.Dispose();txFile=null;
      VerifySafeTree(target);
      target.Handle=Child(target.Parent,target.Name,READ,OPEN,0x40);
      var after=Info(target.Handle,target.Name);
      string wanted;using(var sha=SHA256.Create()){wanted=BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();}
      if(Str(after,"identity")!=Str(Obj(Get(expected,"target")),"identity")||Num(after,"size")!=bytes.Length||Str(after,"contentHash")!=wanted)Refuse("secure_files_stale","transaction_result");
    } catch(SecureFilesFailure){throw;}
    catch{Refuse("secure_files_replace_unsupported","transaction_exception");}
    finally {
      if(!committed){try{RollbackTransaction(tx);}catch{}}
      if(ambient){try{if(!RtlSetCurrentTransaction(previous)||RtlGetCurrentTransaction()!=previous)Refuse("secure_files_replace_unsupported","transaction_restore");}catch{}}
      if(txFile!=null)txFile.Dispose();CloseHandle(tx);
    }
  }
  ReadResult ReadOne(Scope s,string relative,object witness,long max,long offset) {
    var o=Resolve(s,relative,READ,false,false,false,false);
    if(max<0||max>LIMIT||offset< -1)Refuse("secure_files_budget","read");
    long size=Num(o.Target,"size"),start=offset<0?Math.Max(0,size-max):Math.Min(size,offset),cost=Math.Min(max,size-start);
    if(readBytes+cost>LIMIT)Refuse("secure_files_batch_budget","read_bytes");
    readBytes+=cost;/* SECURE_FILES_READ_BEFORE_BYTES */var bytes=Bytes(o,max,offset);
    // A complete read hashes the exact returned bytes from this pinned handle.
    // Partial/tail/zero-body proofs still hash the entire original object.
    if(size<=LIMIT)o.Target["contentHash"]=start==0&&bytes.LongLength==size?HashBytes(bytes):ContentHash(o.Handle,size);
    Match(o,witness);
    var result=new Dictionary<string,object>{{"path",o.Path},{"bytesRead",bytes.Length},{"truncated",size>max},{"offset",start},{"witness",Witness(o)}};
    var read=new ReadResult{Metadata=CountMetadata(result),Raw=bytes};
    encodedReadBytes+=4L*((bytes.LongLength+2)/3);return read;
  }
  static string SerializeRead(JavaScriptSerializer json,object value) {
    var read=value as ReadResult;
    if(read!=null) {
      // Only Convert.ToBase64String output enters this JSON string directly.
      // Paths, witnesses and failure rows always use the standard serializer.
      return read.Metadata.Substring(0,read.Metadata.Length-1)+",\"bytes\":\""+Convert.ToBase64String(read.Raw)+"\"}";
    }
    var rows=value as List<object>;
    if(rows==null)return json.Serialize(value);
    var output=new StringBuilder("[");
    for(int n=0;n<rows.Count;n++){if(n>0)output.Append(',');output.Append(SerializeRead(json,rows[n]));}
    return output.Append(']').ToString();
  }
  static string SerializeRawRead(JavaScriptSerializer json,object value,List<byte[]> bodies,ref long offset) {
    var read=value as ReadResult;
    if(read!=null) {
      long start=offset;offset+=read.Raw.LongLength;bodies.Add(read.Raw);
      return read.Metadata.Substring(0,read.Metadata.Length-1)+",\"rawOffset\":"+start.ToString(System.Globalization.CultureInfo.InvariantCulture)+",\"rawLength\":"+read.Raw.Length.ToString(System.Globalization.CultureInfo.InvariantCulture)+"}";
    }
    var rows=value as List<object>;
    if(rows==null)return json.Serialize(value);
    var output=new StringBuilder("[");
    for(int n=0;n<rows.Count;n++){if(n>0)output.Append(',');output.Append(SerializeRawRead(json,rows[n],bodies,ref offset));}
    return output.Append(']').ToString();
  }
  static void EmitRawRead(JavaScriptSerializer json,string id,object value,List<object> scopes) {
    var bodies=new List<byte[]>();long size=0;
    string rows=SerializeRawRead(json,value,bodies,ref size);
    string scopeHeader=scopes==null?"":",\"witnessFormat\":\"scopes-v1\",\"witnessScopes\":"+json.Serialize(scopes);
    string header="{\"version\":1,\"id\":"+json.Serialize(id)+",\"format\":\"raw-v1\",\"rawByteCount\":"+size.ToString(System.Globalization.CultureInfo.InvariantCulture)+",\"response\":{\"ok\":true"+scopeHeader+",\"value\":"+rows+"}}\n";
    var encoded=Encoding.UTF8.GetBytes(header);
    if(size>LIMIT)Refuse("secure_files_batch_budget","read_bytes");
    if(encoded.Length>METADATA_LIMIT)Refuse("secure_files_metadata_budget","response");
    if(encoded.LongLength+size>JSON_LIMIT)Refuse("secure_files_output_budget","response");
    // All identity/byte/budget checks precede publication of the first byte.
    // After a partial stream write no JSON error may be appended as raw data.
    try {
      Console.Out.Flush();var stream=Console.OpenStandardOutput();stream.Write(encoded,0,encoded.Length);
      foreach(var body in bodies)stream.Write(body,0,body.Length);stream.Flush();
    } catch { Environment.Exit(2); }
  }
  object EnsureAuthorizedParents(Scope scope,string relative,Dictionary<string,object> authorization) {
    string prefix=Str(authorization,"path");var missing=Array(Get(authorization,"missingParents"));
    if(prefix==null||missing==null)Refuse("secure_files_authorization_invalid","parent_prefix");
    string[] names=Relative(prefix,true);var full=new List<string>(names);
    foreach(object name in missing)full.Add(Component(Text(name)));
    if(String.Join("/",full.ToArray())!=relative)Refuse("secure_files_authorization_invalid","parent_path");
    var prior=Resolve(scope,prefix,BASE_DIR);Match(prior,Get(authorization,"witness"),true);Stat(prior.Handle,true);
    var created=new List<SafeFileHandle>();var at=prior.Handle;string absolute=Join(scope.Full,names,names.Length);
    foreach(object raw in missing) {
      VerifySafeTree(prior);Stat(prior.Handle,true);foreach(var handle in created)Stat(handle,true);
      string name=Text(raw);absolute=Path.Combine(absolute,name);uint add;extra.TryGetValue(absolute,out add);
      at=Child(at,name,BASE_DIR|add,CREATE,1);published=true;Stat(at,true);dirs.Add(absolute,at);created.Add(at);
    }
    var result=Resolve(scope,relative,BASE_DIR);VerifySafeTree(result);Stat(result.Handle,true);
    return new Dictionary<string,object>{{"witness",Witness(result)}};
  }
  object Execute() {
    string op=Str(request,"op"),root=Str(request,"root"),relative=Str(request,"path");
    if(op=="write")Plan(root,relative,false);if(op=="ensureDir")Plan(root,relative,true);if(op=="move")Plan(Str(request,"destRoot"),Str(request,"destPath"),false);
    if(op=="mutate") {
      var rows=Array(Get(request,"items"));if(rows!=null)foreach(object row in rows){var item=Obj(row);if(item!=null&&Str(item,"op")=="write")Plan(Str(item,"root"),Str(item,"path"),false);}
      var lk=Obj(Get(request,"lock"));if(lk!=null)Plan(Str(lk,"root"),Str(lk,"path"),false);
    }
    OpenAuthorizations();
    if(op=="mutate")return Mutate();
    Scope s=OpenRoot(root);RootMatch(s,Get(request,"rootWitness"));object expected=Get(request,"witness");
    if(op=="capture"){var o=Resolve(s,relative,READ,true,false,false,true,Get(request,"allowMissingParents") is bool&&(bool)Get(request,"allowMissingParents"));Match(o,expected);return Witness(o);}
    if(op=="read")return ReadOne(s,relative,expected,Num(request,"maxBytes"),Num(request,"offset"));
    if(op=="readMany") {var result=new List<object>();var items=Array(Get(request,"items"));if(items==null||items.Count>1024)Refuse("secure_files_batch_invalid","batch");foreach(object item in items){var i=Obj(item);try{result.Add(ReadOne(s,Str(i,"path"),Get(i,"witness"),Num(request,"maxBytes"),Num(request,"offset")));}catch(SecureFilesFailure e){if(e.Code=="secure_files_batch_budget")throw;result.Add(new Dictionary<string,object>{{"path",Str(i,"path")},{"failed",true},{"code",e.Code},{"stage",e.Stage},{"status",e.Status.ToString("x8")}});}}return result;}
    if(op=="list") {
      var o=Resolve(s,relative,BASE_DIR);Stat(o.Handle,true);Match(o,expected);long max=Num(request,"maxEntries");if(max<0||max>100000)Refuse("secure_files_budget","list");var entries=new MetadataList(this);IntPtr b=Marshal.AllocHGlobal(65536);
      try {bool restart=true;while(true){IOSB io;int status=NtQueryDirectoryFile(o.Handle,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,out io,b,65536,1,false,IntPtr.Zero,restart);restart=false;if(unchecked((uint)status)==0x80000006)break;Status(status,"enumerate");int at=0;while(true){int next=Marshal.ReadInt32(b,at),len=Marshal.ReadInt32(b,at+60);if(len<0||len>510||at+64+len>65536)Refuse("secure_files_refused","directory_record");string name=Marshal.PtrToStringUni(IntPtr.Add(b,at+64),len/2);if(name!="."&&name!=".."){if(entries.Count>=max)Refuse("secure_files_budget","list");string child=o.Path=="."?name:o.Path+"/"+name;try{var target=Resolve(s,child,READ,false,false,false,false);entries.Add(new Dictionary<string,object>{{"name",name},{"type",Str(target.Target,"type")},{"identity",Str(target.Target,"identity")},{"size",Num(target.Target,"size")},{"witness",Witness(target)}});}catch(SecureFilesFailure e){if(e.Code!="secure_files_type_refused"&&e.Code!="secure_files_not_found")throw;}}if(next==0)break;at+=next;}}
      }finally{Marshal.FreeHGlobal(b);}return new Dictionary<string,object>{{"entries",entries},{"witness",Witness(o)}};
    }
    if(op=="ensureDir"){var parentAuthorization=Obj(Get(request,"parentAuthorization"));if(parentAuthorization!=null)return EnsureAuthorizedParents(s,relative,parentAuthorization);var o=Resolve(s,relative,BASE_DIR,false,true,true);Match(o,expected);return new Dictionary<string,object>{{"witness",Witness(o)}};}
    if(op=="remove"){var o=Resolve(s,relative,READ|DELETE);Stat(o.Handle,false);Match(o,expected,true);/* SECURE_FILES_REMOVE_BEFORE_DISPOSITION */VerifySafeTree(o);Disposition(o.Handle);published=true;return new Dictionary<string,object>{{"removed",true}};}
    if(op=="move") {
      var source=Resolve(s,relative,READ|DELETE);Stat(source.Handle,false);Match(source,Get(request,"sourceWitness"),true);var destScope=OpenRoot(Str(request,"destRoot"));RootMatch(destScope,Get(request,"destRootWitness"));string[] dp=Relative(Str(request,"destPath"));string parentPath=dp.Length==1?".":String.Join("/",dp,0,dp.Length-1);var parent=Resolve(destScope,parentPath,BASE_DIR);Stat(parent.Handle,true);Match(parent,Get(request,"destParentWitness"),true);
      if(Str(source.Scope.Root,"identity").Split(':')[0]!=Str(destScope.Root,"identity").Split(':')[0])Refuse("secure_files_unsupported","cross_volume_move");
      MoveObject(source,parent,dp[dp.Length-1]);source.Scope=destScope;source.Path=String.Join("/",dp);source.Name=dp[dp.Length-1];source.Parents=new List<object>(parent.Parents);if(parent.Path!=".")source.Parents.Add(parent.Target);source.Target=Info(source.Handle,source.Name);return new Dictionary<string,object>{{"witness",Witness(source)}};
    }
    if(op=="write") {
      var target=Resolve(s,relative,READ,true);object supplied=Get(request,"expected");Match(target,supplied);
      if(Str(target.Target,"type")=="file") { if(supplied==null)Refuse("secure_files_replace_unsupported","authorization"); ReplaceExisting(target,Obj(supplied),Convert.FromBase64String(Str(request,"bytes"))); target.Target=Info(target.Handle,target.Name); return new Dictionary<string,object>{{"witness",Witness(target)}}; }
      if(Str(target.Target,"type")!="missing")Refuse(supplied==null?"secure_files_exists":"secure_files_replace_unsupported","atomic_replace");
      byte[] bytes=Convert.FromBase64String(Str(request,"bytes"));if(bytes.Length>LIMIT)Refuse("secure_files_budget","write");CreateNew(target,bytes);return new Dictionary<string,object>{{"witness",Witness(target)}};
    }
    Refuse("secure_files_operation_invalid","operation");return null;
  }
  public void Dispose(){for(int n=held.Count-1;n>=0;n--)held[n].Dispose();}
  public static string ReadInput() {
    var line=new StringBuilder();int next;
    while((next=Console.In.Read())>=0){if(next==10)return line.ToString();if(line.Length>=JSON_LIMIT)throw new IOException("secure_files_input_too_large");line.Append((char)next);}
    return null;
  }
  // Bound the object graph before JavaScriptSerializer allocates it. A byte
  // limit alone permits millions of empty objects or scalar array elements.
  // Quoted/escaped delimiters are data, including the large Base64 payload.
  static void CheckStructure(string input) {
    int depth=0,containers=0,tokens=0;bool quoted=false,escaped=false;
    for(int at=0;at<input.Length;at++) {
      char c=input[at];
      if(quoted){if(escaped)escaped=false;else if(c=='\\')escaped=true;else if(c=='"')quoted=false;continue;}
      if(c=='"'){quoted=true;tokens++;}
      else if(c=='{'||c=='['){containers++;tokens++;depth++;}
      else if(c=='}'||c==']'){depth--;if(depth<0)Refuse("secure_files_protocol_invalid","request_syntax");}
      else if(c!=','&&c!=':'&&!Char.IsWhiteSpace(c)){
        int start=at;tokens++;while(at+1<input.Length&&",:]} \t\r\n".IndexOf(input[at+1])<0)at++;
        string scalar=input.Substring(start,at-start+1);
        if(scalar!="true"&&scalar!="false"&&scalar!="null"&&!System.Text.RegularExpressions.Regex.IsMatch(scalar,@"\A-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?\z"))Refuse("secure_files_protocol_invalid","request_syntax");
        int next=at+1;while(next<input.Length&&Char.IsWhiteSpace(input[next]))next++;
        if(next<input.Length&&input[next]==':')Refuse("secure_files_protocol_invalid","request_syntax");
      }
      if(containers>CONTAINER_LIMIT||tokens>TOKEN_LIMIT||depth>DEPTH_LIMIT)Refuse("secure_files_metadata_budget","request_structure");
    }
    if(quoted||depth!=0)Refuse("secure_files_protocol_invalid","request_syntax");
  }
  // Our transport emits this fixed header before the request body. Recover
  // its bounded UUID before graph validation so budget refusals retain their
  // correlation id, without parsing an unbounded body to find it.
  static string HeaderId(string input) {
    const string prefix="{\"version\":1,\"id\":\"";
    if(!input.StartsWith(prefix,StringComparison.Ordinal))return null;
    int end=input.IndexOf('"',prefix.Length);
    if(end<0||end-prefix.Length!=36)return null;
    string id=input.Substring(prefix.Length,36);Guid parsed;
    return Guid.TryParseExact(id,"D",out parsed)?id:null;
  }
  static string Failure(JavaScriptSerializer json,SecureFilesFailure failure) {
    return json.Serialize(new Dictionary<string,object>{{"ok",false},{"code",failure.Code},{"stage",failure.Stage},{"status",failure.Status.ToString("x8")}});
  }
  static string Envelope(JavaScriptSerializer json,string id,string response) {
    return id==null?response:"{\"version\":1,\"id\":"+json.Serialize(id)+",\"response\":"+response+"}";
  }
  static object ExpandWitness(object raw,List<object> scopes,int[] sizes,ref long logicalBytes) {
    if(raw==null)return null;var w=Obj(raw);if(w==null||!w.ContainsKey("scopeIndex"))Refuse("secure_files_protocol_invalid","witness_scope_required");
    object index=Get(w,"scopeIndex");
    if(!(index is int)||(int)index<0||(int)index>=scopes.Count)Refuse("secure_files_protocol_invalid","witness_scope_index");
    foreach(string key in w.Keys)if(key!="version"&&key!="path"&&key!="scopeIndex"&&key!="target")Refuse("secure_files_protocol_invalid","witness_scope_conflict");
    logicalBytes+=sizes[(int)index]-Encoding.UTF8.GetByteCount("\"scopeIndex\":"+((int)index).ToString(System.Globalization.CultureInfo.InvariantCulture));
    if(logicalBytes>METADATA_LIMIT)Refuse("secure_files_metadata_budget","expanded_request");
    var scope=Obj(scopes[(int)index]);
    return new Dictionary<string,object>{{"version",Get(w,"version")},{"path",Get(w,"path")},{"root",Get(scope,"root")},{"rootChain",Get(scope,"rootChain")},{"parents",Get(scope,"parents")},{"target",Get(w,"target")}};
  }
  static void ExpandWitnessScopes(Dictionary<string,object> request,object raw,int logicalFrameBytes,JavaScriptSerializer json) {
    var scopes=Array(raw);if(scopes==null||scopes.Count>1025)Refuse("secure_files_protocol_invalid","witness_scopes");
    foreach(object value in scopes){var scope=Obj(value);if(scope==null||Obj(Get(scope,"root"))==null||Array(Get(scope,"rootChain"))==null||Array(Get(scope,"parents"))==null)Refuse("secure_files_protocol_invalid","witness_scope");foreach(string key in scope.Keys)if(key!="root"&&key!="rootChain"&&key!="parents")Refuse("secure_files_protocol_invalid","witness_scope");}
    var sizes=new int[scopes.Count];for(int n=0;n<sizes.Length;n++)sizes[n]=Encoding.UTF8.GetByteCount(json.Serialize(scopes[n]))-2;
    long logicalBytes=logicalFrameBytes;
    request["witness"]=ExpandWitness(Get(request,"witness"),scopes,sizes,ref logicalBytes);request["rootWitness"]=ExpandWitness(Get(request,"rootWitness"),scopes,sizes,ref logicalBytes);
    var items=Array(Get(request,"items"));if(items!=null)foreach(object value in items){var item=Obj(value);if(item==null)Refuse("secure_files_protocol_invalid","witness_item");item["witness"]=ExpandWitness(Get(item,"witness"),scopes,sizes,ref logicalBytes);}
  }
  public static string RunLine(string input) {
    var json=new JavaScriptSerializer{MaxJsonLength=JSON_LIMIT,RecursionLimit=64};string id=HeaderId(input);
    try {
      int inputBytes=Encoding.UTF8.GetByteCount(input);
      if(inputBytes>JSON_LIMIT)Refuse("secure_files_input_too_large","frame");
      CheckStructure(input);
      var frame=Obj(json.DeserializeObject(input));if(frame==null)Refuse("secure_files_request_invalid","frame");
      var nested=Obj(Get(frame,"request"));id=Str(frame,"id");
      if(nested==null)return RunParsed(frame,inputBytes);
      if(Num(frame,"version")!=1||id==null||id.Length>64)Refuse("secure_files_request_invalid","frame");
      string format=Str(frame,"responseFormat"),op=Str(nested,"op");
      if(format!=null&&(format!="raw-v1"||(op!="read"&&op!="readMany")))Refuse("secure_files_protocol_invalid","response_format");
      string witnesses=Str(frame,"witnessFormat");
      if(witnesses!=null&&(witnesses!="scopes-v1"||(op!="read"&&op!="readMany"&&op!="list")))Refuse("secure_files_protocol_invalid","witness_format");
      if(witnesses!=null){
        var logicalFrame=new Dictionary<string,object>(frame);logicalFrame.Remove("witnessScopes");logicalFrame.Remove("witnessFormat");
        ExpandWitnessScopes(nested,Get(frame,"witnessScopes"),Encoding.UTF8.GetByteCount(json.Serialize(logicalFrame)),json);
      }
      else if(Get(frame,"witnessScopes")!=null)Refuse("secure_files_protocol_invalid","witness_format");
      string response=RunParsed(nested,inputBytes,format=="raw-v1"?id:null,witnesses!=null);
      return response==null?null:Envelope(json,id,response);
    } catch(SecureFilesFailure failure){return Envelope(json,id,Failure(json,failure));}
    catch { return Envelope(json,id,"{\"ok\":false,\"code\":\"secure_files_protocol_invalid\"}"); }
  }
  public static string Run(string input) {
    var json=new JavaScriptSerializer{MaxJsonLength=JSON_LIMIT,RecursionLimit=64};
    try{int inputBytes=Encoding.UTF8.GetByteCount(input);if(inputBytes>JSON_LIMIT)Refuse("secure_files_input_too_large","frame");CheckStructure(input);
      var r=Obj(json.DeserializeObject(input));if(r==null)Refuse("secure_files_request_invalid","request");return RunParsed(r,inputBytes);
    }catch(SecureFilesFailure failure){return Failure(json,failure);}
    catch{return "{\"ok\":false,\"code\":\"secure_files_refused\",\"stage\":\"native_exception\"}";}
  }
  static string RunParsed(Dictionary<string,object> r,int inputBytes,string rawId=null,bool compact=false) {
    var json=new JavaScriptSerializer{MaxJsonLength=JSON_LIMIT,RecursionLimit=64};
    try{
      long encoded=0,raw=0;var payloads=new List<Dictionary<string,object>>{r};var rows=Array(Get(r,"items"));if(rows!=null)foreach(var row in rows){var item=Obj(row);if(item!=null)payloads.Add(item);}
      foreach(var payload in payloads){string bytes=Str(payload,"bytes");if(bytes==null)continue;encoded+=bytes.Length;long count=3L*(bytes.Length/4)-(bytes.EndsWith("==")?2:bytes.EndsWith("=")?1:0);if(count<0||count>LIMIT)Refuse("secure_files_budget","write_bytes");raw+=count;}
      if(raw>LIMIT)Refuse("secure_files_batch_budget","write_bytes");
      if(inputBytes-encoded>METADATA_LIMIT)Refuse("secure_files_metadata_budget","request");
      using(var operation=new SecureFilesNative(r,compact)){
      try {
      var value=operation.Execute();string op=Str(r,"op");
      if(rawId!=null&&(op=="read"||op=="readMany")){EmitRawRead(json,rawId,value,operation.wireScopes);return null;}
      var envelope=new Dictionary<string,object>{{"ok",true},{"value",value}};
      if(operation.wireScopes!=null){envelope.Add("witnessFormat","scopes-v1");envelope.Add("witnessScopes",operation.wireScopes);}
      string scopeHeader=operation.wireScopes==null?"":",\"witnessFormat\":\"scopes-v1\",\"witnessScopes\":"+json.Serialize(operation.wireScopes);
      string output=op=="read"||op=="readMany"?"{\"ok\":true"+scopeHeader+",\"value\":"+SerializeRead(json,value)+"}":json.Serialize(envelope);
      int outputBytes=Encoding.UTF8.GetByteCount(output);
      if(outputBytes>JSON_LIMIT-256)Refuse("secure_files_output_budget","response");
      if(outputBytes-operation.encodedReadBytes>METADATA_LIMIT)Refuse("secure_files_metadata_budget","response");
      return output;
      } catch(SecureFilesFailure failure) {
        if(!operation.published)throw;
        return json.Serialize(new Dictionary<string,object>{{"ok",false},{"code","secure_files_commit_unknown"},{"commitState","unknown"},{"stage",failure.Stage},{"reason",failure.Code}});
      } catch {
        if(!operation.published)throw;
        return "{\"ok\":false,\"code\":\"secure_files_commit_unknown\",\"commitState\":\"unknown\"}";
      }
    }}
    catch(SecureFilesFailure e){return json.Serialize(new Dictionary<string,object>{{"ok",false},{"code",e.Code},{"stage",e.Stage},{"status",e.Status.ToString("x8")}});}
    catch{return json.Serialize(new Dictionary<string,object>{{"ok",false},{"code","secure_files_refused"},{"stage","native_exception"}});}
  }
}
'@

while ($true) {
  try { $line = [SecureFilesNative]::ReadInput() } catch { break }
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $response = [SecureFilesNative]::RunLine($line)
  if ($null -ne $response) { [Console]::Out.WriteLine($response) }
  [Console]::Out.Flush()
}
