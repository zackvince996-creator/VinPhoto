/* VinPhoto adapters. Original standalone HTML files are never changed. */
'use strict';
const zlib = require('zlib');
const vm = require('vm');
const preparationStats = Object.create(null);

function resizeHDRDecoded(frame, maxEdge) {
  if (!(maxEdge > 0) || Math.max(frame.width, frame.height) <= maxEdge) return frame;
  const originalWidth = frame.width, originalHeight = frame.height;
  const scale = maxEdge / Math.max(originalWidth, originalHeight);
  const width = Math.max(1, Math.round(originalWidth * scale));
  const height = Math.max(1, Math.round(originalHeight * scale));
  const output = new Uint16Array(width * height * 3), source = frame.rgb;
  // Keep spatial averaging in linear light while retaining the source's RGB16 representation.
  const toLinear = new Float32Array(65536), fromLinear = new Uint16Array(65536);
  for (let value = 0; value < 65536; value++) {
    const x = value / 65535;
    toLinear[value] = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    fromLinear[value] = Math.round(65535 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));
  }
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * originalHeight / height), y1 = Math.min(originalHeight, Math.max(y0 + 1, Math.floor((y + 1) * originalHeight / height)));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * originalWidth / width), x1 = Math.min(originalWidth, Math.max(x0 + 1, Math.floor((x + 1) * originalWidth / width)));
      let red = 0, green = 0, blue = 0, count = 0;
      for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) {
        const at = (sy * originalWidth + sx) * 3;
        red += toLinear[source[at]]; green += toLinear[source[at + 1]]; blue += toLinear[source[at + 2]]; count++;
      }
      const at = (y * width + x) * 3;
      output[at] = fromLinear[Math.min(65535, Math.round(red / count * 65535))];
      output[at + 1] = fromLinear[Math.min(65535, Math.round(green / count * 65535))];
      output[at + 2] = fromLinear[Math.min(65535, Math.round(blue / count * 65535))];
    }
  }
  return {...frame, rgb: output, width, height, originalWidth, originalHeight};
}

