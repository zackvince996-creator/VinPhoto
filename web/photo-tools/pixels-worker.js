const MAX_PIXELS = 80_000_000;
const MAX_POINTS = 10_000;
const TILE = 512;
const DISPLAY_POINTS = 300;

function sampleFrame(bitmap, context, mode) {
  const size = 96;
  context.drawImage(bitmap, 0, 0, size, size);
  const {data} = context.getImageData(0, 0, size, size);
  let suitable = 0;
  for (let i = 0; i < data.length; i += 4) {
    const low = Math.min(data[i], data[i + 1], data[i + 2]);
    const high = Math.max(data[i], data[i + 1], data[i + 2]);
    if (data[i + 3] === 255 && (mode === 'dark' ? high <= 60 : low >= 125 && high - low <= 65)) {
      suitable++;
    }
  }
  if (suitable < size * size * 0.85) {
    throw new Error(mode === 'dark'
      ? '画面整体不够暗。请盖严镜头盖，重新拍摄暗场。'
      : '画面整体不够亮或不够均匀。请拍摄明亮的白墙或白纸，并将镜头虚焦。');
  }
}

function findTilePoints(data, tileWidth, tileHeight, left, top, width, mode, previous, points) {
  const stride = tileWidth * 4;
  for (let y = 1; y < tileHeight - 1; y++) {
    for (let x = 1; x < tileWidth - 1; x++) {
      const pixel = y * stride + x * 4;
      const index = (top + y) * width + left + x;
      const prior = previous?.get(index);
      if (previous && !prior) continue;
      if (data[pixel + 3] !== 255) continue;
      let score = 0;
      let channels = 0;
      for (let channel = 0; channel < 3; channel++) {
        if (prior && !(prior.channels & (1 << channel))) continue;
        const offset = pixel + channel;
        const center = data[offset];
        if (mode === 'dark' ? center < 45 : center > 205) continue;
        const above = offset - stride;
        const below = offset + stride;
        const a = data[above - 4], b = data[above], c = data[above + 4];
        const d = data[offset - 4], e = data[offset + 4];
        const f = data[below - 4], g = data[below], h = data[below + 4];
        const low = Math.min(a,b,c,d,e,f,g,h);
        const high = Math.max(a,b,c,d,e,f,g,h);
        if (high - low > 24) continue;
        const difference = mode === 'dark' ? center - high : low - center;
        if ((mode === 'dark' ? high <= 65 : low >= 125) && difference >= 40) {
          score = Math.max(score, difference);
          channels |= 1 << channel;
        }
      }
      if (channels) {
        points.set(index, {channels, score: prior ? Math.min(prior.score, score) : score});
        if (points.size > MAX_POINTS) throw new Error('候选点过多。请使用曝光均匀、未编辑的测试原片。');
      }
    }
  }
}

async function scan(files, mode) {
  if (!['dark', 'bright'].includes(mode) || files.length < 1 || files.length > 5) {
    throw new Error('请选择 1–5 张同一类测试照片。');
  }
  const canvas = new OffscreenCanvas(TILE + 2, TILE + 2);
  const context = canvas.getContext('2d', {willReadFrequently: true});
  let width, height, previous, displayedPoints, preview;
  for (const [frame, file] of files.entries()) {
    const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const jpeg = signature[0] === 255 && signature[1] === 216 && signature[2] === 255;
    const png = signature.join(',') === '137,80,78,71,13,10,26,10';
    if (!jpeg && !png) throw new Error('请使用全尺寸 JPEG 或 PNG 测试照片。');
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error('无法解码照片。请选择可正常打开的 JPEG 或 PNG。');
    }
    try {
      if (frame === 0) {
        ({width, height} = bitmap);
        if (width < 32 || height < 32 || width * height > MAX_PIXELS) {
          throw new Error('照片至少需要 32 × 32 像素，且最多支持 8000 万像素。');
        }
      } else if (width !== bitmap.width || height !== bitmap.height) {
        throw new Error('所有照片都需要相同的尺寸和方向。');
      }
      context.clearRect(0, 0, canvas.width, canvas.height);
      sampleFrame(bitmap, context, mode);
      const points = new Map();
      for (let top = 0; top < height - 2; top += TILE) {
        for (let left = 0; left < width - 2; left += TILE) {
          const tileWidth = Math.min(TILE + 2, width - left);
          const tileHeight = Math.min(TILE + 2, height - top);
          context.clearRect(0, 0, tileWidth, tileHeight);
          context.drawImage(bitmap, left, top, tileWidth, tileHeight, 0, 0, tileWidth, tileHeight);
          const {data} = context.getImageData(0, 0, tileWidth, tileHeight);
          findTilePoints(data, tileWidth, tileHeight, left, top, width, mode, previous, points);
        }
        postMessage({progress: (frame + Math.min(1, (top + TILE) / (height - 2))) / files.length});
      }
      previous = points;
      if (frame === files.length - 1) {
        const ratio = Math.min(1, 960 / Math.max(width, height));
        const surface = new OffscreenCanvas(Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio)));
        surface.getContext('2d').drawImage(bitmap, 0, 0, surface.width, surface.height);
        preview = await surface.convertToBlob({type: 'image/png'});
        displayedPoints = [...previous].sort((a,b) => b[1].score - a[1].score || a[0] - b[0])
          .slice(0, DISPLAY_POINTS).map(([index, point]) => {
            const x = index % width;
            const y = Math.floor(index / width);
            context.clearRect(0, 0, 1, 1);
            context.drawImage(bitmap, x, y, 1, 1, 0, 0, 1, 1);
            return {x, y, rgb: [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)], score: point.score};
          });
      }
    } finally {
      bitmap.close();
    }
  }
  return {width, height, total: previous.size, points: displayedPoints, preview};
}

self.onmessage = async ({data}) => {
  try {
    postMessage({result: await scan(data.files, data.mode)});
  } catch (error) {
    postMessage({error: error.message});
  }
};
