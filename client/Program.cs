using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("方映投影渲染器")]
[assembly: AssemblyProduct("方映")]
[assembly: AssemblyDescription("离线 Litematic 投影渲染器")]
[assembly: AssemblyVersion("1.6.6.0")]
[assembly: AssemblyFileVersion("1.6.6.0")]

internal static class Program
{
    public const string Title="方映 1.6.6 · 投影渲染器";
    static readonly Dictionary<string,Assembly> Binaries=new Dictionary<string,Assembly>();
    public static bool Smoke;
    public static string Root,InputFile;
    public static int Result;

    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
    static extern bool SetDllDirectory(string directory);
    public static byte[] Resource(string name)
    {
        using (var input=Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        using (var output=new MemoryStream())
        {
            if(input==null) throw new InvalidDataException("缺少组件 "+name);
            input.CopyTo(output);
            return output.ToArray();
        }
    }
    public static string TextResource(string name){return Encoding.UTF8.GetString(Resource(name));}
    public static void Log(string msg)
    {
        if(!Smoke || String.IsNullOrEmpty(Root))return;
        try{File.AppendAllText(Path.Combine(Root,"result.log"),DateTime.Now.ToString("HH:mm:ss.fff")+" "+msg+Environment.NewLine);}catch{}
    }
    public static void Alert(string msg)
    {
        if(Smoke)Log(msg);
        else MessageBox.Show(msg,Title,MessageBoxButtons.OK,MessageBoxIcon.Warning);
    }
    static string InstallNativeLoader()
    {
        var directory=Path.Combine(Root,"Runtime","1.0.2903.40-x64");
        Directory.CreateDirectory(directory);
        var expected=Resource("WebView2Loader.dll");
        var path=Path.Combine(directory,"WebView2Loader.dll");
        if(!File.Exists(path)){
            string stage=Path.Combine(directory,Guid.NewGuid().ToString("N")+".tmp");
            try{
                using(var file=new FileStream(stage,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                    file.Write(expected,0,expected.Length);
                try{File.Move(stage,path);}
                catch(IOException){if(!File.Exists(path))throw;}
            }finally{if(File.Exists(stage))File.Delete(stage);}
        }
        if(new FileInfo(path).Length!=expected.Length || !File.ReadAllBytes(path).SequenceEqual(expected))
            throw new InvalidDataException("WebView2 缓存的加载组件与程序不一致。请关闭方映，移除该缓存文件后再试。\r\n"+path);
        return directory;
    }
    [STAThread]
    static int Main(string[] args)
    {
        Smoke=args.Length>0 && args[0]=="--smoke-test";
        int start=Smoke?1:0;
        InputFile=args.Length>start ? args[start] : null;
        try{
            Root=Smoke ? Path.Combine(Environment.GetEnvironmentVariable("FY_SMOKE_ROOT")??Path.GetTempPath(),"FangYingCheck-"+Guid.NewGuid().ToString("N"))
                       : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"FangYing");
            Directory.CreateDirectory(Root);
            Log("Startup");
            SetDllDirectory("");
            AppDomain.CurrentDomain.AssemblyResolve+=delegate(object sender, ResolveEventArgs ev) {
                Assembly dll;return Binaries.TryGetValue(ev.Name,out dll) ? dll:null;
            };
            foreach(string name in new[]{"Microsoft.Web.WebView2.Core.dll","Microsoft.Web.WebView2.WinForms.dll"}){
                var dll=Assembly.Load(Resource(name));Binaries.Add(dll.FullName,dll);
            }
            string dir=InstallNativeLoader();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException+=delegate(object sender,System.Threading.ThreadExceptionEventArgs ev){
                Result=2;Log(ev.Exception.ToString());Alert("系统组件遇到问题。\r\n"+ev.Exception.Message);Application.Exit();
            };
            Run(dir);
            Log("Exit "+Result);
            return Result;
        }catch(Exception e){
            Log(e.ToString());Alert("无法启动方映。\r\n"+e.Message);return 1;
        }
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    static void Run(string dir)
    {
        CoreWebView2Environment.SetLoaderDllFolderPath(dir);
        using(var app=new StudioWindow())Application.Run(app);
    }
}

internal sealed class StudioWindow:Form
{
    const string UriRoot="fangying://studio/";
    const string MainPage=UriRoot+"index.html";
    // Only a pair of whitelisted UI values crosses this bridge. Neither
    // the destination nor the script can be selected by document content.
    static readonly string[] Choices={"auto|on","auto|off","fast|on","fast|off","balanced|on","balanced|off"};
    static string PreferenceFile { get {return Path.Combine(Program.Root,"settings-v1.txt");} }
    static void SaveSettings(string selection)
    {
        if(!Choices.Contains(selection))return;
        try{File.WriteAllText(PreferenceFile,selection,Encoding.ASCII);}
        catch(Exception e){Program.Log("Settings write: "+e.Message);}
    }
    static bool SmokeFast { get {return Program.Smoke && Environment.GetEnvironmentVariable("FY_SMOKE_FAST")=="1";} }
    static string ReadSettings()
    {
        try{
            var current=new FileInfo(PreferenceFile);
            if(current.Exists&&current.Length<=32){
                string value=File.ReadAllText(current.FullName).Trim();
                if(Choices.Contains(value))return value;
            }
            if(File.Exists(Path.Combine(Program.Root,"Profile-Local","EBWebView","Default","Local Storage","leveldb","CURRENT")))return "migrate";
        }catch(Exception e){Program.Log("Settings read: "+e.Message);}
        SaveSettings(Choices[0]);
        return Choices[0];
    }
    const long FileLimit=256L*1024*1024*1024;
    const int PartSize=16*1024*1024;
    // Pass only the selected file, read-only. File.slice() in the worker
    // can read from it directly, even if its size exceeds the CLR array limit.
    const string FileHandler=@"(function(){
        const bridge=window.chrome.webview;
        async function receiveFile(e){
          if(e.data!=='fy-launch-file')return;
          bridge.removeEventListener('message',receiveFile);
          try{
            const handle=e.additionalObjects[0];
            const file=await handle.getFile();
            await acceptFile(file);
            window.__fyImported=document.getElementById('fileName').textContent===file.name &&
              !document.getElementById('toast').classList.contains('error');
          }catch(ex){
            window.__fyImported=false;
            message('无法读取启动文件，请在窗口中重新打开。',true);
          }
          if(!window.__fyImported)await recoverLaunch();
        }
        bridge.addEventListener('message',receiveFile);
        return true;
      })()";
    const string DragHandler=@"(function(){
        const bridge=window.chrome.webview, parts=[];
        async function receivePart(e) {
          const info=e.additionalData, bytes=e.getBuffer();
          try{
            if(info.index!==parts.length)throw Error('文件传输顺序有误');
            parts.push(new Blob([bytes]));
          }catch(ex){
            bridge.removeEventListener('sharedbufferreceived',receivePart);
            bridge.postMessage('fy-part-error');
            return;
          }finally{bridge.releaseBuffer(bytes);}
          bridge.postMessage('fy-part-'+info.index);
          if(!info.last)return;
          bridge.removeEventListener('sharedbufferreceived',receivePart);
          try{
            const name=new TextDecoder().decode(Uint8Array.from(atob(info.name),x=>x.charCodeAt(0)));
            const file=new File(parts,name,{type:'application/octet-stream'});
            parts.length=0;
            await acceptFile(file);
            window.__fyImported=document.getElementById('fileName').textContent===name &&
              !document.getElementById('toast').classList.contains('error');
          }catch(ex){window.__fyImported=false;message('无法打开启动时选择的投影。',true)}
          if(!window.__fyImported)await recoverLaunch();
        }
        bridge.addEventListener('sharedbufferreceived',receivePart);
        return true;
      })()";
    const string ReadyCheck=@"(function(){
        const cv=document.getElementById('poster'),busy=document.getElementById('busy');
        return !!(busy&&busy.hidden&&cv&&cv.width>300&&cv.height>100);
      })()";
    const string StableCheck="window.__fyStable===true && "+ReadyCheck;
    // Smoke-only capability probe. The WebGL driver is not necessarily the
    // renderer used by a given 2D canvas. Never override system GPU policy.
    const string GraphicsCheck=@"(function(){
        try {
          const surface=document.createElement('canvas');
          const gl=surface.getContext('webgl2')||surface.getContext('webgl');
          if(!gl)return 'No WebGL context available';
          const debug=gl.getExtension('WEBGL_debug_renderer_info');
          const renderer=gl.getParameter(debug?debug.UNMASKED_RENDERER_WEBGL:gl.RENDERER);
          gl.getExtension('WEBGL_lose_context')?.loseContext();
          return renderer;
        }catch(e){return 'Probe unavailable';}
      })()";
    const string RotateOnce=@"(function(){
        const button=document.getElementById('cw'),yaw=document.getElementById('yaw');
        if(!button||button.disabled||!yaw)return false;
        const delta=scene.picture?35:90;
        window.__fySmokeYaw=(Number(yaw.value)+delta)%360;
        window.__fySmokeFrame=false;
        window.__fySmokeStart=performance.now();
        if(scene.picture)rotateBy(delta,15);else button.click();
        requestAnimationFrame(()=>requestAnimationFrame(()=>{window.__fySmokeFrame=true;}));
        return true;
      })()";
    const string RotatedCheck="window.__fySmokeFrame===true && Number(document.getElementById('yaw').value)%360===window.__fySmokeYaw && "+StableCheck;
    const string PixelsCheck=@"(function(){
        const src=document.getElementById('poster'),c=document.createElement('canvas');
        c.width=160;c.height=80;
        const g=c.getContext('2d');
        g.drawImage(src,0,0,160,80);
        const p=g.getImageData(0,0,160,48).data;
        let count=0;
        for(let i=0;i<p.length;i+=4)if(p[i]+p[i+1]+p[i+2]>24)count++;
        return count>25;
      })()";
    readonly WebView2 view=new WebView2();
    readonly Timer watchdog=new Timer();
    readonly Timer sampleTimer=new Timer();
    readonly PerfSampler sampler=new PerfSampler();
    bool sampling;
    int lastSample;
    readonly System.Diagnostics.Stopwatch uiSampleClock=new System.Diagnostics.Stopwatch();
    int smokeWidth=1024;
    async void SampleUsage(object sender,EventArgs args)
    {
        if(sampling||IsDisposed||exiting||WindowState==FormWindowState.Minimized)return;
        sampling=true;
        try{
            var ids=new HashSet<int>();
            using(var self=System.Diagnostics.Process.GetCurrentProcess())ids.Add(self.Id);
            if(Core.Source!=MainPage)return;
            ids.Add((int)Core.BrowserProcessId);
            foreach(var item in Core.Environment.GetProcessInfos())ids.Add((int)item.ProcessId);
            var msg=await Task.Run(()=>sampler.Sample(ids));
            if(msg==null||exiting||IsDisposed||Core.Source!=MainPage)return;
            // Extra diagnostic samples belong to the isolated log. Keep
            // UI updates at normal cadence even during the memory check.
            if(Program.Smoke)Program.Log(msg);
            if(sampleTimer.Interval<1000&&uiSampleClock.IsRunning&&uiSampleClock.ElapsedMilliseconds<1000)return;
            Core.PostWebMessageAsJson(msg);
            uiSampleClock.Restart();
            lastSample++;
        }catch(Exception ex){
            if(lastSample==0)Program.Log("Usage sampling unavailable: "+ex.Message);
        }finally{sampling=false;}
    }
    byte[] page;
    string launchScript;
    bool exiting;
    string recoveryNotice;
    CoreWebView2 Core{get{return view.CoreWebView2;}}
    protected override bool ShowWithoutActivation{get{return Program.Smoke;}}
    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr handle,int attr,ref int value,int size);
    public StudioWindow()
    {
        BackColor=Color.FromArgb(26,28,31);
        Text=Program.Title;
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        AutoScaleMode=AutoScaleMode.Dpi;
        StartPosition=FormStartPosition.CenterScreen;
        MinimumSize=new Size(850,560);
        ClientSize=Program.Smoke&&Environment.GetEnvironmentVariable("FY_SMOKE_ISO")=="1"?new Size(2560,1369):new Size(1366,768);
        if(Program.Smoke){
            Opacity=0;ShowInTaskbar=false;
            watchdog.Interval=900000;
            watchdog.Tick+=delegate{Finish(6,"WebView2 smoke test timed out");};watchdog.Start();
        }else WindowState=FormWindowState.Maximized;
        view.Dock=DockStyle.Fill;view.DefaultBackgroundColor=BackColor;
        Controls.Add(view);
    }
    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        int dark=1;
        try{DwmSetWindowAttribute(Handle,20,ref dark,4);}catch{}
        try{
            var license=WebUtility.HtmlEncode(Program.TextResource("WebView2.License")+"\n\n"+Program.TextResource("WebView2.Notice"));
            var licenseHtml="<details><summary>WebView2 组件许可</summary><pre style=\"white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.5 Consolas,monospace;max-height:240px;overflow:auto;user-select:text\">"+license+"</pre></details>";
            string document=Program.TextResource("Studio.html").Replace("<div class=\"line helpfoot\">",licenseHtml+"<div class=\"line helpfoot\">");
            page=Encoding.UTF8.GetBytes(document);
            var scheme=new CoreWebView2CustomSchemeRegistration("fangying"){HasAuthorityComponent=true,TreatAsSecure=true};
            var options=new CoreWebView2EnvironmentOptions(customSchemeRegistrations:new List<CoreWebView2CustomSchemeRegistration>{scheme});
            // Older clients use a different WebView environment (no local
            // scheme). Do not compete for their running browser process.
            // Smoke checks have their own temporary profile. Test the same
            // preference file and bridge used when upgrading a desktop client.
            if(SmokeFast)SaveSettings("fast|off");
            string preferences=ReadSettings();
            var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Program.Root,"Profile-Local"),options);
            if(IsDisposed)return;
            Program.Log("WebView2 "+env.BrowserVersionString);
            await view.EnsureCoreWebView2Async(env);
            if(IsDisposed)return;
            Program.Log("Controller ready");
            var machine=PerfSampler.MachineProfile();
            await Core.AddScriptToExecuteOnDocumentCreatedAsync("window.__fyMachine="+machine+";window.__fySettings='"+preferences+"';");
            Core.WebMessageReceived+=delegate(object sender,CoreWebView2WebMessageReceivedEventArgs args){
                if(args.Source!=MainPage)return;
                string msg=args.WebMessageAsJson;
                if(msg.Length<32&&msg.StartsWith("\"fy-pref|",StringComparison.Ordinal)&&msg.EndsWith("\"",StringComparison.Ordinal))
                    SaveSettings(msg.Substring(9,msg.Length-10));
            };
            Program.Log("Memory hints (MiB): "+machine);
            if(Program.Smoke)await Core.AddScriptToExecuteOnDocumentCreatedAsync(
                "window.addEventListener('error',e=>window.__fyError=e.message);"+
                "if(document.hidden){window.requestAnimationFrame=f=>setTimeout(()=>f(performance.now()),16);window.cancelAnimationFrame=clearTimeout;}");
            if(Program.InputFile!=null)
                launchScript=await Core.AddScriptToExecuteOnDocumentCreatedAsync("window.__fyLaunchPending=true;");
            view.AllowExternalDrop=true;
            var settings=Core.Settings;
            settings.AreDevToolsEnabled=false;settings.AreDefaultContextMenusEnabled=false;
            settings.IsWebMessageEnabled=true;
            settings.IsStatusBarEnabled=false;settings.IsGeneralAutofillEnabled=false;
            settings.IsPasswordAutosaveEnabled=false;settings.IsZoomControlEnabled=false;
            settings.AreBrowserAcceleratorKeysEnabled=false;settings.AreHostObjectsAllowed=false;
            settings.IsPinchZoomEnabled=false;
            Core.NewWindowRequested+=delegate(object sender,CoreWebView2NewWindowRequestedEventArgs args){args.Handled=true;};
            Core.NavigationStarting+=delegate(object sender,CoreWebView2NavigationStartingEventArgs args){
                if(args.Uri!=MainPage && !args.Uri.StartsWith("blob:"+UriRoot,StringComparison.Ordinal))args.Cancel=true;
            };
            Core.FrameNavigationStarting+=delegate(object sender,CoreWebView2NavigationStartingEventArgs args){args.Cancel=true;};
            Core.AddWebResourceRequestedFilter("fangying://*",CoreWebView2WebResourceContext.All);
            Core.AddWebResourceRequestedFilter("https://*",CoreWebView2WebResourceContext.All);
            Core.AddWebResourceRequestedFilter("http://*",CoreWebView2WebResourceContext.All);
            Core.WebResourceRequested+=delegate(object sender,CoreWebView2WebResourceRequestedEventArgs args){
                if(args.Request.Uri==MainPage)Program.Log("Serving local page");
                args.Response=args.Request.Uri==MainPage
                  ? env.CreateWebResourceResponse(new MemoryStream(page,false),200,"OK","Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff")
                  : env.CreateWebResourceResponse(null,403,"Forbidden","Cache-Control: no-store");
            };
            Core.ProcessFailed+=OnProcessFailed;
            Core.DownloadStarting+=SaveAs;
            Core.NavigationCompleted+=OnLoaded;
            Program.Log("Begin local navigation");
            Core.Navigate(MainPage);
        }catch(WebView2RuntimeNotFoundException){
            Finish(3,"此电脑缺少 Microsoft Edge WebView2 运行时。请先从微软安装 x64 Evergreen WebView2 Runtime，再重新打开方映。\r\nhttps://developer.microsoft.com/microsoft-edge/webview2/");
        }catch(Exception ex){
            Program.Log(ex.ToString());Finish(3,"初始化失败。请检查 Microsoft Edge WebView2 运行时和本机缓存目录是否可用。\r\n"+ex.Message);
        }
    }
    // A renderer crash must never create a loop by reopening the same
    // file supplied on the command line. Restore only the local editor.
    void OnProcessFailed(object sender,CoreWebView2ProcessFailedEventArgs args)
    {
        if(exiting||IsDisposed||args.ProcessFailedKind!=CoreWebView2ProcessFailedKind.RenderProcessExited)return;
        bool memory=false;
        try{memory=args.Reason==CoreWebView2ProcessFailedReason.OutOfMemory;}catch(NotImplementedException){}
        string why=memory?"渲染进程内存不足":"渲染进程意外退出";
        if(Program.Smoke||recoveryNotice!=null){Finish(6,why);return;}
        Program.InputFile=null;
        recoveryNotice=why+"，已重新载入界面。请重新选择投影。";
        BeginInvoke(new Action(delegate{
            if(exiting||IsDisposed)return;
            try{Core.Navigate(MainPage);}
            catch(Exception ex){Finish(6,why+"。请重新启动方映。"+ex.Message);}
        }));
    }
    async Task<bool> Poll(string expr)
    {
        int attempts=Program.Smoke?5000:300;
        for(int i=0;i<attempts&&!exiting&&!IsDisposed;i++){
            if(await Core.ExecuteScriptAsync(expr)=="true")return true;
            if(i==10&&Program.Smoke)Program.Log(await Core.ExecuteScriptAsync(
                "[document.hidden,document.title,document.getElementById('progress')?.textContent,document.getElementById('poster')?.width,document.getElementById('toast')?.textContent,window.__fyError,window.__fyStable,document.getElementById('yaw')?.value]"));
            // A direct launch commonly becomes ready just after the DOM
            // loads. Probe the first few frames, then back off for long files.
            await Task.Delay(i<5&&expr=="window.__fyCanOpen===true"?16:120);
        }
        return false;
    }
    // Smoke-only input stays inside this WebView. No OS cursor movement.
    async Task ProbeMouse(string kind,string button,int x,int y)
    {
        int buttons=kind=="mouseReleased"?0:button=="left"?1:2;
        await Core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
            "{\"type\":\""+kind+"\",\"button\":\""+button+"\",\"buttons\":"+buttons+
            ",\"x\":"+x+",\"y\":"+y+",\"clickCount\":"+(kind=="mouseMoved"?0:1)+"}");
    }
    async Task CheckMotion()
    {
        await Core.ExecuteScriptAsync("zoomTo(.25)");
        if(!await Poll(StableCheck+" && opt.zoom===.25"))throw new Exception("无法缩小到 25%");
        int x=Int32.Parse(await Core.ExecuteScriptAsync("Math.round(cv.getBoundingClientRect().left+cv.getBoundingClientRect().width*.25)"));
        int y=Int32.Parse(await Core.ExecuteScriptAsync("Math.round(cv.getBoundingClientRect().top+cv.getBoundingClientRect().height*.35)"));
        foreach(string button in new string[]{"left","right"}){
            await Core.ExecuteScriptAsync(@"window.fyTrace={width:cv.width,height:cv.height,frames:0,
              start:qualityCache[0].image,yaw:opt.yaw,pan:opt.pan[0][0],ok:true};
              (function tick(){
                if(!window.fyTrace||fyTrace.done)return;
                if(lastDrag&&!window.__fyStable){
                  fyTrace.frames++;
                  fyTrace.ok=fyTrace.ok&&cv.width===fyTrace.width&&cv.height===fyTrace.height;
                }
                requestAnimationFrame(tick);
              })()");
            await ProbeMouse("mousePressed",button,x,y);
            for(int i=1;i<=16;i++){
                await ProbeMouse("mouseMoved",button,x+i*5,y+i);
                await Task.Delay(12);
            }
            if(await Core.ExecuteScriptAsync("Boolean(lastDrag&&fyTrace.frames&&fyTrace.ok)")!="true")
                throw new Exception("拖动期间未绘制或画布尺寸改变");
            if(!await Poll(StableCheck))throw new Exception("拖动暂停后未恢复高清");
            string condition=button=="left"?"fyTrace.yaw!==opt.yaw":
              "fyTrace.pan!==opt.pan[0][0]&&fyTrace.start===qualityCache[0].image";
            if(await Core.ExecuteScriptAsync(condition)!="true")throw new Exception("视角或平移缓存验证失败");
            Program.Log("Motion "+button+" at 25% [frames, fixed size, yaw, pan, cache]: "+
              await Core.ExecuteScriptAsync("[fyTrace.frames,fyTrace.ok,opt.yaw,opt.pan[0],fyTrace.start===qualityCache[0].image]"));
            await ProbeMouse("mouseReleased",button,x+80,y+16);
            await Core.ExecuteScriptAsync("fyTrace.done=true;fyTrace.start=null");
            if(!await Poll(StableCheck+" && !lastDrag"))throw new Exception("鼠标松开后状态未恢复");
        }
        await Core.ExecuteScriptAsync("window.fyTrace=null;document.getElementById('frameFit').click()");
        if(!await Poll(StableCheck+" && opt.zoom===1"))throw new Exception("居中失败");
    }
    // Exercise the single-view orbit in the hidden test WebView.
    async Task CheckCamera()
    {
        await Core.ExecuteScriptAsync(@"window.__beforeCamera=snapshot(opt);
            Object.assign(opt,{dual:false,singleWide:false,keepFit:false,yaw:36,pitch:69,zoom:1.16,
              pan:[[-.49,-.45],[0,0]],pivots:null});refresh()");
        if(!await Poll(StableCheck))throw new Exception("视角测试准备失败");
        using(var shot=File.Create(Path.Combine(Program.Root,"corner.png")))
            await Core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,shot);
        int x=Int32.Parse(await Core.ExecuteScriptAsync("Math.round(cv.getBoundingClientRect().left+cv.getBoundingClientRect().width*.5)"));
        int y=Int32.Parse(await Core.ExecuteScriptAsync("Math.round(cv.getBoundingClientRect().top+cv.getBoundingClientRect().height*.4)"));
        await ProbeMouse("mousePressed","left",x,y);
        for(int i=1;i<=10;i++)await ProbeMouse("mouseMoved","left",x+i*8,y-i*4);
        await ProbeMouse("mouseReleased","left",x+80,y-40);
        if(!await Poll(StableCheck+" && !lastDrag")||
            await Core.ExecuteScriptAsync("opt.zoom===1&&opt.pan[0].every(v=>v===0)&&opt.yaw!==36&&"+PixelsCheck)!="true")
            throw new Exception("旋转后未能找回全景");
        Program.Log("Camera recentered [yaw,pitch,zoom,pan]: "+await Core.ExecuteScriptAsync("[opt.yaw,opt.pitch,opt.zoom,opt.pan[0]]"));
        using(var shot=File.Create(Path.Combine(Program.Root,"recentered.png")))
            await Core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,shot);
        if(await Core.ExecuteScriptAsync(@"(()=>{
            for(const point of [[-.1,.12],[.1,-.1],[0,0],[-.2,.07],[.1,.2]]){
              if(!focusPoint(0,point,.035))continue;
              focusAt({view:0,point});window.__pinned=opt.pivots[0].point.slice();zoomTo(8);return true;
            }
            return false;
          })()")!="true")throw new Exception("未能选中方块");
        if(!await Poll(StableCheck))throw new Exception("定点放大失败");
        await Core.ExecuteScriptAsync("turn(90)");
        if(!await Poll(StableCheck))throw new Exception("定点旋转未完成");
        if(await Core.ExecuteScriptAsync(@"(()=>{
             const a=viewGuide(0),g=a.g,[x,y,z]=window.__pinned.map((v,k)=>v-g.origin[k]);
             return opt.zoom===8&&Math.abs(g.rx*x+g.rz*z-a.cx)*a.dx<1e-6&&
               Math.abs(g.dx*x+g.dy*y+g.dz*z-a.cy)*a.dy<1e-6&&hasVisibleDepth(a);
           })()")!="true")throw new Exception("定点旋转后中心偏移");
        Program.Log("Camera pinned at 8x after 90 degrees: "+await Core.ExecuteScriptAsync("[window.__pinned,opt.zoom,window.__fyRenderer.elapsed]"));
        await Task.Delay(170);
        using(var shot=File.Create(Path.Combine(Program.Root,"pinned.png")))
            await Core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,shot);
        await Core.ExecuteScriptAsync("window.__pinnedYaw=opt.yaw;$('frameFit').click()");
        if(!await Poll(StableCheck+" && !opt.pivots && opt.zoom===1 && opt.yaw===window.__pinnedYaw"))
            throw new Exception("保持角度居中失败");
        await Core.ExecuteScriptAsync("$('prevView').click()");
        if(!await Poll(StableCheck+" && opt.pivots?.[0]?.point.every((v,k)=>v===window.__pinned[k]) && opt.zoom===8 && opt.yaw===window.__pinnedYaw"))
            throw new Exception("无法恢复定点旋转位置");
        await Core.ExecuteScriptAsync("$('nextView').click()");
        if(!await Poll(StableCheck+" && opt.zoom===1 && !opt.pivots && opt.yaw===window.__pinnedYaw"))
            throw new Exception("视角前进失败");
        Program.Log("Camera history restored the same point, zoom and angle");
        await Core.ExecuteScriptAsync("delete window.__pinnedYaw");
        await Core.ExecuteScriptAsync("opt=window.__beforeCamera;delete window.__beforeCamera;delete window.__pinned;refresh()");
        if(!await Poll(StableCheck))throw new Exception("原视角恢复失败");
    }
    // Optional regression checks run only in an isolated --smoke-test window.
    async Task CheckReadGuards(string oversize)
    {
        await Core.ExecuteScriptAsync("window.__savedFile=[source,scene,opt,fileInfo];delete window.__fyImported");
        string retained="__savedFile.every((v,i)=>v===[source,scene,opt,fileInfo][i]) && !busy && !$('save').disabled && "+StableCheck;
        await OpenLaunchFile(oversize);
        if(!await Poll("!$('cancelOpen').hidden && busy || typeof window.__fyImported==='boolean'"))
            throw new Exception("未进入读取状态");
        await Core.ExecuteScriptAsync("$('cancelOpen').click()");
        if(!await Poll("typeof window.__fyImported==='boolean'")||
           await Core.ExecuteScriptAsync(retained+" && $('toast').textContent.includes('取消')")!="true")
            throw new Exception("取消后没有保留原投影");
        Program.Log("Cancelled and retained original model");
        await Core.ExecuteScriptAsync(@"(()=>{
          const bad=from64(example[1]);bad[bad.length-8]^=1;
          window.__badRead=false;
          acceptFile(new File([bad],'bad-crc.litematic')).then(()=>{window.__badRead=true});return true;
        })()");
        if(!await Poll("window.__badRead===true")||
           await Core.ExecuteScriptAsync(retained+" && $('toast').classList.contains('error') && $('toast').textContent.includes('解压')")!="true")
            throw new Exception("损坏的文件没有被正确拦截");
        Program.Log("Bad CRC rejected and retained original model: "+await Core.ExecuteScriptAsync("$('toast').textContent"));
        await Core.ExecuteScriptAsync("delete window.__fyImported");
        await OpenLaunchFile(oversize);
        if(!await Poll("typeof window.__fyImported==='boolean'")||
           await Core.ExecuteScriptAsync(retained+" && !window.__fyImported && $('toast').textContent.includes('解压后超过 256 GiB')")!="true"||
           !await Poll(PixelsCheck))throw new Exception("超限测试失败");
        Program.Log("Limit rejected and retained original model: "+await Core.ExecuteScriptAsync("$('toast').textContent"));
        await Core.ExecuteScriptAsync("delete window.__savedFile;delete window.__badRead;$('toast').hidden=true");
    }
    async Task CheckGrid()
    {
        const string ready="!busy && !updatingTiles && "+StableCheck;
        if(await Core.ExecuteScriptAsync("!!scene.gridCount && scene.count===source.blocks.length && window.__fyRenderer.displayMode==='grid'")!="true")
            throw new Exception("未进入完整体素追踪模式");
        foreach(string angles in new[]{"0,0","90,0","45,90","0,-90","35,-5","15,55","45,35.26439"}){
            await Core.ExecuteScriptAsync("(()=>{const [yaw,pitch]=["+angles+"];Object.assign(opt,{yaw,pitch,dual:false,singleWide:true,zoom:1,pan:[[0,0],[0,0]],pivots:null});refresh()})()");
            if(!await Poll(ready+" && "+PixelsCheck))throw new Exception("体素视角无有效像素 "+angles);
            Program.Log("Grid view [yaw,pitch,backend,ms,gpu]: "+await Core.ExecuteScriptAsync(
                "[opt.yaw,opt.pitch,__fyRenderer.backend,__fyRenderer.elapsed,__fyRenderer.gpuMs]"));
        }
        await Core.ExecuteScriptAsync("updateScene({region:5,signal:false})");
        if(!await Poll(ready+" && opt.region===5 && scene.count===analysis.counts[5] && "+PixelsCheck))
            throw new Exception("子区域计数不符");
        Program.Log("Grid region: "+await Core.ExecuteScriptAsync("[opt.region,opt.signal,scene.count,__fyRenderer.backend]"));
        await Core.ExecuteScriptAsync("updateScene({cut:792,cutMode:'only',cutAxis:'z'})");
        if(!await Poll(ready+" && scene.count===131072 && "+PixelsCheck))throw new Exception("体素切片不符");
        Program.Log("Grid section: "+await Core.ExecuteScriptAsync("[opt.cut,scene.count,scene.displayMode,__fyRenderer.backend]"));
        await Core.ExecuteScriptAsync("updateScene({region:-1,signal:true,cut:null,cutMode:'below',cutAxis:'y'})");
        if(!await Poll(ready+" && scene.count===source.blocks.length && "+PixelsCheck))throw new Exception("未恢复全景");
        await Core.ExecuteScriptAsync("Object.assign(opt,{yaw:45,pitch:35.26439,zoom:256});refresh()");
        await Task.Delay(65);
        await Core.ExecuteScriptAsync("Object.assign(opt,{yaw:37,pitch:21,zoom:8});refresh()");
        if(!await Poll(ready+" && opt.zoom===8 && opt.yaw===37 && "+PixelsCheck))
            throw new Exception("快速切换视角后高清未恢复");
        Program.Log("Superseded close-up, stable new view: "+await Core.ExecuteScriptAsync(
            "[opt.yaw,opt.pitch,opt.zoom,__fyRenderer.backend,__fyRenderer.cpuWorkers,__fyRenderer.elapsed]"));
        await Core.ExecuteScriptAsync("fit()");
        if(!await Poll(ready+" && opt.zoom===1 && opt.yaw===45"))throw new Exception("重置视角失败");
        await Core.ExecuteScriptAsync("studioPrefs.mode='balanced';studioPrefs.nav=false;studioPrefs.save()");
        await Task.Delay(100);
        if(ReadSettings()!="balanced|off")throw new Exception("客户端偏好保存失败");
        await Core.ExecuteScriptAsync("studioPrefs.mode='auto';studioPrefs.nav=true;studioPrefs.save()");
        await Task.Delay(100);
        if(ReadSettings()!="auto|on")throw new Exception("客户端偏好重置失败");
        Program.Log("Saved and restored preferences in isolated test profile");
    }
    async Task CheckTextDisplays()
    {
        string ready="!busy && !updatingTiles && "+StableCheck;
        string visible="source.textCount>0 && scene.textCount===source.textCount && opt.textDisplays && "+
          "!$('textDisplayLine').hidden && $('textDisplays').checked && !scene.skipped.includes('minecraft:text_display')";
        if(await Core.ExecuteScriptAsync(visible)!="true")throw new Exception("文字展示实体总数不符");
        Program.Log("Text display check: "+await Core.ExecuteScriptAsync(
            "[source.textCount,scene.textCount,scene.entities,scene.instances,scene.faceCount,scene.skipped,window.__fyRenderer.backend]"));
        await Core.ExecuteScriptAsync("window.__fyRegular=scene.entities-scene.textCount;window.__fyBlocks=scene.count;$('textDisplays').click()");
        if(!await Poll(ready+" && !opt.textDisplays && !scene.textCount && scene.entities===__fyRegular && scene.count===__fyBlocks"))
            throw new Exception("隐藏文字展示实体失败");
        await Core.ExecuteScriptAsync("$('textDisplays').click()");
        if(!await Poll(ready+" && "+visible+" && "+PixelsCheck))
            throw new Exception("恢复文字展示实体失败");
        await Core.ExecuteScriptAsync("$('textBackground').click()");
        if(!await Poll(ready+" && "+visible+" && !opt.textBackground && "+PixelsCheck))
            throw new Exception("隐藏文字背景失败");
        if(Environment.GetEnvironmentVariable("FY_SMOKE_INK")!="1"){
            await Core.ExecuteScriptAsync("$('textBackground').click()");
            if(!await Poll(ready+" && "+visible+" && opt.textBackground && "+PixelsCheck))
                throw new Exception("恢复文字背景失败");
        }
        Program.Log("Text display toggle OK, background "+await Core.ExecuteScriptAsync("!!opt.textBackground"));
    }
    async Task CheckDisplays()
    {
        string ready="!busy && !updatingTiles && "+StableCheck;
        if(await Core.ExecuteScriptAsync(@"(()=>{
          window.__fySelected=analysis.displayMaterials[0];
          const counted=source.blocks.length;
          const labels=Array.from($('details').querySelectorAll('dt'));
          const actual=labels.find(t=>t.textContent==='实际普通方块');
          const countOK=counted===source.totalBlocks||(
            actual?.nextElementSibling?.textContent===fmt(counted)&&$('stats').textContent.includes(fmt(counted)+' 普通方块'));
          return countOK&&!source.displaySets&&source.displayCount===scene.displays&&
            source.entityCount===source.entities.length&&!$('displayLine').hidden&&
            analysis.displayMaterials.reduce((s,m)=>s+m.n,0)===source.displayCount;
        })()")!="true")throw new Exception("展示实体总数不符");
        if(await Core.ExecuteScriptAsync("analysis.displayMaterials.length===1")=="true"){
            if(await Core.ExecuteScriptAsync("$('displayFilter').hidden && __fySelected.n===source.displayCount && !opt.displayType")!="true")
                throw new Exception("单一展示材质的数量或筛选状态不符");
            Program.Log("Single display material: "+await Core.ExecuteScriptAsync("[__fySelected.b.name,__fySelected.n]"));
        }else{
            await Core.ExecuteScriptAsync("$('displayType').value=__fySelected.b.name;$('displayType').onchange()");
            if(!await Poll(ready)||await Core.ExecuteScriptAsync(
                "scene.displays===__fySelected.n && opt.displayType===__fySelected.b.name && !$('save').disabled")!="true")
                throw new Exception("展示材质筛选不符");
            Program.Log("Selected display material: "+await Core.ExecuteScriptAsync(
                "[opt.displayType,scene.displays,source.displayCount,scene.displayMode,window.__fyRenderer.backend]"));
            await Core.ExecuteScriptAsync("$('displayType').value='';$('displayType').onchange()");
            if(!await Poll(ready)||await Core.ExecuteScriptAsync("scene.displays===source.displayCount")!="true")
                throw new Exception("未恢复全部材质");
        }
        await Core.ExecuteScriptAsync(@"(()=>{
          const region=source.regions.find(r=>r.entityMin&&r.entityMax);
          window.__fySlice=region?Math.floor((region.entityMin[0]+region.entityMax[0])/2):0;
          updateScene({cutAxis:'x',cutMode:'only',cut:__fySlice});
        })()");
        if(!await Poll(ready)||await Core.ExecuteScriptAsync(
            "scene.displays>0 && scene.displays<source.displayCount && opt.cut===__fySlice")!="true")
            throw new Exception("展示实体剖切失败");
        Program.Log("Display slice: "+await Core.ExecuteScriptAsync("[scene.displays,scene.count,scene.displayMode]"));
        await Core.ExecuteScriptAsync("updateScene({cut:null,cutAxis:'y',cutMode:'below'})");
        if(!await Poll(ready)||await Core.ExecuteScriptAsync("scene.displays===source.displayCount")!="true")
            throw new Exception("未恢复全部层");
        await Core.ExecuteScriptAsync("$('displays').click()");
        if(!await Poll("!busy && !updatingTiles")||await Core.ExecuteScriptAsync(
            "!scene.displays && !opt.displays && (scene.count>0 || $('save').disabled)")!="true")
            throw new Exception("展示实体隐藏失败");
        if(await Core.ExecuteScriptAsync("scene.count>0")=="true"&&!await Poll(ready))throw new Exception("普通方块未就绪");
        await Core.ExecuteScriptAsync("$('displays').click()");
        if(!await Poll(ready)||await Core.ExecuteScriptAsync(
            "scene.displays===source.displayCount && opt.displays && !$('save').disabled && "+PixelsCheck)!="true")
            throw new Exception("展示实体恢复失败");
        Program.Log("All display entities restored: "+await Core.ExecuteScriptAsync(
            "[scene.displays,scene.count,scene.displayMode,window.__fyRenderer.backend]"));
    }
    async Task CheckRepeatedLayers()
    {
        bool many=await Core.ExecuteScriptAsync("!$('findRegion').hidden")=="true";
        if(many){
            if(await Core.ExecuteScriptAsync(@"(()=>{
                $('findRegion').click();
                const list=$('regionMatches'),s=$('regionSearch');
                list.scrollTop=list.scrollHeight;list.onscroll();
                const last=document.getElementById('reg-'+(source.regions.length-1));
                if(!last||list.querySelectorAll('[data-region]').length>25)return false;
                s.value='#0';s.oninput();
                if(list.querySelector('[data-region]'))return false;
                s.value=source.regions[0].name;s.oninput();
                if(!document.getElementById('reg-0'))return false;
                s.value='';s.oninput();return true;
            })()")!="true")throw new Exception("子区域滚动或名称搜索失败");
            await Task.Delay(160);
            using(var shot=File.Create(Path.Combine(Program.Root,"regions.png")))
                await Core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,shot);
            await Core.ExecuteScriptAsync("$('regionClose').click()");
            Program.Log("Region list: scroll, name filter and empty search validated");
        }else if(await Core.ExecuteScriptAsync("$('region').length===source.regions.length+1")!="true")
            throw new Exception("未完整读入区域菜单");
        await Core.ExecuteScriptAsync("tab('meta');$('details').scrollIntoView({block:'end',behavior:'instant'})");
        await Task.Delay(220);
        using(var shot=File.Create(Path.Combine(Program.Root,"metadata.png")))
            await Core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,shot);
        await Core.ExecuteScriptAsync("tab('render');window.__savedCount=scene.count");
        foreach(string step in new string[]{"0","source.regions.length-1","-1"}){
            if(many){
                if(await Core.ExecuteScriptAsync(@"(i=>{
                    $('findRegion').click();
                    if(i<0){$('regionAll').click();return true}
                    const s=$('regionSearch');s.value='#'+(i+1);s.oninput();
                    const row=$('regionMatches').querySelector('[data-region]');
                    if(!row||Number(row.dataset.region)!==i)return false;
                    if(i===0)s.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));else row.click();
                    return !$('regionPicker').open;
                })("+step+")")!="true")throw new Exception("子区域序号搜索或选择失败");
            }else await Core.ExecuteScriptAsync("$('region').value=String("+step+");$('region').onchange();true");
            if(!await Poll(StableCheck)||await Core.ExecuteScriptAsync(
                "opt.region==="+step+" && scene.count===(opt.region===-1?__savedCount:analysis.counts[opt.region])")!="true")
                throw new Exception("区域方块数未匹配");
            Program.Log("Region [index, count]: "+await Core.ExecuteScriptAsync("[opt.region,scene.count]"));
        }
        if(await Core.ExecuteScriptAsync("scene.repeat>1")=="true")
        foreach(string step in new string[]{"{cut:analysis.lo,cutMode:'only'}",
            "{cut:Math.floor((analysis.lo+analysis.hi)/2),cutMode:'below'}","{cut:null}"}){
            await Core.ExecuteScriptAsync("updateScene("+step+");true");
            if(!await Poll(StableCheck)||await Core.ExecuteScriptAsync(
                "scene.count===(opt.cut==null?__savedCount:__savedCount/(analysis.hi-analysis.lo+1)*(opt.cut-analysis.lo+1))")!="true")
                throw new Exception("剖切方块数未匹配");
            Program.Log("Section [level, count]: "+await Core.ExecuteScriptAsync("[opt.cut,scene.count]"));
        }
        await Core.ExecuteScriptAsync("delete window.__savedCount");
    }
    async Task OpenLaunchFile(string path)
    {
        if(!String.Equals(Path.GetExtension(path),".litematic",StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("请拖入一个 .litematic 文件。");
        path=Path.GetFullPath(path);
        var size=new FileInfo(path).Length;
        if(size<=0 || size>FileLimit)throw new InvalidDataException("请选择 256 GiB 以内的非空投影。");
        if(Core.Source!=MainPage)throw new InvalidOperationException("本地界面尚未就绪。");
        try{
            var handle=Core.Environment.CreateWebFileSystemFileHandle(path,CoreWebView2FileSystemHandlePermission.ReadOnly);
            if(await Core.ExecuteScriptAsync(FileHandler)!="true" || Core.Source!=MainPage)
                throw new InvalidOperationException("初始化文件导入接口失败。");
            Core.PostWebMessageAsJson("\"fy-launch-file\"",new List<object>{handle});
            Program.Log("Read-only File handle, bytes "+size);
            return;
        }catch(NotImplementedException){Program.Log("Using shared buffer compatibility path");}
        catch(NotSupportedException){Program.Log("Using shared buffer compatibility path");}
        using(var src=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read,65536,
                                     FileOptions.Asynchronous|FileOptions.SequentialScan)){
            if(src.Length<=0 || src.Length>FileLimit)throw new InvalidDataException("请选择 256 GiB 以内的非空投影。");
            if(await Core.ExecuteScriptAsync(DragHandler)!="true")throw new InvalidOperationException("初始化文件导入接口失败。");
            string name=Convert.ToBase64String(Encoding.UTF8.GetBytes(Path.GetFileName(path)));
            var scratch=new byte[256*1024];
            // WebView2 holds a reference until JavaScript releases the shared memory.
            // Wait for each acknowledgment to keep a single part in flight.
            for(int index=0;src.Position<src.Length;index++){
                int remaining=(int)Math.Min(PartSize,src.Length-src.Position);
                using(var buffer=Core.Environment.CreateSharedBuffer((ulong)remaining)){
                    using(var dst=buffer.OpenStream()){
                        while(remaining>0){
                            int n=await src.ReadAsync(scratch,0,Math.Min(scratch.Length,remaining));
                            if(exiting||IsDisposed)return;
                            if(n<=0)throw new EndOfStreamException("投影文件不完整。");
                            dst.Write(scratch,0,n);
                            remaining-=n;
                        }
                    }
                    string last=src.Position==src.Length?"true":"false";
                    string info="{\"name\":\""+name+"\",\"index\":"+index+",\"last\":"+last+"}";
                    var ack=new TaskCompletionSource<bool>();
                    string expected="\"fy-part-"+index+"\"";
                    EventHandler<CoreWebView2WebMessageReceivedEventArgs> onAck=delegate(object sender,CoreWebView2WebMessageReceivedEventArgs args){
                        if(args.Source!=MainPage)return;
                        if(args.WebMessageAsJson==expected)ack.TrySetResult(true);
                        else if(args.WebMessageAsJson=="\"fy-part-error\"")ack.TrySetResult(false);
                    };
                    Core.WebMessageReceived+=onAck;
                    try{
                        Core.PostSharedBufferToScript(buffer,CoreWebView2SharedBufferAccess.ReadOnly,info);
                        if(await Task.WhenAny(ack.Task,Task.Delay(30000))!=ack.Task || !await ack.Task)
                            throw new IOException("向渲染器传输文件失败。请在窗口中重新选择文件。");
                    }finally{
                        if(!exiting&&!IsDisposed)Core.WebMessageReceived-=onAck;
                    }
                    if(exiting||IsDisposed)return;
                }
            }
        }
    }
    async void RestoreDemo()
    {
        try{await Core.ExecuteScriptAsync("if(!scene&&!busy)acceptFile()");}catch{}
    }
    async void OnLoaded(object sender,CoreWebView2NavigationCompletedEventArgs args)
    {
        Program.Log("Navigation result "+args.WebErrorStatus);
        if(IsDisposed||exiting)return;
        if(!args.IsSuccess){Finish(4,"无法载入本地投影界面。"+args.WebErrorStatus);return;}
        try{
            if(!sampleTimer.Enabled){
                // In an isolated memory check, catch short allocations during
                // PNG export. The interactive sampling interval remains 1 s.
                sampleTimer.Interval=Program.Smoke&&Environment.GetEnvironmentVariable("FY_SMOKE_MEMORY")=="1"?100:1000;
                sampleTimer.Tick+=SampleUsage;
                sampleTimer.Start();
                SampleUsage(this,EventArgs.Empty);
            }
            if(launchScript!=null){
                Core.RemoveScriptToExecuteOnDocumentCreated(launchScript);launchScript=null;
            }
            if(!Program.Smoke)view.Focus();
            if(recoveryNotice!=null){
                if(!await Poll(ReadyCheck)){Finish(4,"无法恢复渲染界面，请重新启动方映。");return;}
                await Core.ExecuteScriptAsync("message('"+recoveryNotice+"',true)");
                recoveryNotice=null;
                return;
            }
            if(!Program.Smoke&&Program.InputFile==null)return;
            if(!await Poll(Program.InputFile==null?ReadyCheck:"window.__fyCanOpen===true")){
                Finish(4,"内置渲染器未就绪。");return;
            }
            Program.Log(Program.InputFile==null?"Demo loaded":"Ready for direct file open");
            if(Program.Smoke)Program.Log("Local APIs [secure, GPU, clipboard, content check]: "+
              await Core.ExecuteScriptAsync("[isSecureContext,!!navigator.gpu,!!navigator.clipboard?.write,!!crypto.subtle]"));
            if(Program.Smoke)Program.Log("Page timing [response,DOM,load,ready]: "+
              await Core.ExecuteScriptAsync("(()=>{let n=performance.getEntriesByType('navigation')[0];return [n.responseEnd,n.domContentLoadedEventEnd,n.loadEventEnd,performance.now()]})()"));
            if(Program.InputFile!=null){
                if(Program.Smoke&&Environment.GetEnvironmentVariable("FY_SMOKE_CPU")=="1")
                    await Core.ExecuteScriptAsync("$('hdMode').value='cpu'");
                await OpenLaunchFile(Program.InputFile);
                if(!Program.Smoke)return;
                if(!await Poll("typeof window.__fyImported==='boolean'")||await Core.ExecuteScriptAsync("window.__fyImported")!="true"){
                    Finish(5,"启动文件导入失败");return;
                }
                Program.Log("Input file imported [bytes, NBT bytes, regions, volume, total blocks, visible range, faces, display entities, visible displays]: "+
                  await Core.ExecuteScriptAsync("[source.fileBytes,source.nbtBytes,source.regions.length,source.volume,source.blocks.length,scene.count,scene.faceCount,source.displayCount,scene.displays||0]"));
            }
            if(!await Poll(StableCheck)){Finish(5,"高清预览未完成");return;}
            if(!await Poll(PixelsCheck)){Finish(5,"画布无像素");return;}
            Program.Log("Stable canvas pixels OK");
            if(SmokeFast){
                string ok=await Core.ExecuteScriptAsync("studioPrefs.mode==='fast' && !studioPrefs.nav && document.getElementById('cacheMode').value==='fast'");
                if(ok!="true"||ReadSettings()!="fast|off")throw new Exception("极速模式偏好恢复失败");
                Program.Log("Fast preference restored in client");
            }
            Program.Log("Load profile and first view: "+await Core.ExecuteScriptAsync("[scene.profile,window.__fyRenderer]"));
            if(Program.Smoke&&Environment.GetEnvironmentVariable("FY_SMOKE_OPEN")=="1"){
                Finish(0,"Startup and first HD image validated");return;
            }
            if(await Core.ExecuteScriptAsync(RotateOnce)!="true" || !await Poll(RotatedCheck)){
                Finish(5,"旋转后角度或高清预览未就绪");return;
            }
            if(!await Poll(PixelsCheck)){Finish(5,"旋转后画布无像素");return;}
            Program.Log("Rotated and validated stable pixels [yaw,width,height,elapsed ms incl. polling]: "+
                await Core.ExecuteScriptAsync("[window.__fySmokeYaw,document.getElementById('poster').width,document.getElementById('poster').height,Math.round(performance.now()-window.__fySmokeStart)]"));
            Program.Log("WebGL diagnostic: "+await Core.ExecuteScriptAsync(GraphicsCheck));
            Program.Log("After rotation: "+await Core.ExecuteScriptAsync("window.__fyRenderer"));
            if(Program.Smoke){
                if(await Core.ExecuteScriptAsync("!!scene.picture")=="true"){
                    await Core.ExecuteScriptAsync("fit()");
                    if(!await Poll(StableCheck+" && opt.yaw===180 && opt.pitch===0 && !opt.dual && "+PixelsCheck))
                        throw new Exception("正面投影视角未恢复");
                }
                for(int n=0;n<50&&lastSample<2;n++)await Task.Delay(100);
                string oversize=Environment.GetEnvironmentVariable("FY_SMOKE_OVERSIZE");
                if(!String.IsNullOrEmpty(oversize))await CheckReadGuards(oversize);
                if(Environment.GetEnvironmentVariable("FY_SMOKE_LAYERS")=="1")await CheckRepeatedLayers();
                if(Environment.GetEnvironmentVariable("FY_SMOKE_DISPLAYS")=="1")await CheckDisplays();
                if(Environment.GetEnvironmentVariable("FY_SMOKE_TEXT")=="1")await CheckTextDisplays();
                if(Environment.GetEnvironmentVariable("FY_SMOKE_GRID")=="1")await CheckGrid();
                if(Environment.GetEnvironmentVariable("FY_SMOKE_MOTION")=="1")await CheckMotion();
                if(Environment.GetEnvironmentVariable("FY_SMOKE_CAMERA")=="1")await CheckCamera();
                int requestedZoom;
                if(Int32.TryParse(Environment.GetEnvironmentVariable("FY_SMOKE_ZOOM"),out requestedZoom)
                    && requestedZoom>0 && requestedZoom<=256){
                    if(Environment.GetEnvironmentVariable("FY_SMOKE_ISO")=="1"){
                        await Core.ExecuteScriptAsync("Object.assign(opt,{dual:false,singleWide:true});fit()");
                        if(!await Poll(StableCheck+" && !opt.dual && opt.singleWide && opt.zoom===1 && opt.yaw===45 && "+PixelsCheck))
                            throw new Exception("无法恢复单视图等轴视角");
                    }
                    await Core.ExecuteScriptAsync("document.querySelector('[data-dual=\"false\"]').click();"+
                        "document.getElementById('zoomPick').click();document.querySelector('[data-zoom=\""+requestedZoom+"\"]').click()");
                    if(!await Poll(StableCheck+" && document.getElementById('zoom').textContent==='"+(requestedZoom*100)+"%'") ||
                        !await Poll(PixelsCheck)){Finish(5,"缩放后预览验证失败");return;}
                    Program.Log("Zoomed single view: "+await Core.ExecuteScriptAsync("[opt.zoom,window.__fyRenderer]"));
                    Program.Log("Camera and dimensions: "+await Core.ExecuteScriptAsync("[opt.yaw,opt.pitch,opt.zoom,opt.singleWide,opt.pan,viewLayout.width,viewLayout.top,dimensions(opt,4096)]"));
                    await Task.Delay(180);
                    using(var detail=File.Create(Path.Combine(Program.Root,"detail.png")))
                        await Core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,detail);
                    await Core.ExecuteScriptAsync("document.getElementById('zoomPick').click()");
                    await Task.Delay(180);
                    using(var menu=File.Create(Path.Combine(Program.Root,"zoom.png")))
                        await Core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,menu);
                    await Core.ExecuteScriptAsync("document.getElementById('zoomPick').click()");
                }
                if(Environment.GetEnvironmentVariable("FY_SMOKE_TRANSPARENT")=="1"){
                    await Core.ExecuteScriptAsync("document.querySelector('[data-bg=transparent]').click()");
                    if(!await Poll(StableCheck+" && opt.bg==='transparent'"))throw new Exception("无法切换透明背景");
                }
                int requestedWidth;
                if(Int32.TryParse(Environment.GetEnvironmentVariable("FY_SMOKE_WIDTH"),out requestedWidth)
                    && (requestedWidth==2048||requestedWidth==4096||requestedWidth==8192))smokeWidth=requestedWidth;
                await Core.ExecuteScriptAsync("document.querySelector('[data-width=\""+smokeWidth+"\"]').click()");
                await Task.Delay(1600);
                Program.Log("Performance strip: "+await Core.ExecuteScriptAsync(
                    "document.getElementById('perfStrip')?.innerText"));
                await Core.ExecuteScriptAsync("document.getElementById('perfStrip')?.click()");
                await Task.Delay(200);
                using(var shot=File.Create(Path.Combine(Program.Root,"monitor.png")))
                    await Core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,shot);
                if(Environment.GetEnvironmentVariable("FY_SMOKE_MEMORY")=="1"){
                    Program.Log("Dedicated VRAM panel sample peak: "+await Core.ExecuteScriptAsync(
                        "document.getElementById('vramPeak').textContent"));
                    if(await Core.ExecuteScriptAsync(
                        "document.getElementById('resetVramPeak').click();document.getElementById('vramPeak').textContent==='—'")!="true")
                        throw new Exception("专用显存峰值重置失败");
                    Program.Log("Peak reset OK");
                }
                await Core.ExecuteScriptAsync("document.getElementById('perfClose')?.click()");
            }
            await Core.ExecuteScriptAsync("document.getElementById('save').click()");
        }catch(Exception ex){
            Program.Log(ex.ToString());
            if(Program.Smoke)Finish(5,ex.Message);
            else if(!IsDisposed){
                RestoreDemo();
                Program.Alert("打开投影失败。\r\n"+ex.Message);
            }
        }
    }
    void SaveAs(object sender,CoreWebView2DownloadStartingEventArgs args)
    {
        args.Handled=true;
        var wait=args.GetDeferral();
        // Showing a modal dialog directly in a WebView2 callback would cause reentrancy.
        BeginInvoke(new Action(async delegate{
            try{
                if(Program.Smoke)Program.Log("PNG profile: "+await Core.ExecuteScriptAsync("window.__fyExport"));
                string name=Path.GetFileName(args.ResultFilePath);
                string ext=Path.GetExtension(name).ToLowerInvariant();
                if((ext!=".png"&&ext!=".csv") || !args.DownloadOperation.Uri.StartsWith("blob:"+UriRoot,StringComparison.Ordinal)){
                    args.Cancel=true;if(Program.Smoke)Finish(7,"Unexpected download "+name);return;
                }
                string target;
                if(Program.Smoke)target=Path.Combine(Program.Root,"render-check.png");
                else using(var dialog=new SaveFileDialog()){
                    dialog.Title=ext==".png"?"保存渲染图":"保存方块统计";
                    dialog.FileName=name;
                    dialog.Filter=ext==".png"?"PNG 图片 (*.png)|*.png":"CSV 表格 (*.csv)|*.csv";
                    dialog.DefaultExt=ext.Substring(1);dialog.OverwritePrompt=true;
                    dialog.RestoreDirectory=true;
                    if(dialog.ShowDialog(this)!=DialogResult.OK){args.Cancel=true;return;}
                    if(!String.Equals(Path.GetExtension(dialog.FileName),ext,StringComparison.OrdinalIgnoreCase)){
                        args.Cancel=true;Program.Alert("文件扩展名应为 "+ext);return;
                    }
                    target=dialog.FileName;
                }
                args.ResultFilePath=target;
                var download=args.DownloadOperation;
                download.StateChanged+=delegate{
                    if(exiting||IsDisposed)return;
                    if(download.State==CoreWebView2DownloadState.Completed && Program.Smoke){
                        try{
                            using(var png=Image.FromFile(target)){
                                if(png.Width!=smokeWidth||png.Height<100)throw new InvalidDataException("Unexpected PNG size");
                                Finish(0,"Validated exported PNG "+png.Width+" x "+png.Height);
                            }
                        }catch(Exception ex){Finish(8,ex.Message);}
                    }else if(download.State==CoreWebView2DownloadState.Interrupted){
                        if(Program.Smoke)Finish(8,"PNG download interrupted: "+download.InterruptReason);
                        else BeginInvoke(new Action(delegate{Program.Alert("导出未完成。请检查保存位置或磁盘空间。");}));
                    }
                };
            }catch(Exception ex){
                args.Cancel=true;
                if(Program.Smoke)Finish(8,ex.Message);else Program.Alert("保存失败。\r\n"+ex.Message);
            }finally{wait.Complete();}
        }));
    }
    void Finish(int code,string info)
    {
        if(exiting||IsDisposed)return;
        exiting=true;
        Program.Result=code;Program.Log(info);
        BeginInvoke(new Action(delegate{
            if(code!=0&&!Program.Smoke)Program.Alert(info);
            Close();
        }));
    }
    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        exiting=true;watchdog.Stop();watchdog.Dispose();
        sampleTimer.Stop();sampleTimer.Dispose();sampler.Dispose();
        base.OnFormClosing(e);
    }
}
