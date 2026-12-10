const byId = id => document.getElementById(id);
const text = (tag, value, className) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = value;
  return element;
};
const number = new Intl.NumberFormat('zh-CN');
const photoDialog = byId('photo-info');
const pixelDialog = byId('pixel-check');
let metadataWorker, metadataLoad, pixelWorker, previewUrl;

function show(dialog) {
  if (!dialog.open) dialog.showModal();
}
byId('open-photo-info').onclick = () => show(photoDialog);
byId('open-pixel-check').onclick = () => show(pixelDialog);
byId('choose-photo-info').onclick = () => byId('photo-info-file').click();
byId('choose-pixel-files').onclick = () => byId('pixel-files').click();

function display(value) {
  if (Array.isArray(value)) return value.map(display).filter(Boolean).join('、');
  if (typeof value === 'string' && !value.startsWith('(Binary data')) return value.trim().slice(0, 2000);
  if (typeof value === 'number') return String(value);
  return '';
}

function makeMetadataReader(raw) {
  const entries = Object.entries(raw).map(([key, value]) => {
    const parts = key.split(':');
    return {key, parts, name: parts.at(-1), value};
  });
  const main = entries.filter(entry => entry.parts.at(-2) === 'Main' && !entry.parts.includes('IFD1'));
  const get = (...names) => {
    for (const name of names) {
      const items = main.filter(entry => entry.name === name);
      items.sort((a,b) => Number(b.parts[0] === 'EXIF') - Number(a.parts[0] === 'EXIF'));
      const value = items.map(entry => display(entry.value)).find(Boolean);
      if (value) return value;
    }
    return '';
  };
  const all = (...names) => [...new Set(main.filter(entry => names.includes(entry.name))
    .map(entry => display(entry.value)).filter(Boolean))].join('\n');
  return {entries, main, get, all};
}

function card(parent, title, rows, note = '') {
  const section = text('section', '');
  section.append(text('h3', title));
  const list = document.createElement('dl');
  for (const [label, value] of rows) {
    if (value) list.append(text('dt', label), text('dd', value));
  }
  if (list.childElementCount) section.append(list);
  if (note) section.append(text('p', note, 'photo-help'));
  if (!list.childElementCount && !note) section.append(text('p', '这张照片没有相关字段。', 'photo-help'));
  parent.append(section);
}

