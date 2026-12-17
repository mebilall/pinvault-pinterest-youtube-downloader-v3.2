import { playlists, readMedia } from './pin-network.js';

// Keep the download independent of the page that initiated it.
const urls = new Set();
function release(url) {
  if (urls.delete(url)) URL.revokeObjectURL(url);
}

async function assemble(url) {
  const [{ lines } = {}] = await playlists(url);
  if (!lines) throw new Error('No playable Pinterest video variant.');
  const parts = [];
  let range, mp4 = false;
  function add(path, spec) {
    const link = new URL(path, url).href;
    let bounds;
    if (spec) {
      const [length, position] = spec.split('@').map(Number);
      const previous = parts.at(-1);
      const start = position ?? (previous?.link === link ? previous.bounds?.end + 1 : NaN);
      if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || length < 1)
        throw new Error('Invalid Pinterest segment range.');
      bounds = { start, end: start + length - 1 };
    }
    parts.push({ link, bounds });
  }
  for (const line of lines) {
    if (line.startsWith('#EXT-X-KEY:') && !line.includes('METHOD=NONE')) throw new Error('Encrypted video is unsupported.');
    if (line.startsWith('#EXT-X-MAP:')) {
      mp4 = true;
      add(line.match(/URI="([^"]+)"/)?.[1], line.match(/BYTERANGE="([^"]+)"/)?.[1]);
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) range = line.split(':')[1];
    else if (!line.startsWith('#')) {
      if (/\.(m4s|mp4)(\?|$)/i.test(line)) mp4 = true;
      add(line, range);
      range = null;
    }
  }
  if (!parts.length) throw new Error('Empty Pinterest video.');
  const chunks = [];
  for (let i = 0; i < parts.length; i += 3) {
    chunks.push(...await Promise.all(parts.slice(i, i + 3).map(({link, bounds}) =>
      readMedia(link, async response => {
        let blob = await response.blob();
        if (bounds) {
          if (response.status === 200) blob = blob.slice(bounds.start, bounds.end + 1);
          if (blob.size !== bounds.end - bounds.start + 1) throw new Error('Incomplete Pinterest segment.');
        }
        if (!blob.size || /html|json|mpegurl/i.test(blob.type)) throw new Error('Invalid Pinterest segment.');
        return blob;
      }, bounds && bounds.start + '-' + bounds.end, 25000)
    )));
  }
  return new Blob(chunks, { type: mp4 ? 'video/mp4' : 'video/mp2t' });
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target !== 'pin-offscreen' || sender.tab) return false;
  if (msg.type === 'RELEASE') {
    release(msg.url);
    reply({ok:true});
    return false;
  }
  if (msg.type !== 'ASSEMBLE') return false;
  assemble(msg.url).then(blob => {
    const url = URL.createObjectURL(blob);
    urls.add(url);
    setTimeout(() => release(url), 3600000);
    reply({ok:true, url, ext:blob.type === 'video/mp4' ? 'mp4' : 'ts'});
  }).catch(e => reply({ok:false,error:e.message}));
  return true;
});
