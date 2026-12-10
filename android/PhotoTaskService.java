package com.vinphoto.app;
import android.app.*;
import android.content.*;
import android.os.*;
import android.content.pm.ServiceInfo;

public final class PhotoTaskService extends Service {
  private static final String CHANNEL="vinphoto-processing";
  static PhotoTaskService instance;
  private PowerManager.WakeLock wake;
  private final Handler handler=new Handler(Looper.getMainLooper());
  private long lastNotice;
  @Override public void onCreate(){super.onCreate();instance=this;NotificationManager manager=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);manager.createNotificationChannel(new NotificationChannel(CHANNEL,"照片处理任务",NotificationManager.IMPORTANCE_LOW));}
  private Notification notification(){
    Intent open=new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent pending=PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
    PhotoEngine engine=PhotoEngine.peek();int running=engine==null?0:engine.running,queued=engine==null?0:engine.queued,progress=engine==null?0:engine.progress;
    String label=engine==null?"照片任务":engine.label;
    return new Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_menu_gallery).setContentTitle("VinPhoto 正在处理照片").setContentText(label+" · "+running+" 个处理中，"+queued+" 个排队").setContentIntent(pending).setOnlyAlertOnce(true).setOngoing(true).setProgress(100,progress,running==0).build();
  }
  @Override public int onStartCommand(Intent intent,int flags,int id){
    try{
      if(Build.VERSION.SDK_INT>=35)startForeground(110,notification(),ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING);
      else if(Build.VERSION.SDK_INT>=29)startForeground(110,notification(),ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
      else startForeground(110,notification());
      if(wake==null){PowerManager power=(PowerManager)getSystemService(POWER_SERVICE);wake=power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"VinPhoto:PhotoTasks");wake.setReferenceCounted(false);wake.acquire(6L*60*60*1000);handler.postDelayed(()->onTimeout(0,0),6L*60*60*1000);}
      PhotoEngine engine=PhotoEngine.peek();if(engine!=null)engine.backgroundState="ready";refresh();return START_NOT_STICKY;
    }catch(Exception error){PhotoEngine engine=PhotoEngine.peek();if(engine!=null)engine.backgroundState="无法启动后台处理："+error.getMessage();stopSelf();return START_NOT_STICKY;}
  }
  void refresh(){if(System.currentTimeMillis()-lastNotice<900)return;lastNotice=System.currentTimeMillis();try{((NotificationManager)getSystemService(NOTIFICATION_SERVICE)).notify(110,notification());}catch(SecurityException ignored){}}
  public void onTimeout(int id,int type){PhotoEngine engine=PhotoEngine.peek();if(engine!=null){engine.backgroundState="后台处理时限已到，请回到 VinPhoto 继续";engine.pauseForSystemLimit();}stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();}
  @Override public IBinder onBind(Intent intent){return null;}
  @Override public void onTaskRemoved(Intent rootIntent){/* The foreground service retains the same live engine. */}
  @Override public void onDestroy(){handler.removeCallbacksAndMessages(null);if(wake!=null&&wake.isHeld())wake.release();wake=null;instance=null;PhotoEngine engine=PhotoEngine.peek();if(engine!=null&&engine.workRequested&&"ready".equals(engine.backgroundState)){engine.backgroundState="后台服务已停止，请回到软件继续";engine.pauseForSystemLimit();}super.onDestroy();}
}
