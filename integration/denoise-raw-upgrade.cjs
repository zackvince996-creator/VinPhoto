'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ORIGINAL = process.env.VINPHOTO_TRAIL_ASSETS;
const MARKER = '/* VinPhoto RAW upgrade: current Sony decoder, linear RGB16 */';

function getCurrentRawWorkerSource() {
  if (!ORIGINAL) throw Error('Set VINPHOTO_TRAIL_ASSETS to the matching VinTrail deployment assets');
  let source = fs.readFileSync(path.join(ORIGINAL, 'worker-Dhjc0LHP.js'), 'utf8');
  const wasm = fs.readFileSync(path.join(ORIGINAL, 'libraw-D4wDLhI-.wasm'));
  const needle = 'new URL(`/assets/libraw-D4wDLhI-.wasm`,``+self.location.href).href';
  if (!source.includes(needle)) throw Error('Trail RAW worker asset reference changed');
  source = source.replace(needle, JSON.stringify('data:application/wasm;base64,' + wasm.toString('base64')));
  new vm.Script(source);
  return source;
}

function getRawUpgradePrelude() {
  // The bundled wrapper uses camelCase scalars and a SIX-element `gamm` array.
  // Passing `gamma: [1, 1]` is ignored by its C++ settings parser.
  const rawSource = getCurrentRawWorkerSource();
  return `${MARKER}
const VinPhotoCurrentRawSource=${JSON.stringify(rawSource)};
const VinPhotoLinearRawOptions={halfSize:false,useCameraWb:true,useAutoWb:false,noAutoBright:true,outputBps:16,outputColor:1,userQual:3,userFlip:-1,gamm:[1,1,0,0,0,0]};
function VinPhotoIsSonyRaw(bytes){return /^(?:ILCE|ILCA|DSC|SLT|NEX)-|7RM6|7M5/i.test(Mn(bytes).model||'');}
async function VinPhotoWithCurrentRaw(bytes,action){
  const workerURL=URL.createObjectURL(new Blob([VinPhotoCurrentRawSource],{type:'text/javascript'}));
  const worker=new Worker(workerURL);
  let serial=0;
  const pending=new Map();
  let fatal=null;
  worker.onmessage=event=>{const item=pending.get(event.data?.id);if(!item)return;pending.delete(event.data.id);event.data.error?item.reject(Error(event.data.error)):item.resolve(event.data.out);};
  worker.onerror=event=>{fatal=Error(event.message||'RAW 解码线程启动失败');for(const item of pending.values())item.reject(fatal);pending.clear();};
  function call(fn,...args){if(fatal)return Promise.reject(fatal);return new Promise((resolve,reject)=>{const id=++serial;pending.set(id,{resolve,reject});worker.postMessage({id,fn,args});});}
  try{await call('open',bytes,VinPhotoLinearRawOptions);return await action(call);}
  finally{worker.terminate();URL.revokeObjectURL(workerURL);}
}
function VinPhotoRawRGB16(image){
  const width=Number(image?.width),height=Number(image?.height),colors=Number(image?.colors);
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||image.bits!==16||colors<1||colors>4)throw Error('RAW 解码没有返回完整的 16 位照片');
  let input=image.data;
  if(!(input instanceof Uint16Array)){
    if(!ArrayBuffer.isView(input)||input.byteLength%2)throw Error('RAW 16 位像素格式无效');
    const copy=new Uint8Array(input.byteLength);copy.set(new Uint8Array(input.buffer,input.byteOffset,input.byteLength));input=new Uint16Array(copy.buffer);
  }
  if(input.length<width*height*colors)throw Error('RAW 照片像素不完整');
  if(colors===3&&input.length===width*height*3)return input;
  return Un(input,width,height,colors,16);
}
async function Wn(e,t,n){
  if(!VinPhotoIsSonyRaw(e))return VinPhotoLegacyWn(e,t,n);
  Vn({kind:'note',id:t,detail:'正在全尺寸解码 Sony RAW'});
  return VinPhotoWithCurrentRaw(e,async call=>{
    const info=await call('metadata',false),image=await call('imageData');
    const rgb=VinPhotoRawRGB16(image),meta=Mn(e),model=meta.model||info.camera_model||'';
    const crop=Ln(image.width,image.height,{...meta,model}),pixels=Rn(rgb,image.width,image.height,crop),preview=fn(pixels,crop.width,crop.height,960);
    Vn({kind:'note',id:t,detail:'写入全尺寸缓存'});
    await mn(n,hn(pixels));
    Vn({kind:'decoded',id:t,width:crop.width,height:crop.height,time:info.timestamp>0?info.timestamp*1000:null,camera:[info.camera_make,info.camera_model].filter(Boolean).join(' ')||model,gray:preview.gray,rgba:preview.rgba,grayW:preview.pw,grayH:preview.ph,blur:preview.blur,meanLinear:preview.meanLinear},[preview.gray.buffer,preview.rgba.buffer]);
  });
}
async function Kn(e,t){
  if(!VinPhotoIsSonyRaw(e))return VinPhotoLegacyKn(e,t);
  return VinPhotoWithCurrentRaw(e,async call=>{
    const info=await call('metadata',false),meta=Mn(e),model=meta.model||info.camera_model||'';
    let thumb=null,thumbType='';
    try{const candidate=await call('thumbnailData');if(candidate?.data?.length){const data=candidate.data;if(data[0]===255&&data[1]===216){thumb=data;thumbType='image/jpeg';}}}catch{}
    const crop=Ln(info.width,info.height,{...meta,model});
    Vn({kind:'inspected',id:t,width:crop.width,height:crop.height,time:info.timestamp>0?info.timestamp*1000:null,camera:[info.camera_make,info.camera_model].filter(Boolean).join(' ')||model,thumb,thumbType,mark:meta.mark,burst:meta.burst},thumb?[thumb.buffer]:[]);
  });
}
`;
}

function patchWorkerSource(source) {
  if (source.includes(MARKER)) return source;
  const decode = 'async function Wn(e,t,n){';
  const inspect = 'async function Kn(e,t){';
  const occurrences = (text, needle) => text.split(needle).length - 1;
  if (occurrences(source, decode) !== 1 || occurrences(source, inspect) !== 1) throw Error('Denoise RAW decode entry points changed or are ambiguous');
  // Rename the original entries before inserting wrappers with the same names.
  // Inserting first would cause a replacement to rename the new Kn wrapper.
  source = source.replace(inspect, 'async function VinPhotoLegacyKn(e,t){');
  source = source.replace(decode, () => getRawUpgradePrelude() + 'async function VinPhotoLegacyWn(e,t,n){');
  const declarations = [decode, inspect, 'async function VinPhotoLegacyWn(e,t,n){', 'async function VinPhotoLegacyKn(e,t){'];
  for (const declaration of declarations) {
    if (occurrences(source, declaration) !== 1) throw Error('Denoise RAW entry declaration is missing or duplicated: ' + declaration);
  }
  new vm.Script(source);
  return source;
}

module.exports={patchWorkerSource,getRawUpgradePrelude,getCurrentRawWorkerSource};