function renderMetadata(file, raw) {
  const parent = byId('photo-info-results');
  const {entries, main, get, all} = makeMetadataReader(raw);
  const make = get('Make');
  const width = get('ExifImageWidth', 'ImageWidth');
  const height = get('ExifImageHeight', 'ImageHeight');
  const makerTags = main.filter(entry => entry.parts[0] === 'MakerNotes');
  const countLabels = {
    ShutterCount: '快门次数', MechanicalShutterCount: '机械快门次数', ShutterCountMechanical: '机械快门次数',
    ElectronicShutterCount: '电子快门次数', ShutterCountElectronic: '电子快门次数',
    ImageCount: '富士拍摄计数'
  };
  const counters = makerTags.filter(({name, value}) => Object.hasOwn(countLabels, name)
    && (name !== 'ImageCount' || /fujifilm|^fuji$/i.test(make))
    && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)));
  const countRows = counters.map(({parts, name, value}) => [
    countLabels[name], `${number.format(Number(value))} 次（${parts[1] === 'Main' ? make : parts[1]} · ${name}）`
  ]);
  const countNote = countRows.length
    ? (/fujifilm|^fuji$/i.test(make) && counters.some(row => row.name === 'ImageCount')
      ? '富士的 ImageCount 是相机记录的拍摄计数，可能回绕。'
      : '次数来自这张照片拍摄时的相机记录。')
    : (/canon/i.test(make)
      ? '这张照片没有可读取的快门次数。许多佳能机型不会把快门总数写入照片。'
      : '未读到厂商快门计数。机型、快门模式、转存或编辑都可能影响字段，请优先使用相机直出原片。');
  card(parent, '相机与快门次数', [['厂商', make], ['机型', get('Model')], ...countRows], countNote);

  const jumbf = entries.filter(({parts}) => parts[0] === 'JUMBF');
  const claims = jumbf.filter(({name, value}) => name === 'JUMDLabel' && value === 'c2pa.claim');
  const c2pa = jumbf.some(({name, value}) => name === 'JUMDLabel' && (value === 'c2pa' || value === 'c2pa.signature'));
  const signatures = jumbf.filter(({name, value}) => name === 'JUMDLabel' && value === 'c2pa.signature');
  const claimValues = names => [...new Set(claims.flatMap(claim => jumbf
    .filter(entry => entry.parts.at(-2) === claim.parts.at(-2) && names.includes(entry.name))
    .flatMap(entry => {
      if (entry.name !== 'Claim_generator_info') return display(entry.value) || [];
      const generators = Array.isArray(entry.value) ? entry.value : [entry.value];
      return generators.map(generator => [display(generator?.name), display(generator?.version)].filter(Boolean).join(' ')).filter(Boolean);
    })))].slice(0, 8).join('\n');
  const seal = main.filter(({parts}) => parts[0] === 'SEAL');
  const signatureRows = [
    ['内容凭证', c2pa ? 'C2PA（内嵌）' : ''],
    ['签名记录', signatures.length ? `检测到 ${signatures.length} 个 C2PA 签名块` : ''],
    ['声明工具', claimValues(['Claim_generator_info']) || claimValues(['Claim_generator','ClaimGenerator'])],
    ['声明标题', claimValues(['Title'])],
    ...seal.slice(0, 8).map(entry => [`SEAL · ${entry.name}`, display(entry.value)])
  ];
  card(parent, '照片签名', signatureRows, c2pa || seal.length
    ? '显示文件内的签名信息。密码学验证与签署者身份校验未执行。'
    : '未读到内嵌的 C2PA 或 SEAL 签名。');

  card(parent, '署名与版权', [
    ['作者署名', all('Artist','Creator','By-line')], ['版权声明', all('Copyright','CopyrightNotice','Rights')],
    ['署名来源', all('Credit')], ['使用条款', all('UsageTerms')], ['权利声明网址', all('WebStatement')],
    ['受版权保护标记', all('Marked')], ['作品标题', all('Title')], ['说明', all('ImageDescription','Description','Caption-Abstract')],
    ['关键词', all('Keywords','Subject')]
  ]);
  card(parent, '拍摄信息', [
    ['拍摄时间', get('SubSecDateTimeOriginal','DateTimeOriginal','CreateDate')],
    ['时区偏移', get('SubSecDateTimeOriginal') ? '' : get('OffsetTimeOriginal')],
    ['镜头', get('LensModel','LensID')], ['快门速度', get('ExposureTime')],
    ['光圈', get('FNumber') && `f/${get('FNumber')}`], ['ISO', get('ISO')],
    ['焦距', get('FocalLength')], ['等效焦距', get('FocalLengthIn35mmFormat')],
    ['曝光补偿', get('ExposureCompensation')], ['曝光模式', get('ExposureProgram')], ['测光', get('MeteringMode')],
    ['闪光灯', get('Flash')], ['白平衡', get('WhiteBalance')], ['拍摄坐标', get('GPSPosition')]
  ]);
  card(parent, '文件信息', [
    ['格式', get('FileType')], ['像素尺寸', width && height && `${width} × ${height}`],
    ['文件大小', `${number.format(file.size)} 字节`], ['方向', get('Orientation')],
    ['色彩空间', get('ColorSpace')], ['软件', get('Software')], ['机身序列号', get('BodySerialNumber','SerialNumber','InternalSerialNumber')],
    ['照片编号', get('ImageUniqueID')], ['文档 ID', get('DocumentID')], ['版本 ID', get('InstanceID')]
  ]);
}

async function loadAsset(path, signal) {
  const response = await fetch(new URL(path, import.meta.url), {signal});
  if (!response.ok) throw new Error('照片信息组件无法读取。请重新安装 VinPhoto。');
  return response;
}

byId('photo-info-file').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  metadataWorker?.terminate();
  metadataWorker = null;
  metadataLoad?.abort();
  const controller = new AbortController();
  metadataLoad = controller;
  const status = byId('photo-info-status');
  byId('photo-info-results').replaceChildren();
  byId('photo-info-name').textContent = file.name;
  status.textContent = '正在读取照片信息…';
  let moduleSource, runtime;
  try {
    // WebView intercepts local assets from the page, but some versions skip nested worker requests.
    [moduleSource, runtime] = await Promise.all([
      loadAsset('exiftool/index.js', controller.signal).then(response => response.text()),
      loadAsset('exiftool/runtime.wasm', controller.signal).then(response => response.arrayBuffer())
    ]);
  } catch (error) {
    if (metadataLoad === controller) {
      status.textContent = error.message;
      controller.abort();
      metadataLoad = null;
    }
    return;
  }
  if (metadataLoad !== controller) return;
  metadataLoad = null;
  const worker = new Worker(new URL('metadata-worker.js', import.meta.url), {type:'module'});
  metadataWorker = worker;
  const done = message => {
    if (metadataWorker !== worker) return;
    worker.terminate();
    metadataWorker = null;
    status.textContent = message;
  };
  worker.onmessage = ({data}) => {
    if (metadataWorker !== worker) return;
    done(data.error || '');
    if (data.result) renderMetadata(file, data.result);
  };
  worker.onerror = () => done('无法启动照片信息组件。请重新打开 VinPhoto 后重试。');
  worker.postMessage({file, moduleSource, runtime}, [runtime]);
};

function resetPixelResults() {
  pixelWorker?.terminate();
  pixelWorker = null;
  byId('pixel-progress').hidden = true;
  const results = byId('pixel-results');
  results.replaceChildren();
  results.hidden = true;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  byId('pixel-status').textContent = '';
  byId('pixel-file-summary').textContent = '';
}

