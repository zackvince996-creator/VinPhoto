(function(){
  'use strict';
  const folder=document.getElementById('photo-folder'),button=document.getElementById('choose-folder');
  if(folder){folder.removeAttribute('webkitdirectory');folder.setAttribute('multiple','');folder.setAttribute('accept','image/*,.arw,.dng,.sr2,.srf,.hif,.heic,.tif,.tiff,.json')}
  if(button){button.textContent='批量选文件';button.title='从系统文件管理器多选照片'}
  async function check(){
    if(!isSecureContext)throw Error('本地运行环境未能安全初始化');
    new DecompressionStream('gzip');
    if(!WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0])))throw Error('网页内核不支持照片处理组件');
    const workerUrl=URL.createObjectURL(new Blob(['postMessage("ready")'],{type:'text/javascript'}));
    try{await new Promise((resolve,reject)=>{const worker=new Worker(workerUrl),timer=setTimeout(()=>{worker.terminate();reject(Error('无法启动照片处理线程'))},8000);worker.onmessage=()=>{clearTimeout(timer);worker.terminate();resolve()};worker.onerror=()=>{clearTimeout(timer);worker.terminate();reject(Error('无法启动照片处理线程'))}})}finally{URL.revokeObjectURL(workerUrl)}
    await new Promise((resolve,reject)=>{const request=indexedDB.open('VinPhoto-runtime-check',1),timer=setTimeout(()=>reject(Error('无法打开照片任务存储')),8000);request.onupgradeneeded=()=>request.result.createObjectStore('check');request.onsuccess=()=>{clearTimeout(timer);request.result.close();resolve()};request.onerror=()=>{clearTimeout(timer);reject(Error('无法打开照片任务存储'))}});
    window.__vinphotoAndroidFeaturesReady=true;
  }
  check().catch(error=>{const box=document.createElement('div');box.style.cssText='position:fixed;inset:0;background:#101412;color:#eef3ed;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:30px;font:16px/1.8 sans-serif';const text=document.createElement('div');const title=document.createElement('h2');title.textContent='需要更新网页运行组件';const reason=document.createElement('p');reason.textContent='请更新 Android System WebView 或 Chrome 后重新打开 VinPhoto。'+(error.message||'');text.append(title,reason);box.append(text);document.body.append(box)});
})();
