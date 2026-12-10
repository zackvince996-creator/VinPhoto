const tags = [
  'FileType','MIMEType','ImageWidth','ImageHeight','ExifImageWidth','ExifImageHeight','Orientation','ColorSpace',
  'Make','Model','LensModel','LensID','SerialNumber','BodySerialNumber','InternalSerialNumber',
  'DateTimeOriginal','SubSecDateTimeOriginal','CreateDate','OffsetTimeOriginal','ExposureTime','FNumber',
  'ISO','FocalLength','FocalLengthIn35mmFormat','ExposureCompensation','ExposureProgram','MeteringMode',
  'Flash','WhiteBalance','Software','GPSPosition','Artist','Creator','By-line','Copyright','CopyrightNotice',
  'Rights','Marked','UsageTerms','WebStatement','Credit','Title','Description','Caption-Abstract','ImageDescription',
  'Keywords','Subject','ImageUniqueID','DocumentID','InstanceID','OriginalDocumentID',
  'ShutterCount*','MechanicalShutterCount','ElectronicShutterCount','ImageCount','ReleaseCount'
];

self.onmessage = async ({data: {file, moduleSource, runtime}}) => {
  const entry = URL.createObjectURL(new Blob([moduleSource], {type:'text/javascript'}));
  try {
    if (!file.size || file.size > 512 * 1024 * 1024) {
      throw new Error('请选择小于 512 MB 的非空照片文件。');
    }
    // Use an inert internal filename. The WASI process receives this file only.
    const suffix = file.name.match(/\.[a-z0-9]{1,12}$/i)?.[0] ?? '';
    const {parseMetadata} = await import(entry);
    const output = await parseMetadata({name: 'vinphoto-input' + suffix, data: file}, {
      fetch: async () => new Response(runtime, {headers:{'Content-Type':'application/wasm'}}),
      args: ['-j','-G0:1:3','-a','-s','-struct','-u', ...tags.map(tag => '-' + tag), '-jumbf:all','-SEAL:all'],
      transform: text => JSON.parse(text)[0]
    });
    const mime = output.data?.['File:Main:MIMEType'];
    if (!output.success || !output.data || !mime?.startsWith('image/')) {
      throw new Error('无法识别文件或读取照片信息。请改用原片。');
    }
    postMessage({result: output.data});
  } catch (error) {
    postMessage({error: error.message});
  } finally {
    URL.revokeObjectURL(entry);
  }
};
