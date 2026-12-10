package com.vinphoto.app;
import android.app.*;
import android.content.*;
import android.os.*;
import android.view.*;
import android.widget.*;

public final class MainActivity extends Activity {
  private PhotoEngine engine;
  private FrameLayout root;
  @Override public void onCreate(Bundle saved){
    super.onCreate(saved);getWindow().setStatusBarColor(0xff101412);getWindow().setNavigationBarColor(0xff101412);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    root=new FrameLayout(this);root.setBackgroundColor(0xff101412);
    if(Build.VERSION.SDK_INT>=30){getWindow().setDecorFitsSystemWindows(false);root.setOnApplyWindowInsetsListener((view,insets)->{android.graphics.Insets bars=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()),keyboard=insets.getInsets(WindowInsets.Type.ime());view.setPadding(bars.left,bars.top,bars.right,Math.max(bars.bottom,keyboard.bottom));return insets;});root.requestApplyInsets();}
    setContentView(root);engine=PhotoEngine.get(this);engine.attach(this,root);
  }
  @Override protected void onResume(){super.onResume();if(engine!=null)engine.resume(this);}
  @Override protected void onActivityResult(int request,int result,Intent data){super.onActivityResult(request,result,data);if(engine!=null)engine.activityResult(request,result,data);}
  @Override public void onBackPressed(){if(engine==null||engine.web==null){moveTaskToBack(true);return;}engine.web.evaluateJavascript("(()=>{const dialog=document.querySelector('.photo-dialog[open]');if(dialog){dialog.close();return true}if(window.VinPhoto&&document.getElementById('home').hidden){VinPhoto.showHome();return true}return false})()",value->{if(!"true".equals(value))moveTaskToBack(true);});}
  void requestTaskNotifications(){if(Build.VERSION.SDK_INT>=33&&checkSelfPermission("android.permission.POST_NOTIFICATIONS")!=android.content.pm.PackageManager.PERMISSION_GRANTED&&!getPreferences(0).getBoolean("notificationAsked",false)){getPreferences(0).edit().putBoolean("notificationAsked",true).apply();requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},50);}}
  void showEngineFailure(){root.removeAllViews();LinearLayout box=new LinearLayout(this);box.setOrientation(LinearLayout.VERTICAL);box.setGravity(Gravity.CENTER);box.setPadding(28,28,28,28);TextView text=new TextView(this);text.setTextColor(0xffeef3ed);text.setTextSize(16);text.setText("照片处理组件已停止。重新打开后可恢复已保存的任务。\n可减少照片张数或降低处理尺寸后重试。");box.addView(text);Button retry=new Button(this);retry.setText("重新打开");retry.setOnClickListener(view->{PhotoEngine.reset(this);recreate();});box.addView(retry);root.addView(box);}
  @Override protected void onDestroy(){if(engine!=null)engine.detach(this);super.onDestroy();}
}
