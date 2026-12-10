using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using System.Threading.Tasks;
using System.Threading;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly:System.Reflection.AssemblyTitle("VinPhoto")]
[assembly:System.Reflection.AssemblyProduct("VinPhoto")]
[assembly:System.Reflection.AssemblyCompany("VinPhoto")]
[assembly:System.Reflection.AssemblyVersion("1.3.1.0")]
[assembly:System.Reflection.AssemblyFileVersion("1.3.1.0")]

class VinPhotoWindow : Form {
    readonly WebView2 view=new WebView2();
    readonly string root=AppDomain.CurrentDomain.BaseDirectory;
    readonly string testRoot;
    readonly string profile;
    readonly int port;
    bool allowClose=false,checkingClose=false,ready=false;
    int downloads=0;
    NotifyIcon tray;
    bool explicitExit=false;
    const string Entry="https://vinphoto.local/index.html";
    public VinPhotoWindow(string test,int debugPort) {
        testRoot=test;port=debugPort;
        profile=Path.Combine(testRoot??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"VinPhoto"),"UserData");
        Directory.CreateDirectory(profile);
        Text="VinPhoto";StartPosition=FormStartPosition.CenterScreen;AutoScaleMode=AutoScaleMode.Dpi;
        Rectangle area=Screen.PrimaryScreen.WorkingArea;
        ClientSize=new Size(Math.Min(1280,area.Width-48),Math.Min(860,area.Height-80));
        MinimumSize=new Size(Math.Min(900,area.Width-16),Math.Min(640,area.Height-16));
        BackColor=Color.FromArgb(16,20,18);
        if(testRoot!=null){Opacity=0;ShowInTaskbar=false;}
        string icon=Path.Combine(root,"VinPhoto.ico");if(File.Exists(icon))Icon=new Icon(icon);
        view.Dock=DockStyle.Fill;view.DefaultBackgroundColor=BackColor;Controls.Add(view);
        Shown+=async delegate {await Initialize();};
        FormClosing+=OnClosing;
        FormClosed+=delegate {if(tray!=null)tray.Dispose();view.Dispose();};
        var menu=new ContextMenuStrip();menu.Items.Add("打开 VinPhoto",null,delegate{RestoreWindow();});menu.Items.Add("退出软件",null,delegate{explicitExit=true;Close();});
        tray=new NotifyIcon(){Icon=Icon,Text="VinPhoto",ContextMenuStrip=menu,Visible=false};tray.DoubleClick+=delegate{RestoreWindow();};
        Resize+=delegate{if(testRoot==null&&WindowState==FormWindowState.Minimized)KeepInBackground(false);};
    }
    void RestoreWindow(){Show();WindowState=FormWindowState.Normal;Activate();if(tray!=null)tray.Visible=false;if(testRoot!=null)File.WriteAllText(Path.Combine(testRoot,"background-restored.txt"),"restored");}
    void KeepInBackground(bool notice){if(tray!=null){tray.Visible=true;if(notice){tray.BalloonTipTitle="VinPhoto 继续处理";tray.BalloonTipText="任务仍在后台运行，双击托盘图标可回来查看。";tray.ShowBalloonTip(3500);}}Hide();if(testRoot!=null)File.WriteAllText(Path.Combine(testRoot,"background-hidden.txt"),"background");}
    async Task Initialize() {
        try {
            string browser=File.Exists(Path.Combine(root,"runtime","msedgewebview2.exe"))?Path.Combine(root,"runtime"):null;
            var options=new CoreWebView2EnvironmentOptions();
            options.AdditionalBrowserArguments="--disable-background-networking --disable-component-update --disable-sync"+(port>0?" --remote-debugging-port="+port:"");
            var environment=await CoreWebView2Environment.CreateAsync(browser,profile,options);
            await view.EnsureCoreWebView2Async(environment);
            var core=view.CoreWebView2;
            core.SetVirtualHostNameToFolderMapping("vinphoto.local",Path.Combine(root,"web"),CoreWebView2HostResourceAccessKind.DenyCors);
            core.Settings.AreDefaultContextMenusEnabled=false;core.Settings.AreDevToolsEnabled=testRoot!=null;core.Settings.AreBrowserAcceleratorKeysEnabled=false;core.Settings.IsWebMessageEnabled=testRoot!=null;
            core.PermissionRequested+=delegate(object sender,CoreWebView2PermissionRequestedEventArgs e){e.State=CoreWebView2PermissionState.Deny;};
            core.NewWindowRequested+=delegate(object sender,CoreWebView2NewWindowRequestedEventArgs e){e.Handled=true;};
            core.NavigationStarting+=delegate(object sender,CoreWebView2NavigationStartingEventArgs e){if(!e.Uri.StartsWith(Entry,StringComparison.OrdinalIgnoreCase)&&!e.Uri.StartsWith("blob:")&&!e.Uri.StartsWith("data:")&&e.Uri!="about:blank")e.Cancel=true;};
            core.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
            core.WebResourceRequested+=delegate(object sender,CoreWebView2WebResourceRequestedEventArgs e){Uri uri;if(Uri.TryCreate(e.Request.Uri,UriKind.Absolute,out uri)&&(uri.Scheme=="http"||uri.Scheme=="https")&&uri.Host!="vinphoto.local")e.Response=environment.CreateWebResourceResponse(new MemoryStream(new byte[0]),403,"Offline","Content-Type: text/plain");};
            core.DownloadStarting+=OnDownload;
            core.NavigationCompleted+=delegate(object sender,CoreWebView2NavigationCompletedEventArgs e){
                if(e.IsSuccess){ready=true;return;}
                LogError("页面加载失败："+e.WebErrorStatus);
                if(testRoot==null)MessageBox.Show(this,"无法打开本地界面，请重新安装 VinPhoto。","VinPhoto",MessageBoxButtons.OK,MessageBoxIcon.Error);
            };
            core.ProcessFailed+=delegate(object sender,CoreWebView2ProcessFailedEventArgs e){
                LogError("运行组件中断："+e.ProcessFailedKind+" Exit="+e.ExitCode+" Reason="+e.Reason);
                if(testRoot==null)MessageBox.Show(this,"运行组件已中断，请关闭后重新打开 VinPhoto。已完成的记录会保留。","VinPhoto",MessageBoxButtons.OK,MessageBoxIcon.Error);
            };
            if(testRoot!=null)core.WebMessageReceived+=delegate(object sender,CoreWebView2WebMessageReceivedEventArgs e){if(e.Source.StartsWith(Entry)&&e.TryGetWebMessageAsString()=="vinphoto-test-request-close"){Close();return;}if(e.Source.StartsWith(Entry)&&e.TryGetWebMessageAsString()=="vinphoto-test-restore"){RestoreWindow();return;}if(e.Source.StartsWith(Entry)&&e.TryGetWebMessageAsString()=="vinphoto-test-close"){allowClose=true;Close();}};
            core.Navigate(Entry);
        }catch(Exception error){LogError(error.ToString());if(testRoot==null)MessageBox.Show(this,"无法启动运行组件，请重新安装 VinPhoto。","VinPhoto",MessageBoxButtons.OK,MessageBoxIcon.Error);allowClose=true;Close();}
    }
    void LogError(string message){try{Directory.CreateDirectory(profile);File.AppendAllText(Path.Combine(profile,"startup-error.txt"),DateTime.Now.ToString("s")+" "+message+Environment.NewLine);}catch{}}
    void OnDownload(object sender,CoreWebView2DownloadStartingEventArgs e) {
        var deferral=e.GetDeferral();
        try {
            string name=Path.GetFileName(e.ResultFilePath);if(String.IsNullOrWhiteSpace(name))name="VinPhoto-download";
            e.Handled=true;
            if(testRoot!=null){string target=Path.Combine(testRoot,"downloads");Directory.CreateDirectory(target);e.ResultFilePath=Path.Combine(target,(++downloads).ToString("D3")+"-"+name);}
            else using(var save=new SaveFileDialog()){save.Title="保存文件";save.FileName=name;save.Filter=SaveFilter(name);save.AddExtension=true;save.DefaultExt=Path.GetExtension(name).TrimStart('.');save.RestoreDirectory=true;if(save.ShowDialog(this)!=DialogResult.OK){e.Cancel=true;return;}e.ResultFilePath=save.FileName;}
            string path=e.ResultFilePath;var operation=e.DownloadOperation;
            operation.StateChanged+=delegate {
                if(testRoot!=null&&operation.State==CoreWebView2DownloadState.Completed)File.WriteAllText(path+".completed",operation.BytesReceived.ToString());
                if(operation.State==CoreWebView2DownloadState.Interrupted&&operation.InterruptReason!=CoreWebView2DownloadInterruptReason.UserCanceled){
                    LogError("保存失败："+operation.InterruptReason);
                    if(testRoot==null)MessageBox.Show(this,"文件保存失败，请检查存储空间和目标文件夹后重试。","VinPhoto",MessageBoxButtons.OK,MessageBoxIcon.Error);
                }
            };
        }catch(Exception error){e.Cancel=true;LogError(error.ToString());if(testRoot==null)MessageBox.Show(this,"无法保存文件，请选择其他文件夹后重试。","VinPhoto",MessageBoxButtons.OK,MessageBoxIcon.Error);}
        finally{deferral.Complete();}
    }
    static string SaveFilter(string name) {
        string ext=Path.GetExtension(name).ToLowerInvariant();
        if(ext==".jpg"||ext==".jpeg")return "JPEG 图像 (*.jpg;*.jpeg)|*.jpg;*.jpeg|所有文件 (*.*)|*.*";
        if(ext==".tif"||ext==".tiff")return "TIFF 图像 (*.tif;*.tiff)|*.tif;*.tiff|所有文件 (*.*)|*.*";
        if(ext==".png")return "PNG 图像 (*.png)|*.png|所有文件 (*.*)|*.*";
        if(ext==".json")return "JSON 分组记录 (*.json)|*.json|所有文件 (*.*)|*.*";
        if(ext==".zip")return "ZIP 文件 (*.zip)|*.zip|所有文件 (*.*)|*.*";
        return "所有文件 (*.*)|*.*";
    }
    async void OnClosing(object sender,FormClosingEventArgs e) {
        if(allowClose||!ready)return;e.Cancel=true;if(checkingClose)return;checkingClose=true;
        try {
            string busy=await view.CoreWebView2.ExecuteScriptAsync("!!globalThis.VinPhoto?.hasWork?.()");
            if(busy=="true"&&!explicitExit){KeepInBackground(true);return;}
            if(busy=="true"&&explicitExit&&MessageBox.Show(this,"退出软件将停止当前处理，已保存的任务可在下次打开后重新处理。确定退出？","VinPhoto",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes){explicitExit=false;return;}
            await view.CoreWebView2.ExecuteScriptAsync("globalThis.__vinphotoCloseFlushed=false;(async()=>{if(globalThis.VinPhoto){await VinPhoto.prepareExit();await VinPhoto.flush()}await Promise.allSettled([...(globalThis.VinPhoto?.state.frames.values()||[])].map(f=>{try{return f.contentWindow.__vinTask?.durable?.()}catch{return Promise.resolve()}}))})().finally(()=>globalThis.__vinphotoCloseFlushed=true)");
            for(int retry=0;retry<120;retry++){if(await view.CoreWebView2.ExecuteScriptAsync("globalThis.__vinphotoCloseFlushed===true")=="true")break;await Task.Delay(100);}
            allowClose=true;Close();
        }catch{explicitExit=false;if(testRoot==null){KeepInBackground(false);}else{allowClose=true;Close();}}finally{checkingClose=false;}
    }
}

