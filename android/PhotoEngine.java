package com.vinphoto.app;

import android.app.*;
import android.content.*;
import android.net.Uri;
import android.os.*;
import android.provider.DocumentsContract;
import android.util.Base64;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.util.*;
import java.lang.ref.WeakReference;
import org.json.JSONObject;

public final class PhotoEngine {
  private static PhotoEngine shared;
  static PhotoEngine get(Context context){if(shared==null)shared=new PhotoEngine(context.getApplicationContext());return shared;}
  static PhotoEngine peek(){return shared;}
  static void reset(Context context){if(shared!=null&&shared.web!=null)shared.web.destroy();shared=null;}
  final Context app;
  final MutableContextWrapper context;
  final Handler handler=new Handler(Looper.getMainLooper());
  private WeakReference<MainActivity> host=new WeakReference<>(null);
  volatile int running=0,queued=0,progress=0;
  volatile String label="照片任务",backgroundState="idle";
  volatile boolean workRequested=false;
  private static final String HOST="appassets.androidplatform.net";
  private static final int PICK=10,SAVE=11;
  private static final long MAX_SAVE=2147483647L;
  WebView web;
  private ValueCallback<Uri[]> picker;
  private String jobId="",jobStatus="unknown";
  private long expectedBytes,savedBytes;
  private OutputStream saveStream;
  private Uri saveUri;
  private boolean closing;

