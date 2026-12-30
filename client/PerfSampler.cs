using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;

// All process, memory and GPU counters are sampled on a background thread.
// Only numeric totals are sent to the renderer. No process names or IDs
// leave this class and the meter makes no network requests.
internal sealed class PerfSampler : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    struct MemoryStatus {
        public uint Size, Load;
        public ulong Physical, Available, PageFile, AvailablePage, Virtual, AvailableVirtual, Extended;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessMemory {
        public uint Size, Faults;
        public UIntPtr Peak, Working, PeakPaged, Paged, PeakNonPaged, NonPaged, Swap, PeakSwap, Private, PrivateResident;
        public ulong Shared;
    }
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref MemoryStatus status);
    [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out ulong idle,out ulong kernel,out ulong user);
    [DllImport("psapi.dll")] static extern bool GetProcessMemoryInfo(IntPtr process,ref ProcessMemory memory,uint size);

    // Only numeric capacities reach the offline page. A driver entry is a
    // hint for cache sizing, never proof that an allocation will succeed.
    public static string MachineProfile(){
        var state=new MemoryStatus();
        state.Size=(uint)Marshal.SizeOf(typeof(MemoryStatus));
        ulong physical=0,available=0;
        if(GlobalMemoryStatusEx(ref state)){physical=state.Physical;available=state.Available;}
        long video=0;
        try{
            using(var devices=Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Video",false)){
                if(devices!=null)foreach(var entry in devices.GetSubKeyNames()){
                    using(var card=devices.OpenSubKey(entry+@"\0000",false)){
                        if(card==null)continue;
                        object value=card.GetValue("HardwareInformation.qwMemorySize");
                        if(value is long&&(long)value>video&&(long)value<=1024L*1024*1024*1024)
                            video=(long)value;
                    }
                }
            }
        }catch(System.Security.SecurityException){}catch(UnauthorizedAccessException){}catch(System.IO.IOException){}
        return String.Format(CultureInfo.InvariantCulture,"{{\"ram\":{0},\"free\":{1},\"video\":{2}}}",
             physical>>20,available>>20,video>>20);
    }
    readonly GpuCounters graphics=new GpuCounters();
    readonly object guard=new object();
    Dictionary<int,long> cpuTime=new Dictionary<int,long>();
    long tick;
    ulong oldIdle,oldTotal;
    bool disposed;
    static readonly CultureInfo invariant=CultureInfo.InvariantCulture;
    static string Number(double x) {
        return Double.IsNaN(x)||Double.IsInfinity(x)||x<0?"null":x.ToString("0.###",invariant);
    }
    static string Record(double cpu,double mem,double gpu,double dedicated,double shared) {
        return "{\"cpu\":"+Number(cpu)+",\"ram\":"+Number(mem)+",\"gpu\":"+Number(gpu)+
            ",\"vram\":"+Number(dedicated)+",\"shared\":"+Number(shared)+"}";
    }
    public string Sample(HashSet<int> ids)
    {
        lock(guard){
            if(disposed)return null;
            var now=Stopwatch.GetTimestamp();
            var snapshot=new Dictionary<int,long>();
            long used=0,resident=0;
            bool privateSet=true;
            foreach(int id in ids){
                try{
                    using(var proc=Process.GetProcessById(id)){
                        long ticks=proc.TotalProcessorTime.Ticks,last;
                        if(cpuTime.TryGetValue(id,out last)&&last<=ticks)used+=ticks-last;
                        snapshot[id]=ticks;
                        var memory=new ProcessMemory();
                        memory.Size=(uint)Marshal.SizeOf(typeof(ProcessMemory));
                        if(GetProcessMemoryInfo(proc.Handle,ref memory,memory.Size)&&memory.PrivateResident!=UIntPtr.Zero)
                            resident+=(long)memory.PrivateResident.ToUInt64();
                        else{resident+=proc.WorkingSet64;privateSet=false;}
                    }
                }catch(ArgumentException){}catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
            }
            double cpu=-1,systemCpu=-1;
            if(tick>0&&now>tick&&snapshot.Count>0)cpu=Math.Min(100,100d*used/TimeSpan.TicksPerSecond*
                Stopwatch.Frequency/(now-tick)/Environment.ProcessorCount);
            tick=now;cpuTime=snapshot;
            ulong idle,kernel,user;
            if(GetSystemTimes(out idle,out kernel,out user)){
                var total=kernel+user;
                if(oldTotal>0&&total>oldTotal&&idle>=oldIdle)
                    systemCpu=Math.Max(0,100d-100d*(idle-oldIdle)/(total-oldTotal));
                oldIdle=idle;oldTotal=total;
            }
            var status=new MemoryStatus();
            status.Size=(uint)Marshal.SizeOf(typeof(MemoryStatus));
            double capacity=-1,systemMem=-1;
            if(GlobalMemoryStatusEx(ref status)){
                capacity=status.Physical;
                systemMem=status.Physical-status.Available;
            }
            graphics.Update(ids);
            return "{\"type\":\"fy-perf\",\"capacity\":"+Number(capacity)+",\"privateSet\":"+(privateSet?"true":"false")+
                ",\"app\":"+Record(cpu,resident>0?resident:-1,graphics.App,graphics.Dedicated,graphics.Shared)+
                ",\"system\":"+Record(systemCpu,systemMem,graphics.SystemLoad,graphics.TotalDedicated,graphics.TotalShared)+"}";
        }
    }
    public void Dispose() {
        lock(guard){
            if(disposed)return;
            disposed=true;graphics.Dispose();
        }
    }

    sealed class GpuCounters : IDisposable
    {
        [DllImport("pdh.dll",CharSet=CharSet.Unicode)] static extern uint PdhOpenQuery(string source,UIntPtr user,out IntPtr query);
        [DllImport("pdh.dll",CharSet=CharSet.Unicode)] static extern uint PdhAddEnglishCounter(IntPtr query,string path,UIntPtr user,out IntPtr counter);
        [DllImport("pdh.dll",CharSet=CharSet.Unicode)] static extern uint PdhAddCounter(IntPtr query,string path,UIntPtr user,out IntPtr counter);
        [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
        [DllImport("pdh.dll",CharSet=CharSet.Unicode)] static extern uint PdhGetFormattedCounterArray(IntPtr counter,uint fmt,ref uint size,out uint count,IntPtr buffer);
        [DllImport("pdh.dll")] static extern uint PdhCloseQuery(IntPtr query);
        [StructLayout(LayoutKind.Sequential)]
        struct Item {public IntPtr Name;public uint Status;public double Value;}
        const uint MoreData=0x800007d2,AsDouble=0x200,NoCap=0x8000;
        IntPtr query,util,local,nonlocal,totalLocal,totalNonlocal,buffer;
        int capacity;
        bool started,ready;
        public double App,SystemLoad,Dedicated,Shared,TotalDedicated,TotalShared;
        readonly Dictionary<string,double> appEngines=new Dictionary<string,double>();
        readonly Dictionary<string,double> systemEngines=new Dictionary<string,double>();
        IntPtr Add(string path) {
            IntPtr counter;
            if(PdhAddEnglishCounter(query,path,UIntPtr.Zero,out counter)==0)return counter;
            if(PdhAddCounter(query,path,UIntPtr.Zero,out counter)==0)return counter;
            return IntPtr.Zero;
        }
        void Init() {
            started=true;
            if(PdhOpenQuery(null,UIntPtr.Zero,out query)!=0){query=IntPtr.Zero;return;}
            util=Add(@"\GPU Engine(*)\Utilization Percentage");
            local=Add(@"\GPU Process Memory(*)\Dedicated Usage");
            nonlocal=Add(@"\GPU Process Memory(*)\Shared Usage");
            totalLocal=Add(@"\GPU Adapter Memory(*)\Dedicated Usage");
            totalNonlocal=Add(@"\GPU Adapter Memory(*)\Shared Usage");
        }
        // PDH supplies all live wildcard instances, including newly created GPU
        // processes. The array size can change between the two calls.
        bool Read(IntPtr counter,Action<string,double> accept) {
            if(counter==IntPtr.Zero)return false;
            for(int tries=0;tries<3;tries++){
                uint bytes=0,count=0;
                if(PdhGetFormattedCounterArray(counter,AsDouble|NoCap,ref bytes,out count,IntPtr.Zero)!=MoreData||
                   bytes==0||bytes>32*1024*1024)return false;
                if(bytes>capacity){
                    if(buffer!=IntPtr.Zero){Marshal.FreeHGlobal(buffer);buffer=IntPtr.Zero;}
                    capacity=0;
                    buffer=Marshal.AllocHGlobal((int)bytes);capacity=(int)bytes;
                }
                bytes=(uint)capacity;
                uint code=PdhGetFormattedCounterArray(counter,AsDouble|NoCap,ref bytes,out count,buffer);
                if(code==MoreData)continue;
                int stride=Marshal.SizeOf(typeof(Item));
                if(code!=0||count>bytes/stride)return false;
                bool valid=false;
                for(int i=0;i<count;i++){
                    var it=(Item)Marshal.PtrToStructure(IntPtr.Add(buffer,i*stride),typeof(Item));
                    if(it.Name==IntPtr.Zero||it.Status>1||Double.IsNaN(it.Value)||Double.IsInfinity(it.Value))continue;
                    valid=true;
                    if(it.Value>0)accept(Marshal.PtrToStringUni(it.Name),it.Value);
                }
                return valid;
            }
            return false;
        }
        static int Owner(string name,out int end) {
            end=4;
            if(name.Length<=4||!name.StartsWith("pid_",StringComparison.OrdinalIgnoreCase))return -1;
            int pid=0;
            while(end<name.Length&&name[end]>='0'&&name[end]<='9')pid=pid*10+name[end++]-'0';
            return pid;
        }
        static void Accumulate(Dictionary<string,double> dict,string key,double val){
            double n;dict.TryGetValue(key,out n);dict[key]=val+n;
        }
        static double Busiest(Dictionary<string,double> engines){
            double max=0;
            foreach(var value in engines.Values)max=Math.Max(max,value);
            return Math.Min(100,max);
        }
        double Sum(IntPtr counter,HashSet<int> filter){
            double result=0;
            bool valid=Read(counter,delegate(string name,double value){
                int end;
                if(filter==null||filter.Contains(Owner(name,out end)))result+=value;
            });
            return valid?result:-1;
        }
        public void Update(HashSet<int> ids){
            App=SystemLoad=Dedicated=Shared=TotalDedicated=TotalShared=-1;
            try{
                if(!started)Init();
                if(query==IntPtr.Zero||PdhCollectQueryData(query)!=0)return;
                if(ready){
                    appEngines.Clear();systemEngines.Clear();
                    bool valid=Read(util,delegate(string name,double value){
                        int end;
                        int pid=Owner(name,out end);
                        if(pid<0)return;
                        string key=name.Substring(end);
                        Accumulate(systemEngines,key,value);
                        if(ids.Contains(pid))Accumulate(appEngines,key,value);
                    });
                    if(valid){
                        App=Busiest(appEngines);
                        SystemLoad=Busiest(systemEngines);
                    }
                }
                ready=true;
                Dedicated=Sum(local,ids);Shared=Sum(nonlocal,ids);
                TotalDedicated=Sum(totalLocal,null);TotalShared=Sum(totalNonlocal,null);
            }catch(DllNotFoundException){}catch(EntryPointNotFoundException){}
        }
        public void Dispose(){
            if(query!=IntPtr.Zero){PdhCloseQuery(query);query=IntPtr.Zero;}
            if(buffer!=IntPtr.Zero){Marshal.FreeHGlobal(buffer);buffer=IntPtr.Zero;}
        }
    }
}