function installVinPhotoBridge(moduleId) {
  if (window.parent === window) return;
  let bypass = false;
  let importing = false;
  let readySent = false;
  let serial = Promise.resolve();
  const notify = (type, extra = {}) => parent.postMessage({type, module: moduleId, ...extra}, '*');
  const nextRender = () => new Promise(resolve => setTimeout(resolve, 40));
  function nativeReady() {
    return typeof window.__vinphotoNativeImport === 'function' &&
      typeof window.__vinphotoNativeClear === 'function' &&
      (!window.__vinphotoNativeReady || window.__vinphotoNativeReady()) &&
      !!document.querySelector('input[type="file"]');
  }
  function checkReady() {
    if (readySent) return;
    if (!nativeReady()) { setTimeout(checkReady, 40); return; }
    setTimeout(() => {
      if (readySent || !nativeReady()) { if (!readySent) checkReady(); return; }
      readySent = true;
      window.__vinphotoReady = true;
      notify('vinphoto-ready', {capacity: moduleId === 'hdr' || moduleId === 'denoise' ? 32 : 8000});
    }, 40);
  }
  function enqueue(action) {
    const job = serial.then(action);
    serial = job.catch(() => {});
    return job;
  }
  async function waitForImportedFiles(files, priorIds) {
    const timeout = Math.min(1800000, Math.max(180000, files.length * 60000));
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const frames = (window.__vinphotoNativeImportStatus?.() || []).filter(frame => !priorIds.has(frame.id));
      const errors = frames.filter(frame => frame.status === 'error');
      if (frames.length >= files.length && frames.every(frame => frame.status === 'ready' || frame.status === 'error')) {
        const loaded = frames.filter(frame => frame.status === 'ready').length;
        const summary = {count: files.length, loaded, errorCount: errors.length, errors: errors.map(frame => ({name: frame.name, message: frame.error || '无法读取'}))};
        window.__vinphotoLastImport = summary;
        if (errors.length || loaded !== files.length) {
          await window.__vinphotoNativeClear();
          await nextRender();
          const error = Error(`这组照片未完整导入（${loaded}/${files.length} 张），已清空此组。` + summary.errors.slice(0, 3).map(item => `${item.name}：${item.message}`).join('；'));
          Object.assign(error, summary);
          throw error;
        }
        return summary;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    window.__vinphotoNativeAbort?.();
    await window.__vinphotoNativeClear();
    await nextRender();
    throw Error('导入超时，已清空此组。请减少张数或处理尺寸后重试。');
  }
  window.__vinphotoClear = () => enqueue(async () => {
    if (window.__vinphotoNativeIsBusy?.()) throw Error('当前模块正在处理照片，请先完成或取消任务');
    window.__vinphotoSingleGroup = false;
    if (typeof window.__vinphotoNativeClear !== 'function') throw Error('模块尚未就绪');
    await window.__vinphotoNativeClear();
    await nextRender();
  });
  window.__vinphotoHasPhotos = () => !!window.__vinphotoNativeHasPhotos?.();
  window.__vinphotoIsBusy = () => importing || !!window.__vinphotoNativeIsBusy?.();
  window.__vinphotoImport = (incoming, options = {}) => enqueue(async () => {
    const files = Array.from(incoming || []);
    if (!files.length) return {count: 0};
    if (!nativeReady()) throw Error('模块尚未就绪');
    if (window.__vinphotoNativeIsBusy?.()) throw Error('当前模块正在处理照片，请先完成或取消任务');
    if (moduleId === 'hdr' && files.length > 32) throw Error('VinHDR 当前最多合成 32 张，请先选择不超过 32 张的分组');
    if (moduleId === 'denoise' && files.length > 32) throw Error('VinDenoise 当前最多合成 32 张');
    window.__vinphotoSingleGroup = options.singleGroup === true;
    if (moduleId === 'hdr') {
      const requested = options.hdrMaxEdge;
      window.__vinphotoHDRMaxEdge = requested === 0 || requested === 'original' ? 0 :
        Number(requested) > 0 ? Math.floor(Number(requested)) : Math.min(3200, Math.floor(Math.sqrt(40e6 * 1.5 / files.length)));
    }
    importing = true;
    const priorIds = new Set((window.__vinphotoNativeImportStatus?.() || []).map(frame => frame.id));
    try {
      if (window.__vinphotoNativeImport) {
        await window.__vinphotoNativeImport(files, options);
      } else {
        const input = document.querySelector('input[type="file"]');
        const transfer = new DataTransfer();
        for (const file of files) transfer.items.add(file);
        input.files = transfer.files;
        bypass = true;
        try { input.dispatchEvent(new Event('change', {bubbles: true})); }
        finally { bypass = false; }
      }
      await nextRender();
      return await waitForImportedFiles(files, priorIds);
    } finally { bypass = false; importing = false; }
  });
  function sendFiles(event, files) {
    if (bypass || !files || !files.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    notify('vinphoto-files', {files: Array.from(files)});
    if (event.type === 'change') event.target.value = '';
  }
  document.addEventListener('change', event => {
    const input = event.target;
    if (input instanceof HTMLInputElement && input.type === 'file') sendFiles(event, input.files);
  }, true);
  document.addEventListener('drop', event => sendFiles(event, event.dataTransfer?.files), true);
  checkReady();
}

function prepareModule(id, html) {
  if (!['denoise','trail','hdr'].includes(id)) throw Error('Unknown VinPhoto module: ' + id);
  let result = html;
  const patches = [];
  function exact(label, before, after) {
    const count = result.split(before).length - 1;
    if (count !== 1) throw Error(`${id}: ${label} expected one match, found ${count}`);
    result = result.replace(before, after);
    patches.push(label);
  }
  function workerExact(source, label, before, after) {
    const count = source.split(before).length - 1;
    if (count !== 1) throw Error(`${id} worker: ${label} expected one match, found ${count}`);
    patches.push(label);
    return source.replace(before, after);
  }
  if (id === 'denoise') {
    exact('separate task database', "indexedDB.open('VinDenoise-task-v1',1)", "indexedDB.open('VinPhoto-Denoise-task-v1',1)");
    exact('lock selected camera group', 'function wd(n,i=3e3){', 'function wd(n,i=3e3){if(window.__vinphotoSingleGroup)return n.length?[n.map(frame=>frame.id)]:[];');
    exact('manual regroup unlocks camera group', 'function qe(){let C=wd(o.map(', 'function qe(){window.__vinphotoSingleGroup=false;let C=wd(o.map(');
    exact('await persistent task clearing', 'async function ae(){window.__vinTask.reset(),', 'async function ae(){await window.__vinTask.reset();');
    exact('expose native adapters', 'async function de(C){let Z=C.filter(', 'window.__vinphotoNativeImport=de;window.__vinphotoNativeClear=ae;window.__vinphotoNativeHasPhotos=()=>o.length>0;window.__vinphotoNativeIsBusy=()=>J||!!window.__vinTask?.active;window.__vinphotoNativeImportStatus=()=>o.map(frame=>({id:frame.id,name:frame.file.name,status:frame.error?"error":frame.width&&frame.height?"ready":"loading",error:frame.error}));async function de(C){let Z=C.filter(');
    const match = result.match(/<script type="application\/json" id="engines">([\s\S]*?)<\/script>/);
    if (!match) throw Error('Denoise compressed engines payload missing');
    const engines = JSON.parse(match[1]), key = Object.keys(engines).find(name => name.startsWith('decode.worker-'));
    if (!key) throw Error('Denoise RAW decode worker missing');
    let worker = zlib.gunzipSync(Buffer.from(engines[key], 'base64')).toString('utf8');
    worker = workerExact(worker, 'remove incorrect Sony sequence/total label', 'function wn(e,t,n){return{mark:t&&n&&t>0&&n>1&&t<=n?`${e} ${t}/${n}`:e,burst:e}}', 'function wn(e,t,n){return{mark:e,burst:e}}');
    worker = workerExact(worker, 'reject invalid JPEG header during inspection', 'let e=ln(n),r=await Gn(n),i=Mn(n);Vn({kind:`inspected`', 'let e=ln(n),r=await Gn(n),i=Mn(n);if(!e?.width||!e?.height)throw Error(`照片尺寸无法读取，文件可能损坏`);Vn({kind:`inspected`');
    worker = workerExact(worker, 'reject invalid TIFF header during inspection', 'let e=on(gn(n));Vn({kind:`inspected`', 'let e=on(gn(n));if(!e.width||!e.height)throw Error(`照片尺寸无法读取，文件可能损坏`);Vn({kind:`inspected`');
    // The full-RAW compatibility helper may be supplied alongside this build adapter.
    const fs = require('fs'), upgradePath = require('path').join(__dirname, 'denoise-raw-upgrade.cjs');
    if (fs.existsSync(upgradePath)) {
      worker = require(upgradePath).patchWorkerSource(worker);
      patches.push('complete RAW decode compatibility');
    }
    new vm.Script(worker);
    engines[key] = zlib.gzipSync(Buffer.from(worker), {level: 9}).toString('base64');
    exact('replace corrected Denoise worker', match[1], JSON.stringify(engines));
  } else if (id === 'trail') {
    exact('separate trail settings', 'eb="vintrack-settings-v1"', 'eb="vinphoto-trail-settings-v1"');
    exact('expose native adapters', 'function Ge(K){let Pe=Array.from(K),', 'window.__vinphotoNativeImport=(files,options)=>{if(options?.singleGroup)r(settings=>({...settings,groupMode:"perGroup",groupValue:Math.max(1,files.length)}));return Ge(files)};window.__vinphotoNativeClear=ze;window.__vinphotoNativeHasPhotos=()=>m.length>0;window.__vinphotoNativeIsBusy=()=>h===2||ue;window.__vinphotoNativeImportStatus=()=>m.map(frame=>({id:frame.id,name:frame.name,status:"ready"}));function Ge(K){let Pe=Array.from(K),');
  } else {
    exact('expose native adapters', 'function U(e){let i=[...e],', 'window.__vinphotoNativeImport=U;window.__vinphotoNativeClear=()=>{t.current?.postMessage({type:"clear"});r([]);I(null);P("");k("idle");setVinExport(null);u.current=false};window.__vinphotoNativeAbort=()=>{const old=t.current;if(old){const replacement=new Worker(window.__vinhdrWorkerUrl);replacement.onmessage=old.onmessage;old.terminate();t.current=replacement}};window.__vinphotoNativeHasPhotos=()=>n.length>0;window.__vinphotoNativeIsBusy=()=>O!=="idle";window.__vinphotoNativeImportStatus=()=>n.map(frame=>({id:frame.id,name:frame.name,status:frame.status,error:frame.error}));window.__vinphotoNativeReady=()=>!!t.current;function U(e){let i=[...e],');
    exact('HDR input capacity', 'a=7-n.length', 'a=32-n.length');
    exact('HDR capacity message', '最多七张。先移除一张再导入。', '最多 32 张。先移除一张再导入。');
    exact('HDR overflow message', '已保留前七张，其余未导入。', '已保留前 32 张，其余未导入。');
    const sliceCount = result.split('.slice(0,7)').length - 1;
    if (sliceCount !== 2) throw Error('HDR expected exactly two frame slice limits');
    result = result.replaceAll('.slice(0,7)', '.slice(0,32)'); patches.push('HDR frame list capacity');
    exact('HDR counter', 'children:[B.length,`/7`]', 'children:[B.length,`/32`]');
    exact('HDR initial counter', '0<!-- -->/7</p>', '0<!-- -->/32</p>');
    exact('HDR dimension option transfer', 'buffer:r},[r])', 'buffer:r,vinphotoMaxEdge:window.__vinphotoHDRMaxEdge},[r])');
    const match = result.match(/<script type="application\/octet-stream" id="offline-engine">([\s\S]*?)<\/script>/);
    if (!match) throw Error('HDR compressed engine payload missing');
    let worker = zlib.gunzipSync(Buffer.from(match[1].trim(), 'base64')).toString('utf8');
    worker = workerExact(worker, 'HDR worker frame capacity', 'pc.size>=7)throw Error(`最多七张`)', 'pc.size>=32)throw Error(`最多 32 张`)');
    worker = workerExact(worker, 'HDR memory limit message', '照片合计太大。四张 A7R6 全尺寸是上限，请先移除一张', '照片合计超过 900 MiB 缓存上限，请改用自动处理尺寸或较少张数；没有丢弃或替换任何帧');
    worker = workerExact(worker, 'HDR ingest dimension argument', 'async function Dc(e,t,n){', 'async function Dc(e,t,n,vinphotoMaxEdge){');
    worker = workerExact(worker, 'HDR receive dimension argument', 'await Dc(t.id,t.name,t.buffer)', 'await Dc(t.id,t.name,t.buffer,t.vinphotoMaxEdge)');
    worker = workerExact(worker, 'HDR decoded RGB16 downsampling', 'let r=await ms(t,new Uint8Array(n));', 'let r=await ms(t,new Uint8Array(n));r=(' + resizeHDRDecoded.toString() + ')(r,vinphotoMaxEdge);');
    worker = workerExact(worker, 'HDR many-frame tiled fusion', ')),{refIndex:n,align:e.align,deghost:e.deghost', ')),{refIndex:n,forceTiles:t.length>7,align:e.align,deghost:e.deghost');
    worker = workerExact(worker, 'measure using actual decoder', 'mc=mc.then(async()=>{t.type===`ingest`', 'mc=mc.then(async()=>{if(t.type==="measure"){const frame=await ms(t.name,new Uint8Array(t.buffer));gc({type:"dimensions",width:frame.width,height:frame.height});return}t.type===`ingest`');
    worker = workerExact(worker, 'full pixel comparison', 'let{dw:a,dh:o}=yc(i.width,i.height,1400),s=await Cc(Sc(i.u8,i.width,i.height,a,o),a,o,.9),c=await Cc(Sc(r.u8,r.width,r.height,a,o),a,o,.9)', 'let s=await Cc(i.u8,i.width,i.height,.97),c=await Cc(r.u8,r.width,r.height,.97)');
    worker = workerExact(worker, 'JPEG follows selected dimensions', 'let{dw:e,dh:t}=yc(hc.width,hc.height,1400),a=hc.width*hc.height<=8e6,o=a?hc.width:e,s=a?hc.height:t;n=await Cc(a?hc.u8:Sc(hc.u8,hc.width,hc.height,e,t),o,s,.92)', 'n=await Cc(hc.u8,hc.width,hc.height,.92)');
    worker=worker.replace('e.format===`jpeg`&&hc.width*hc.height>8e6?yc(hc.width,hc.height,1400).dw:hc.width','hc.width').replace('e.format===`jpeg`&&hc.width*hc.height>8e6?yc(hc.width,hc.height,1400).dh:hc.height','hc.height');
    new vm.Script(worker);
    exact('replace HDR engine', match[1], zlib.gzipSync(Buffer.from(worker), {level: 9}).toString('base64'));
  }
  const bridge = '(' + installVinPhotoBridge.toString() + ')(' + JSON.stringify(id) + ');';
  exact('install import bridge', '</body>', '<script>' + bridge.replace(/<\/script/gi, '<\\/script') + '</script></body>');
  result = require('./task-module-adapters.cjs').adaptTaskModule(id, result);
  preparationStats[id] = {id, patchCount: patches.length, patches, inputBytes: Buffer.byteLength(html), outputBytes: Buffer.byteLength(result)};
  return result;
}

module.exports = {prepareModule, preparationStats, resizeHDRDecoded};