function renderPixels({width, height, total, points, preview}, frameCount, mode) {
  const results = byId('pixel-results');
  results.hidden = false;
  const summary = text('div', '', 'pixel-summary');
  const kind = mode === 'dark' ? '亮点' : '暗点';
  summary.append(
    text('h3', total ? `找到 ${number.format(total)} 个候选${kind}` : `未检出候选${kind}`),
    text('p', `${number.format(width)} × ${number.format(height)} 像素 · ${frameCount} 张${frameCount > 1 ? '均已比对' : '，建议复拍确认'}`, 'photo-help')
  );
  const plot = text('div', '', 'pixel-preview');
  // Constrain tall images while keeping overlay coordinates in the preview's aspect ratio.
  plot.style.width = `min(100%, ${width / height * 60}dvh)`;
  plot.style.aspectRatio = `${width} / ${height}`;
  const image = document.createElement('img');
  previewUrl = URL.createObjectURL(preview);
  image.src = previewUrl;
  image.alt = '最后一张测试照片与候选点标记';
  plot.append(image);
  results.append(summary, plot);
  if (!points.length) return;
  const table = text('table', '', 'pixel-table');
  const caption = table.createCaption();
  caption.textContent = '坐标从左上角 (0, 0) 开始。RGB 取自最后一张照片。' +
    (total > points.length ? ` 显示对比最明显的 ${points.length} 个点。` : '');
  const heading = table.createTHead().insertRow();
  heading.append(...['X','Y','RGB','定位'].map(label => {
    const cell = text('th', label);
    cell.scope = 'col';
    return cell;
  }));
  const body = table.createTBody();
  let selected;
  for (const point of points) {
    const marker = text('span', '', 'pixel-marker');
    marker.style.left = `${(point.x + 0.5) / width * 100}%`;
    marker.style.top = `${(point.y + 0.5) / height * 100}%`;
    marker.setAttribute('aria-hidden', 'true');
    plot.append(marker);
    const row = body.insertRow();
    for (const value of [point.x, point.y, point.rgb.join(' / ')]) {
      row.append(text('td', value));
    }
    const locate = text('button', '标记');
    locate.type = 'button';
    locate.setAttribute('aria-label', `在预览中标记 ${point.x}, ${point.y}`);
    locate.onclick = () => {
      selected?.classList.remove('active');
      selected = marker;
      marker.classList.add('active');
      plot.scrollIntoView({block:'nearest'});
    };
    row.insertCell().append(locate);
  }
  results.append(table);
}

function selectedMode() {
  return pixelDialog.querySelector('input[name="pixel-mode"]:checked').value;
}

function updateGuide() {
  byId('pixel-guide').textContent = selectedMode() === 'dark'
    ? '盖上镜头盖，按常用 ISO 和快门速度拍摄，确保画面没有漏光。'
    : '镜头虚焦，拍摄光线均匀的白墙或白纸。保持画面较亮，避免过曝。';
}
pixelDialog.querySelectorAll('input[name="pixel-mode"]').forEach(input => input.onchange = () => {
  resetPixelResults();
  updateGuide();
});
updateGuide();

byId('pixel-files').onchange = event => {
  const files = Array.from(event.target.files);
  event.target.value = '';
  if (!files.length) return;
  resetPixelResults();
  const status = byId('pixel-status');
  if (files.length > 5) {
    status.textContent = '请选择 1–5 张测试照片。';
    return;
  }
  if (new Set(files.map(file => JSON.stringify([file.name, file.size, file.lastModified]))).size !== files.length) {
    status.textContent = '选择的照片中有重复文件。请选不同的拍摄照片进行复核。';
    return;
  }
  const mode = selectedMode();
  byId('pixel-file-summary').textContent = `已选 ${files.length} 张照片`;
  const progress = byId('pixel-progress');
  progress.value = 0;
  progress.hidden = false;
  status.textContent = '正在逐像素检查…';
  const worker = new Worker(new URL('pixels-worker.js', import.meta.url));
  pixelWorker = worker;
  const done = message => {
    if (pixelWorker !== worker) return;
    worker.terminate();
    pixelWorker = null;
    progress.hidden = true;
    status.textContent = message;
  };
  worker.onmessage = ({data}) => {
    if (pixelWorker !== worker) return;
    if (data.progress !== undefined) { progress.value = data.progress; return; }
    done(data.error || '');
    if (data.result) renderPixels(data.result, files.length, mode);
  };
  worker.onerror = () => done('无法启动坏点检测组件。请重新打开 VinPhoto 后重试。');
  worker.postMessage({files, mode});
};

photoDialog.addEventListener('close', () => {
  metadataLoad?.abort();
  metadataLoad = null;
  metadataWorker?.terminate();
  metadataWorker = null;
  byId('photo-info-results').replaceChildren();
  byId('photo-info-name').textContent = '';
  byId('photo-info-status').textContent = '';
});
pixelDialog.addEventListener('close', resetPixelResults);
