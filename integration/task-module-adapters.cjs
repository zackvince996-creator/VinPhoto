'use strict';
function installTaskClient(moduleId){
  if(parent===window)return;
  let pending=null,active=false,last='',sequence=0;
  const send=(type,data={})=>parent.postMessage({type,module:moduleId,...data},'*');
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const snapshot=()=>window.__vpNativeSnapshot?.()||{};
  window.__vinphotoQueueRun=(callback,operation='merge')=>{
    if(active||pending)return Promise.resolve();
    const token=String(++sequence);pending={callback,token,operation};send('vinphoto-run-request',{token,operation});return Promise.resolve();
  };
  window.__vinphotoTaskSnapshot=()=>({...snapshot(),running:active,queued:!!pending});
  window.__vinphotoTaskSettings=settings=>window.__vpNativeSettings?.(settings);
  window.__vinphotoNativeFiles=()=>window.__vpNativeFiles?.()||[];
  window.__vinphotoTaskCapture=async anchor=>{
    try{const response=await fetch(anchor.href),blob=await response.blob();parent.VinPhoto.capture(window,blob,anchor.download||'VinPhoto-export')}catch(error){send('vinphoto-error',{message:'无法保存任务成片：'+error.message})}
  };
  let captures=[];
  const originalClick=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){if(active&&this.hasAttribute('download')&&/^(blob:|data:)/.test(this.href)){captures.push(window.__vinphotoTaskCapture(this));return}return originalClick.apply(this,arguments)};
  function wrapSave(){
    const api=window.__vinSave;if(!api||api.__vpTasks)return;
    const create=api.create,auto=api.auto;api.create=function(){const entry=create.apply(this,arguments);if(active)parent.VinPhoto.capture(window,entry.file,entry.name);return entry};api.auto=function(entry){if(!active)return auto.call(this,entry)};api.__vpTasks=true;
  }
  window.__vinphotoExecuteTask=async(token,operation='merge')=>{
    if(active)throw Error('此任务正在处理');
    const callback=pending&&pending.token===token?pending.callback:operation==='export'?window.__vpNativeExport:window.__vpNativeRun;
    if(typeof callback!=='function')throw Error('任务尚未准备好');
    pending=null;captures=[];active=true;window.__vinphotoTaskRunning=true;window.__vinphotoRunPermit=true;wrapSave();
    const before=snapshot().resultKey;let error=null;
    try{await callback();await pause(80);let started=Date.now(),busySeen=false;
      while(true){const state=snapshot();if(state.busy)busySeen=true;if(state.error)throw Error(state.error);if(!state.busy&&(operation==='export'||state.resultKey&&state.resultKey!==before||busySeen))break;if(!state.busy&&Date.now()-started>1800)throw Error('任务没有开始，请检查照片与设置');await pause(150)}
      await Promise.all(captures);const done=snapshot();if(operation==='merge'&&!done.resultKey)throw Error('任务没有生成成片');return done;
    }catch(reason){error=reason;throw reason}finally{active=false;window.__vinphotoTaskRunning=false;window.__vinphotoRunPermit=false;send('vinphoto-state',{snapshot:snapshot(),finished:true,error:error?.message||''})}
  };
  window.__vinphotoCancelQueued=()=>{pending=null};
  window.__vinphotoTaskCancel=()=>window.__vpNativeCancel?.();
  window.__vinphotoSetQueued=value=>{let cover=document.getElementById('vinphoto-queued-cover');if(!value){cover?.remove();return}if(!cover){cover=document.createElement('div');cover.id='vinphoto-queued-cover';cover.style.cssText='position:fixed;inset:0;z-index:2147483000;background:#101412d9;display:grid;place-content:center;text-align:center;padding:28px;color:#eef3ed;font:15px/1.9 sans-serif';cover.textContent='任务已排队，轮到后会自动开始。可以返回主页继续添加任务。';document.body.appendChild(cover)}};
  const changed=()=>{wrapSave();const state=snapshot(),value=JSON.stringify(state);if(value!==last){last=value;send('vinphoto-state',{snapshot:state})}};
  // Embedded tools retain their settings and samples. The outer page owns file selection and submission.
  const secondary = /^(?:从相册选择|从相册选照片|文件|RAW \/ TIFF 文件|开始合成|按时间重分组|合成此组|开始堆栈)$/;
  function hideDuplicateControls(){
    for(const node of document.querySelectorAll('button,label')){
      if(secondary.test(node.textContent.trim()))node.style.setProperty('display','none','important');
    }
  }
  hideDuplicateControls();
  new MutationObserver(hideDuplicateControls).observe(document.body,{childList:true,subtree:true,characterData:true});
  setInterval(changed,400);changed();
  document.addEventListener('click',event=>{const button=event.target.closest?.('button');if(!button)return;const text=button.textContent.trim();if(active&&/^(取消|清空|清除|取消合成)$/.test(text)){event.preventDefault();event.stopImmediatePropagation();send('vinphoto-cancel');return}if(!active&&/^(清空|清除)$/.test(text))send('vinphoto-cleared');if(parent.VinPhoto?.isMobile&&parent.VinPhoto?.runningCount()>0&&!active&&/载入示例|生成.*示例星空/.test(text)){event.preventDefault();event.stopImmediatePropagation();send('vinphoto-error',{message:'当前任务完成后可载入示例；新照片可直接在顶部选择并排队'})}},true);
}
function adaptTaskModule(id,html){
  let s=html;
  function exact(a,b){if(s.split(a).length!==2)throw Error(id+' task adapter expected one match: '+a.slice(0,90));s=s.replace(a,b)}
  if(id==='denoise'){
    exact("indexedDB.open('VinPhoto-Denoise-task-v1',1)","indexedDB.open('VinPhoto-Denoise-task-__VINPHOTO_SESSION__',1)");
    exact('return C.length&&x(C),()=>window.__vinTask.pause()','return ()=>window.__vinTask.pause()');
    exact('async function x(C){if(J){','async function x(C){if(!window.__vinphotoRunPermit)return window.__vinphotoQueueRun(()=>x(C));if(J){');
    exact('async function _(C){G(!0),','async function _(C){if(!window.__vinphotoRunPermit)return window.__vinphotoQueueRun(()=>_(C),"export");G(!0),');
    exact('window.__vinphotoNativeImport=de;',`window.__vpNativeRun=()=>x(u.map(group=>group.id));window.__vpNativeExport=()=>D?_(D):undefined;window.__vpNativeCancel=()=>{window.__vinTask.cancel();ge.current?.cancel()};window.__vpNativeFiles=()=>o.map(frame=>frame.file);window.__vpNativeSnapshot=()=>({busy:J,progress:j?.fraction||0,stage:j?.stage||"",error:Y||"",resultKey:Q.map(result=>result.previewUrl).join("|"),previewUrl:D?.previewUrl||"",stats:D?{width:D.width,height:D.height,used:D.used,total:D.total,kicked:D.kicked}:null,settings:{method:d,kappa:g,autoReject:w,format:y},count:o.length});window.__vpNativeSettings=settings=>{if(settings.method)h(settings.method);if(settings.kappa!=null)m(settings.kappa);if(settings.autoReject!=null)b(settings.autoReject);if(settings.format)S(settings.format)};window.__vinphotoNativeImport=de;`);
  }else if(id==='trail'){
    exact('vinphoto-trail-settings-v1','vinphoto-trail-settings-__VINPHOTO_SESSION__');
    exact('async function Ae(){if(!oe.length','async function Ae(){if(!window.__vinphotoRunPermit)return window.__vinphotoQueueRun(Ae);if(!oe.length');
    exact('async function De(K){if(A?.rgb){','async function De(K){if(!window.__vinphotoRunPermit)return window.__vinphotoQueueRun(()=>De("download"),"export");if(A?.rgb){');
    exact('window.__vinphotoNativeImport=(files,options)=>{',`window.__vpNativeRun=Ae;window.__vpNativeExport=()=>De("download");window.__vpNativeCancel=()=>$.current?.abort();window.__vpNativeFiles=()=>m.map(frame=>frame.file);window.__vpNativeSnapshot=()=>({busy:h===2||ue,progress:V?.total?V.done/V.total:0,stage:V?.message||"",error:g||"",resultKey:A?.previewUrl||"",previewUrl:A?.previewUrl||"",stats:A?{width:A.width,height:A.height,used:A.stats?.kept,skipped:A.stats?.skipped}:null,settings:t,count:m.length});window.__vpNativeSettings=settings=>r(current=>({...current,...settings}));window.__vinphotoNativeImport=(files,options)=>{`);
  }else{
    exact('function ie(){if(B.length<2','function ie(){if(!window.__vinphotoRunPermit){window.__vinphotoQueueRun(ie);return}if(B.length<2');
    exact('function ae(){if(!F||O!==`idle`)return;','function ae(){if(!window.__vinphotoRunPermit){window.__vinphotoQueueRun(ae,"export");return}if(!F||O!==`idle`)return;');
    exact('window.__vinphotoNativeImport=U;',`window.__vpNativeRun=ie;window.__vpNativeExport=ae;window.__vpNativeCancel=()=>{window.__vinphotoNativeAbort();k("idle")};window.__vpNativeSnapshot=()=>({busy:O!=="idle",progress:j.ratio||0,stage:j.stage||"",error:N||"",resultKey:F?.previewUrl||"",previewUrl:F?.previewUrl||"",referenceUrl:F?.referenceUrl||"",referenceName:H?.name,referenceSize:H?{width:H.width,height:H.height}:null,stats:F?{width:F.width,height:F.height,used:B.length,total:n.length}:null,settings:{align:f,deghost:b,strength:S,format:w,depth:E},count:n.length});window.__vpNativeSettings=settings=>{if(settings.align!=null)y(settings.align);if(settings.deghost!=null)x(settings.deghost);if(settings.strength!=null)C(settings.strength);if(settings.format)T(settings.format);if(settings.depth)D(settings.depth)};window.__vinphotoNativeImport=U;`);
  }
  const bridge='('+installTaskClient.toString()+')('+JSON.stringify(id)+');';
  return s.replace('</body>','<script>'+bridge.replace(/<\/script/gi,'<\\/script')+'</script></body>');
}
module.exports={adaptTaskModule};
