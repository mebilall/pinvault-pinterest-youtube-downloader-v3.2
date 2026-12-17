// Pinterest CDN access shared by the worker and the offscreen document.
export function isMedia(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)pinimg\.com$/i.test(u.hostname) && !u.username && !u.password;
  } catch { return false; }
}

export async function readMedia(url, read, range, timeout = 12000) {
  if (!isMedia(url)) throw new Error('Unrecognized Pinterest media link.');
  for (let n = 0; ; n++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(timeout),
        headers: range ? { Range: 'bytes=' + range } : {},
      });
      if (!response.ok || (response.url && !isMedia(response.url))) {
        response.body?.cancel().catch(() => {});
        throw Object.assign(new Error('Pinterest media request failed (' + response.status + ').'), { status: response.status });
      }
      return await read(response);
    } catch (e) {
      if (n >= 2 || !(e instanceof TypeError || e.name === 'TimeoutError' || e.status >= 500 || e.status === 429)) throw e;
      await new Promise(resolve => setTimeout(resolve, (e.status === 429 ? 1000 : 250) * (n + 1)));
    }
  }
}

export async function inspectMedia(url, kind) {
  const check = async r => {
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    const reader = r.body?.getReader();
    if (!reader) throw new Error('Empty Pinterest response.');
    try {
      const bytes = (await reader.read()).value;
      if (!bytes?.length) throw new Error('Empty Pinterest media.');
      const head = String.fromCharCode(...bytes.subarray(0, 32));
      const valid = kind === 'video'
        ? /ftyp|moov|mdat/.test(head) || ct.startsWith('video/')
        : /^(GIF8|\x89PNG|\xff\xd8\xff|RIFF)|ftypavif/.test(head) || ct.startsWith('image/');
      if (!valid || /^\s*[<{]/.test(head)) throw new Error('Pinterest returned something other than ' + kind + '.');
      return ct;
    } finally { await reader.cancel().catch(() => {}); }
  };
  try { return await readMedia(url, check, '0-511', 5000); }
  catch (e) {
    if (![400,403,405,416].includes(e.status)) throw e;
    return readMedia(url, check, null, 5000);
  }
}

export async function playlists(url, pixels = 0) {
  const text = await readMedia(url, r => r.text(), null, 6000);
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Invalid Pinterest playlist.');
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const variants = [];
  let info;
  for (const line of lines) {
    if (line.startsWith('#EXT-X-STREAM-INF:')) info = line;
    if (!info || line.startsWith('#')) continue;
    const [,w,h] = /RESOLUTION=(\d+)x(\d+)/i.exec(info) || [];
    const link = new URL(line, url).href;
    if (isMedia(link) && !/\bAUDIO="/.test(info)) variants.push({
      url: link, pixels: w*h || pixels, bitrate: Number(info.match(/BANDWIDTH=(\d+)/)?.[1]) || 0, hls: true,
    });
    info = null;
  }
  return text.includes('#EXT-X-STREAM-INF:') ? variants : [{ url, pixels, hls: true, lines }];
}