static class Program {
    [DllImport("user32.dll")]static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    static int PrepareRuntime(){
        try{
            string root=AppDomain.CurrentDomain.BaseDirectory;
            string runtime=Path.Combine(root,"runtime");
            if(!File.Exists(Path.Combine(runtime,"msedgewebview2.exe")))return 2;
            // Required by Microsoft's unpackaged Fixed Version deployment instructions.
            foreach(string sid in new[]{"S-1-15-2-1","S-1-15-2-2"}){
                var acl=Directory.GetAccessControl(runtime);
                acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid),FileSystemRights.ReadAndExecute,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
                Directory.SetAccessControl(runtime,acl);
            }
            return 0;
        }catch{return 1;}
    }
    [STAThread]static int Main(string[] args) {
        if(Array.IndexOf(args,"--prepare-runtime")>=0)return PrepareRuntime();
        string test=null;int port=0;
        foreach(string value in args){if(value.StartsWith("--vinphoto-test-root="))test=Path.GetFullPath(value.Substring(21));if(value.StartsWith("--debug-port="))Int32.TryParse(value.Substring(13),out port);}
        try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}
        Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        Mutex instance=null;
        try{
            if(test==null){bool first;instance=new Mutex(true,@"Local\VinPhoto.Desktop",out first);if(!first){MessageBox.Show("VinPhoto 已在运行，请切换到已打开的窗口。","VinPhoto",MessageBoxButtons.OK,MessageBoxIcon.Information);return 0;}}
            Application.Run(new VinPhotoWindow(test,port));return 0;
        }catch(Exception error){try{MessageBox.Show("无法启动 VinPhoto："+error.Message,"VinPhoto",MessageBoxButtons.OK,MessageBoxIcon.Error);}catch{}return 1;}
        finally{if(instance!=null)instance.Dispose();}
    }
}