  private PhotoEngine(Context application){
    app=application;context=new MutableContextWrapper(app);web=new WebView(context);web.setBackgroundColor(0xff101412);web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT,false);
    WebSettings settings=web.getSettings();settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);settings.setDatabaseEnabled(true);
    settings.setAllowFileAccess(false);settings.setAllowContentAccess(true);settings.setAllowFileAccessFromFileURLs(false);settings.setAllowUniversalAccessFromFileURLs(false);
    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);settings.setUseWideViewPort(true);settings.setLoadWithOverviewMode(true);
    settings.setMediaPlaybackRequiresUserGesture(true);CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
    web.addJavascriptInterface(new FileBridge(),"VinPhotoFiles");web.addJavascriptInterface(new BackgroundBridge(),"VinPhotoBackground");
    web.setWebViewClient(new WebViewClient(){
      @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){
        Uri uri=request.getUrl();
        if("https".equals(uri.getScheme())&&HOST.equals(uri.getHost())&&uri.getUserInfo()==null&&(uri.getPort()==-1||uri.getPort()==443)){
          String path=uri.getPath();
          if(path==null)return missing();
          if("/".equals(path))path="/index.html";
          String mime;
          if("/index.html".equals(path))mime="text/html";
          else if(path.matches("/photo-tools/(metadata-worker|pixels-worker|photo-tools|exiftool/index)\\.js"))mime="text/javascript";
          else if("/photo-tools/photo-tools.css".equals(path))mime="text/css";
          else if("/photo-tools/exiftool/runtime.wasm".equals(path))mime="application/wasm";
          else return missing();
          try{Map<String,String> headers=new HashMap<>();headers.put("Cache-Control","no-cache");headers.put("Access-Control-Allow-Origin","https://"+HOST);return new WebResourceResponse(mime,"application/wasm".equals(mime)?null:"UTF-8",200,"OK",headers,app.getAssets().open(path.substring(1)));}catch(IOException e){return missing();}
        }
        if("http".equals(uri.getScheme())||"https".equals(uri.getScheme())||"file".equals(uri.getScheme()))return missing();
        return null;
      }
      @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){
        Uri uri=request.getUrl();String scheme=uri.getScheme();
        if("https".equals(scheme)&&HOST.equals(uri.getHost())&&uri.getUserInfo()==null&&(uri.getPort()==-1||uri.getPort()==443))return false;
        if("about".equals(scheme)||"blob".equals(scheme)||"data".equals(scheme))return false;
        return true;
      }
      @Override public void onReceivedError(WebView view,WebResourceRequest request,WebResourceError error){if(request.isForMainFrame())toast("页面未能打开，请重新启动 VinPhoto");}
      @Override public boolean onRenderProcessGone(WebView view,RenderProcessGoneDetail detail){
        synchronized(PhotoEngine.this){cleanup();jobStatus="cancelled";}
        ViewParent parent=view.getParent();if(parent instanceof ViewGroup)((ViewGroup)parent).removeView(view);view.destroy();if(web==view)web=null;
        workRequested=false;app.stopService(new Intent(app,PhotoTaskService.class));MainActivity activity=host.get();if(activity!=null)activity.showEngineFailure();return true;
      }
    });
    web.setWebChromeClient(new WebChromeClient(){
      @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
        if(picker!=null)picker.onReceiveValue(null);picker=callback;
        Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).putExtra(Intent.EXTRA_ALLOW_MULTIPLE,params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE);
        String[] accepted=params.getAcceptTypes();if(accepted!=null&&accepted.length==1&&"image/*".equals(accepted[0]))intent.setType("image/*");
        try{startActivityForResult(intent,PICK);}catch(ActivityNotFoundException e){intent.setAction(Intent.ACTION_GET_CONTENT);try{startActivityForResult(intent,PICK);}catch(Exception failed){failPicker();}}catch(Exception e){failPicker();}return true;
      }
      @Override public void onPermissionRequest(PermissionRequest request){request.deny();}
      @Override public boolean onJsAlert(WebView view,String url,String message,JsResult result){if(host.get()==null){result.confirm();return true;}new AlertDialog.Builder(requireActivity()).setMessage(message).setPositiveButton("确定",(d,w)->result.confirm()).setOnCancelListener(d->result.cancel()).show();return true;}
      @Override public boolean onJsConfirm(WebView view,String url,String message,JsResult result){if(host.get()==null){result.cancel();return true;}new AlertDialog.Builder(requireActivity()).setMessage(message).setPositiveButton("确定",(d,w)->result.confirm()).setNegativeButton("取消",(d,w)->result.cancel()).setOnCancelListener(d->result.cancel()).show();return true;}
    });
    web.setDownloadListener((url,agent,disposition,type,length)->toast("请使用工具里的“下载成片”保存导出文件"));
    web.loadUrl("https://"+HOST+"/index.html");
  }

  private static WebResourceResponse missing(){return new WebResourceResponse("text/plain","UTF-8",404,"Not Found",null,new ByteArrayInputStream(new byte[0]));}
  private void toast(String text){runOnUiThread(()->{if(!closing)Toast.makeText(app,text,Toast.LENGTH_LONG).show();});}
  private void failPicker(){if(picker!=null){picker.onReceiveValue(null);picker=null;}toast("无法打开系统文件选择器，请检查文件管理器是否可用");}
  private void cleanup(){
    if(saveStream!=null)try{saveStream.close();}catch(IOException ignored){}saveStream=null;
    if(saveUri!=null)try{DocumentsContract.deleteDocument(app.getContentResolver(),saveUri);}catch(Exception ignored){}saveUri=null;
    savedBytes=0;
  }
  public final class FileBridge {
    @JavascriptInterface public String begin(String name,String mime,long bytes){
      final String id;
      synchronized(PhotoEngine.this){
        if(closing||bytes<0||bytes>MAX_SAVE||"choosing".equals(jobStatus)||"ready".equals(jobStatus))return "";
        cleanup();id=UUID.randomUUID().toString();jobId=id;jobStatus="choosing";expectedBytes=bytes;
      }
      final String safeName=(name==null?"VinPhoto-export":name).replaceAll("[\\\\/\\x00-\\x1f]","_");
      final String safeMime=mime!=null&&mime.matches("[a-zA-Z0-9.+_-]+/[a-zA-Z0-9.+_-]+")?mime:"application/octet-stream";
      runOnUiThread(()->{try{Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(safeMime).putExtra(Intent.EXTRA_TITLE,safeName.isEmpty()?"VinPhoto-export":safeName.substring(0,Math.min(safeName.length(),150)));startActivityForResult(intent,SAVE);}catch(Exception e){synchronized(PhotoEngine.this){if(id.equals(jobId))jobStatus="error";}}});return id;
    }
    @JavascriptInterface public String state(String id){synchronized(PhotoEngine.this){return id!=null&&id.equals(jobId)?jobStatus:"unknown";}}
    @JavascriptInterface public boolean append(String id,long offset,String encoded){
      synchronized(PhotoEngine.this){
        if(id==null||!id.equals(jobId)||!"ready".equals(jobStatus)||saveStream==null||offset!=savedBytes||encoded==null||encoded.length()>350000)return false;
        try{byte[] bytes=Base64.decode(encoded,Base64.DEFAULT);if(bytes.length>262144||savedBytes+bytes.length>expectedBytes||savedBytes+bytes.length>MAX_SAVE)return false;saveStream.write(bytes);savedBytes+=bytes.length;return true;}catch(Exception e){jobStatus="error";return false;}
      }
    }
    @JavascriptInterface public boolean finish(String id){
      synchronized(PhotoEngine.this){
        if(id==null||!id.equals(jobId)||!"ready".equals(jobStatus)||saveStream==null||savedBytes!=expectedBytes)return false;
        try{saveStream.flush();saveStream.close();saveStream=null;saveUri=null;jobStatus="done";toast("文件已保存");return true;}catch(IOException e){jobStatus="error";cleanup();return false;}
      }
    }
    @JavascriptInterface public void abort(String id){synchronized(PhotoEngine.this){if(id!=null&&id.equals(jobId)&&!"done".equals(jobStatus)){cleanup();jobStatus="cancelled";}}}
  }
  void activityResult(int request,int result,Intent data){
    if(request==PICK&&picker!=null){Uri[] uris=null;if(result==Activity.RESULT_OK&&data!=null){if(data.getClipData()!=null){int count=data.getClipData().getItemCount();uris=new Uri[count];for(int i=0;i<count;i++)uris[i]=data.getClipData().getItemAt(i).getUri();}else if(data.getData()!=null)uris=new Uri[]{data.getData()};}picker.onReceiveValue(uris);picker=null;}
    if(request==SAVE){synchronized(this){if(!"choosing".equals(jobStatus))return;if(result!=Activity.RESULT_OK||data==null||data.getData()==null){jobStatus="cancelled";return;}saveUri=data.getData();try{saveStream=app.getContentResolver().openOutputStream(saveUri,"w");if(saveStream==null)throw new IOException("无法打开保存位置");jobStatus="ready";}catch(Exception e){jobStatus="error";cleanup();}}}
  }
  void attach(MainActivity activity,FrameLayout container){host=new WeakReference<>(activity);context.setBaseContext(activity);if(web==null){activity.showEngineFailure();return;}ViewParent parent=web.getParent();if(parent instanceof ViewGroup)((ViewGroup)parent).removeView(web);container.addView(web,new FrameLayout.LayoutParams(-1,-1));web.onResume();web.resumeTimers();}
  void resume(MainActivity activity){host=new WeakReference<>(activity);if(web!=null){web.onResume();web.resumeTimers();web.evaluateJavascript("window.VinPhoto?.refresh()",null);}}
  void detach(MainActivity activity){if(host.get()==activity){host.clear();if(web!=null){ViewParent parent=web.getParent();if(parent instanceof ViewGroup)((ViewGroup)parent).removeView(web);}context.setBaseContext(app);}if(picker!=null){picker.onReceiveValue(null);picker=null;}synchronized(this){if("choosing".equals(jobStatus)){cleanup();jobStatus="cancelled";}}}
  private MainActivity requireActivity(){MainActivity activity=host.get();if(activity==null||activity.isFinishing())throw new IllegalStateException("请回到 VinPhoto 后选择保存位置");return activity;}
  private void runOnUiThread(Runnable runnable){handler.post(runnable);}
  private void startActivityForResult(Intent intent,int code){requireActivity().startActivityForResult(intent,code);}
  void pauseForSystemLimit(){workRequested=false;if(web!=null)web.evaluateJavascript("window.VinPhoto&&VinPhoto.backgroundTimeout()",null);}
  public final class BackgroundBridge {
    @JavascriptInterface public String ready(){return backgroundState;}
    @JavascriptInterface public void update(String value){try{JSONObject state=new JSONObject(value);int nextRunning=Math.max(0,state.optInt("running")),nextQueued=Math.max(0,state.optInt("queued"));String nextLabel=state.optString("label","照片任务");int nextProgress=Math.max(0,Math.min(100,state.optInt("progress")));handler.post(()->{
      running=nextRunning;queued=nextQueued;label=nextLabel;progress=nextProgress;boolean needed=running>0||queued>0;
      if(needed&&!workRequested){workRequested=true;backgroundState="pending";try{MainActivity activity=host.get();if(activity!=null)activity.requestTaskNotifications();Intent intent=new Intent(app,PhotoTaskService.class);if(Build.VERSION.SDK_INT>=26)app.startForegroundService(intent);else app.startService(intent);}catch(Exception error){backgroundState="无法启动后台处理："+error.getMessage();workRequested=false;}}
      else if(!needed&&workRequested){workRequested=false;backgroundState="idle";app.stopService(new Intent(app,PhotoTaskService.class));}
      if(PhotoTaskService.instance!=null)PhotoTaskService.instance.refresh();
    });}catch(Exception ignored){}}
  }
}
