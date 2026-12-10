(function(){
  'use strict';
  if(window.__vinphotoAndroidInstalled||typeof VinPhotoFiles==='undefined')return;
  window.__vinphotoAndroidInstalled=true;
  const native=VinPhotoFiles;
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const base64=blob=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]||'');reader.onerror=()=>reject(Error('无法读取待保存文件'));reader.readAsDataURL(blob)});
  let saving=false;
  async function saveBlob(blob,name){
    if(saving)throw Error('请先完成当前文件的保存');
    if(!(blob instanceof Blob))throw Error('保存文件无效');
    if(blob.size>2147483647)throw Error('单个导出文件不能超过 2 GB');
    saving=true;let id='';
    try{
      id=native.begin(name||'VinPhoto-export',blob.type||'application/octet-stream',blob.size);
      if(!id)throw Error('请先完成当前文件的保存');
      const deadline=Date.now()+600000;
      while(true){const status=native.state(id);if(status==='ready')break;if(status==='cancelled'||status==='unknown')return false;if(status==='error')throw Error('无法打开保存位置');if(Date.now()>deadline)throw Error('等待保存位置超时');await pause(200)}
      const size=262144;
      for(let offset=0;offset<blob.size;offset+=size){const chunk=await base64(blob.slice(offset,Math.min(blob.size,offset+size)));if(!native.append(id,offset,chunk))throw Error('文件写入失败，请检查剩余空间后重试');if(offset%(size*4)===0)await pause(0)}
      if(!native.finish(id))throw Error('文件保存未完成，请重新导出');
      id='';return true;
    }finally{if(id)native.abort(id);saving=false}
  }
  async function saveAnchor(anchor){
    if(window.__vinphotoTaskRunning&&window.__vinphotoTaskCapture){window.__vinphotoTaskCapture(anchor);return}
    try{const response=await fetch(anchor.href);if(!response.ok)throw Error('无法读取导出文件');await saveBlob(await response.blob(),anchor.download||'VinPhoto-export')}
    catch(error){alert(error.message||'保存失败')}
  }
  function supported(anchor){return anchor&&anchor.hasAttribute('download')&&/^(?:blob:|data:|https:\/\/appassets\.androidplatform\.net\/)/i.test(anchor.href)}
  const originalClick=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){if(supported(this)){saveAnchor(this);return}return originalClick.apply(this,arguments)};
  document.addEventListener('click',event=>{const anchor=event.target.closest&&event.target.closest('a[download]');if(!supported(anchor))return;event.preventDefault();event.stopImmediatePropagation();saveAnchor(anchor)},true);
  window.__vinphotoAndroidSaveBlob=saveBlob;
})();
