import { readReelPlayer } from './ig-player.js';
// PinVault — Background Service Worker (Manifest V3, ES module)
// Pinterest resolver lives in this file; YouTube downloads live in yt-background.js.
import { ensureOffscreen, youtubeFilename } from './yt-background.js';
import { inspectMedia, isMedia, playlists } from './pin-network.js';

// Resolves highest-quality Pinterest images, GIFs, and videos (MP4 & HLS)
// using multi-tier extraction modeled on yt-dlp's Pinterest extractor.

const TAB_VIDEO_CACHE = new Map(); // tabId -> Array<{ url, type, hash, ts }>


// ---------------------------------------------------------------------------
// 1. Passive CDN Video Sniffer (Manifest V3 read-only webRequest)
// ---------------------------------------------------------------------------
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const url = details.url;
    if (!url || !url.includes('pinimg.com/videos/')) return;

    const isMp4 = /\.mp4(\?|$)/i.test(url);
    const isHls = /\.m3u8(\?|$)/i.test(url);
    if (!isMp4 && !isHls) return;

    // Extract 32-char hex content hash if present
    const hashMatch = url.match(/\/([a-f0-9]{16,40})(?:_[^/.]+)?\.(?:mp4|m3u8)/i);
    const hash = hashMatch ? hashMatch[1].toLowerCase() : null;

    let list = TAB_VIDEO_CACHE.get(details.tabId);
    if (!list) {
      list = [];
      TAB_VIDEO_CACHE.set(details.tabId, list);
    }

    // Deduplicate and keep newest 60 entries per tab
    const existingIdx = list.findIndex((item) => item.url === url);
    if (existingIdx !== -1) list.splice(existingIdx, 1);

    list.unshift({
      url,
      type: isMp4 ? 'mp4' : 'hls',
      hash,
      ts: Date.now(),
    });
    if (list.length > 60) list.length = 60;
  },
  { urls: ['*://*.pinimg.com/videos/*'] }
);

chrome.tabs.onRemoved.addListener((tabId) => {
  TAB_VIDEO_CACHE.delete(tabId);
});

// ---------------------------------------------------------------------------
// 2. Settings & Stats Helpers
// ---------------------------------------------------------------------------
async function getSettings() {
  const data = await chrome.storage.local.get({
    useSubfolder: true,
    downloadCount: 0,
    lastFile: '',
  });
  return data;
}

let statsChain = Promise.resolve();
async function recordDownload(filename) {
  const data = await getSettings();
  await chrome.storage.local.set({
    downloadCount: (data.downloadCount || 0) + 1,
    lastFile: filename,
  });
}

function sanitizeFilename(raw, fallback = 'pinterest_media') {
  if (!raw || typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function buildFilename(pinId, title, ext, useSubfolder) {
  const safeTitle = sanitizeFilename(title, '');
  const idPart = pinId ? `pin_${pinId}` : `pin_${Date.now()}`;
  const base = safeTitle ? `${idPart}_${safeTitle}` : idPart;
  const cleanExt = ext.replace(/^\./, '').toLowerCase();
  return useSubfolder ? `Pinterest/${base}.${cleanExt}` : `${base}.${cleanExt}`;
}

function getPinterestOrigin(pageUrl) {
  try {
    const u = new URL(pageUrl);
    if (u.protocol === 'https:' && /(^|\.)pinterest\.[a-z]{2,3}(\.[a-z]{2})?$/.test(u.hostname)) return u.origin;
  } catch (_) {}
  return 'https://www.pinterest.com';
}

// ---------------------------------------------------------------------------
function guessImageExt(url) {
  const m = url.match(/\.([a-zA-Z0-9]{3,4})(?:\?|$)/);
  return m ? m[1].toLowerCase() : 'jpg';
}

function extFromContentType(ct, fallback) {
  if (!ct) return fallback;
  if (ct.includes('image/avif')) return 'avif';
  if (ct.includes('image/png')) return 'png';
  if (ct.includes('image/webp')) return 'webp';
  if (ct.includes('image/gif')) return 'gif';
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return 'jpg';
  return fallback;
}

// ---------------------------------------------------------------------------
async function fetchPinResourceJson(pinId, origin) {
  const options = {
    id: pinId,
    field_set_key: 'unauth_react_main_pin',
  };
  const apiUrl = `${origin}/resource/PinResource/get/?source_url=${encodeURIComponent(
    `/pin/${pinId}/`
  )}&data=${encodeURIComponent(JSON.stringify({ options }))}`;

  try {
    const res = await fetch(apiUrl, {
      credentials: 'include', signal: AbortSignal.timeout(5500),
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        'X-Pinterest-AppState': 'active',
        'X-Pinterest-PWS-Handler': 'www/pin/[id].js',
        Accept: 'application/json, text/javascript, */*; q=0.01',
      },
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.resource_response?.data || null;
  } catch (_) {
    return null;
  }
}

// Read only the requested pin. Page state also contains unrelated recommendations.
async function pagePin(id, origin) {
  try {
    const response = await fetch(origin + '/pin/' + id + '/', {
      credentials:'include', signal:AbortSignal.timeout(6500),
    });
    if (!response.ok) return null;
    const html = await response.text();
    const matches = [];
    function visit(obj, depth = 0) {
      if (!obj || typeof obj !== 'object' || depth > 28) return;
      if (String(obj.entityId ?? obj.pinId ?? obj.pin_id ?? obj.id) === id &&
          (obj.images || obj.videos || obj.video_list || obj.story_pin_data || obj.storyPinData || obj.videoList || obj.videoDataV2)) {
        matches.push(obj);
        return;
      }
      for (const value of Object.values(obj)) visit(value, depth + 1);
    }
    for (const [,body] of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
      if (!body.includes(id) || !body.includes('pinimg')) continue;
      // Relay wraps a JSON payload in a function call. Parse the second
      // argument strictly as JSON. Never execute scripts from the page.
      const relay = body.match(/^\s*window\.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__\(\s*"[^"]*"\s*,\s*([\s\S]+)\)\s*;?\s*$/);
      try { visit(JSON.parse(relay ? relay[1] : body)); } catch {}
    }
    const og = {};
    for (const [tag] of html.matchAll(/<meta\b[^>]+>/gi)) {
      const key = tag.match(/property=["']og:(image|video(?::secure_url|:url)?)["']/i)?.[1];
      const url = tag.match(/content=["']([^"']+)["']/i)?.[1]?.replaceAll('&amp;', '&');
      if (key && isMedia(url)) og[key] = {url};
    }
    if (!response.redirected || response.url.includes('/pin/' + id)) {
      matches.push({images:{orig:og.image}, video_list: Object.fromEntries(Object.entries(og).filter(([k])=>k.startsWith('video')))});
    }
    return matches;
  } catch { return null; }
}

function assetId(url) {
  return url?.match(/\/([a-f0-9]{16,64})(?:_[^/.?]+)?\.[a-z0-9]+(?:\?|$)/i)?.[1]?.toLowerCase();
}

function candidates(payload, tabId) {
  const videos = new Map(), images = new Map();
  const photoId = assetId(payload.imgUrl || payload.displayedUrl);
  const videoId = assetId(payload.videoUrl);
  function video(url, meta = {}, key = '') {
    if (!isMedia(url) || !/\.(mp4|m3u8)(?:\?|$)/i.test(url)) return;
    const height = Number((key + ' ' + url).match(/(?:^|[\/_])(\d{3,4})p\b/i)?.[1]) || 0;
    const pixels = meta.width * meta.height || Math.round(height * height * 16 / 9);
    if (videos.has(url) && videos.get(url).pixels >= pixels) return;
    videos.set(url, {url, pixels, bitrate:Number(meta.bitrate)||0, hls:/\.m3u8(\?|$)/i.test(url)});
  }
  function image(url, meta = {}, key = '') {
    if (!isMedia(url)) return;
    const width = Number(meta.width) || Number(url.match(/\/(\d+)x\d*\//)?.[1]) || 0;
    const original = /\/originals\//.test(url) || /^(orig|originals?)$/i.test(key);
    const score = (original ? 100000 : 0) + width;
    if (!images.has(url) || images.get(url).score < score) images.set(url,{url,score});
  }
  function collect(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 15) return;
    if (Array.isArray(obj)) {
      const current = obj.length > 1 && (videoId || photoId)
        ? obj.find(o => JSON.stringify(o)?.includes(videoId || photoId)) : null;
      for (const item of current ? [current] : obj) collect(item, depth + 1);
      return;
    }
    for (const [key, meta] of Object.entries(obj.images || {})) image(meta?.url, meta, key);
    for (const [field, list] of Object.entries(obj)) {
      if (!/^(?:videoList|video_list|v_hlsv\d+_video_list)/i.test(field) || !list || typeof list !== 'object') continue;
      for (const [key, meta] of Object.entries(list)) video(meta?.url,meta,key);
    }
    for (const key of ['videos','video','videoDataV2','videoData','video_data','video_data_v2','story_pin_data','storyPinData','pages','blocks','data','carousel_data','carouselData','items','media','image','pin']) {
      collect(obj[key], depth+1);
    }
  }
  video(payload.videoUrl);
  image(payload.imgUrl);
  image(payload.displayedUrl);
  for (const item of TAB_VIDEO_CACHE.get(tabId) || []) {
    if (item.hash && item.hash === (videoId || photoId) && Date.now()-item.ts < 300000) video(item.url);
  }
  return {videos,images,collect};
}

function photoChoices(images, payload) {
  const sorted = [...images.values()].sort((a,b)=>b.score-a.score);
  const result = new Set();
  const clicked = assetId(payload.imgUrl || payload.displayedUrl);
  const same = sorted.filter(x=>clicked && assetId(x.url) === clicked);
  // A carousel's cover image can be a different asset from the visible slide.
  const group = same.length ? sorted.filter(item=>!assetId(item.url) || assetId(item.url)===clicked) : sorted;
  for (const item of group) if (item.score >= 100000) result.add(item.url);
  const base = same[0]?.url || group[0]?.url;
  if (base) {
    const src = new URL(base);
    const match = src.pathname.match(/^\/(?:originals|\d+x\d*(?:_[^/]*)?)(\/.+)\.([a-z0-9]+)$/i);
    if (match) {
      const [,path,ext] = match;
      for (const type of new Set([ext,'jpg','png','webp','gif','avif'])) {
        result.add(src.origin + '/originals' + path + '.' + type + src.search);
      }
      for (const size of [1200,736,564,474,236]) {
        const url = src.origin + '/' + size + 'x' + path + '.' + ext + src.search;
        if (!images.has(url)) group.push({url,score:size});
      }
    }
  }
  for (const item of group.sort((a,b)=>b.score-a.score)) result.add(item.url);
  return [...result].map(url=>({url,kind:'image'}));
}

async function movieChoices(videos) {
  const choices = new Map();
  const add = c => {
    if (!choices.has(c.url) || choices.get(c.url).pixels < c.pixels) choices.set(c.url,c);
  };
  const streams = [...videos.values()];
  for (const v of streams) if (!v.hls) add(v);
  await Promise.all(streams.filter(v=>v.hls).map(async v=>{
    try { for (const item of await playlists(v.url,v.pixels)) add(item); } catch {}
    if (!v.url.includes('/hls/') || streams.some(item=>!item.hls)) return;
    for (const [folder, pixels] of [['1080p',2073600],['720p',921600],['expMp4',0]]) {
      const url = v.url.replace('/iht/hls/','/mc/hls/').replace('/hls/','/'+folder+'/')
        .replace(/\.m3u8(?=\?|$)/i,folder === 'expMp4' ? '_t1.mp4' : '.mp4');
      if (!videos.has(url)) add({url,pixels,derived:true});
    }
  }));
  return [...choices.values()].sort((a,b)=>b.pixels-a.pixels || Number(!!a.derived)-Number(!!b.derived)
    || Number(!!a.hls)-Number(!!b.hls) || (b.bitrate||0)-(a.bitrate||0))
    .map(c=>({...c,kind:'video'}));
}

// A Chrome download ID only confirms acceptance. Watch the final state, including
// downloads that completed before the listener could see the ID.
const watching = new Map();
chrome.downloads.onChanged.addListener(delta => {
  if (delta.state) watching.get(delta.id)?.(delta.state.current, delta.error?.current);
});

function waitForFile(id) {
  return new Promise((resolve,reject)=>{
    const finish = (state, reason) => {
      if (state !== 'complete' && state !== 'interrupted') return;
      watching.delete(id);
      if (state === 'complete') return resolve();
      const retryable = /^(NETWORK_|SERVER_)/.test(reason || '');
      reject(Object.assign(new Error('Chrome interrupted the download (' + (reason || 'unknown') + ').'), {stop:!retryable}));
    };
    watching.set(id,finish);
    chrome.downloads.search({id}).then(([item])=>{
      if (item) finish(item.state,item.error);
      else finish('interrupted','FILE_REMOVED');
    }).catch(()=>{}); // onChanged remains active
  });
}

// Chrome calls the extension's single filename listener even for its own
// downloads. An empty suggestion can discard the requested path for blob URLs.
// Register before download() because the event can precede its promise.
const blobFilenames = new Map();
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const filename = blobFilenames.get(item.url) || blobFilenames.get(item.finalUrl) || youtubeFilename(item);
  if (filename) suggest({filename, conflictAction:'uniquify'});
  else suggest();
});

async function saveBlobFile(url, filename) {
  blobFilenames.set(url, filename);
  try {
    const id = await chrome.downloads.download({url, filename, saveAs:false, conflictAction:'uniquify'});
    await waitForFile(id);
    return id;
  } finally {
    blobFilenames.delete(url);
  }
}

async function saveChoice(choice, payload, settings, title) {
  let url = choice.url;
  let ext = 'mp4';
  if (choice.hls) {
    await ensureOffscreen();
    const result = await chrome.runtime.sendMessage({target:'pin-offscreen',type:'ASSEMBLE',url});
    if (!result?.ok) throw new Error(result?.error || 'Pinterest video assembly failed.');
    url = result.url;
    ext = result.ext;
  } else {
    const ct = await inspectMedia(url,choice.kind);
    if (choice.kind === 'image') ext = extFromContentType(ct,guessImageExt(url));
  }
  try {
    const filename = buildFilename(payload.pinId,title,ext,settings.useSubfolder);
    const downloadId = choice.hls
      ? await saveBlobFile(url,filename)
      : await chrome.downloads.download({url,filename,conflictAction:'uniquify',saveAs:false});
    if (!choice.hls) await waitForFile(downloadId);
    statsChain = statsChain.then(()=>recordDownload(filename)).catch(()=>{});
    await statsChain;
    return {ok:true,kind:choice.kind,filename,downloadId};
  } finally {
    if (choice.hls) chrome.runtime.sendMessage({target:'pin-offscreen',type:'RELEASE',url}).catch(()=>{});
  }
}

async function downloadPin(payload, tabId) {
  const settings = await getSettings();
  const origin = getPinterestOrigin(payload.pageUrl);
  const pinId = /^\d{5,25}$/.test(payload.pinId) ? payload.pinId : null;
  const media = candidates(payload, tabId);
  let title = payload.title, lastError;
  const tried = new Set();
  async function attempt(choices) {
    for (const choice of choices) {
      if (tried.has(choice.url)) continue;
      tried.add(choice.url);
      try { return await saveChoice(choice,payload,settings,title); }
      catch (error) {
        if (error.stop || /cancel|permission|blocked by/i.test(error.message)) throw error;
        lastError = error;
      }
    }
  }
  let data;
  if (pinId) {
    data = await fetchPinResourceJson(pinId,origin);
    if (data?.id && String(data.entityId ?? data.id)!==pinId) data = null;
    media.collect(data);
    title ||= data?.title || data?.grid_title || data?.description;
  }
  const wantsVideo = payload.mediaType === 'video' || !!payload.videoUrl;
  let checkedPage = false;
  async function supplement() {
    if (!pinId || checkedPage) return;
    checkedPage = true;
    for (const pin of await pagePin(pinId,origin) || []) media.collect(pin);
  }
  if (!data || ((wantsVideo || data.story_pin_data_id || data.storyPinDataId) && !media.videos.size) ||
      (!media.videos.size && ![...media.images.values()].some(x=>x.score>=100000))) await supplement();
  if (payload.mediaType !== 'image' && (wantsVideo || media.videos.size)) {
    let result = await attempt(await movieChoices(media.videos));
    if (result) return result;
    if (!checkedPage && pinId) {
      await supplement();
      result = await attempt(await movieChoices(media.videos));
      if (result) return result;
    }
    throw lastError || new Error('No playable video was found for this pin.');
  }
  let result = await attempt(photoChoices(media.images,payload));
  if (result) return result;
  if (!checkedPage && pinId) {
    await supplement();
    result = await attempt(photoChoices(media.images,payload));
    if (result) return result;
  }
  throw lastError || new Error('No downloadable image was found for this pin.');
}

// Capture every click independently. Keep the MV3 worker alive only while busy.
const pendingPins = [];
let activePins = 0, heartbeat;
function pumpPins() {
  while (activePins < 5 && pendingPins.length) {
    const {payload,tabId,reply,instagram} = pendingPins.shift();
    activePins++;
    heartbeat ??= setInterval(()=>chrome.runtime.getPlatformInfo().catch(()=>{}),20000);
    (instagram ? downloadInstagram(payload) : downloadPin(payload,tabId))
      .then(reply, error=>reply({ok:false,error:error.message || 'Pinterest download failed.'}))
      .catch(()=>{}) // The user may already have left the initiating tab.
      .finally(()=>{
        activePins--;
        pumpPins();
        if (!activePins) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
      });
  }
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if (message?.type === 'READ_REEL_PLAYER') {
    if (!sender.tab || !/^https:\/\/(www\.)?instagram\.com(:\d+)?\//i.test(sender.url||'')) return false;
    chrome.scripting.executeScript({
      target:{tabId:sender.tab.id,frameIds:[sender.frameId]},
      world:'MAIN',func:readReelPlayer,args:[message.token,message.src||''],
    }).then(([entry])=>reply(entry?.result||null),()=>reply(null));
    return true;
  }
  const instagram = message?.type === 'DOWNLOAD_INSTAGRAM';
  if (!instagram && message?.type !== 'DOWNLOAD_PIN') return false;
  if (instagram && !/^https:\/\/(www\.)?instagram\.com(:[0-9]+)?\//i.test(sender.url || '')) return false;
  pendingPins.push({instagram,payload:message.payload || {},tabId:sender.tab?.id ?? -1,reply});
  pumpPins();
  return true;
});

async function instagramEngine(type, fields) {
  const response = await chrome.runtime.sendMessage({target:'ig-offscreen',type,...fields});
  if (!response?.ok) throw new Error(response?.error || 'Instagram downloader is unavailable.');
  return response.data;
}

async function downloadInstagram(payload) {
  await ensureOffscreen();
  const choices = await instagramEngine('IG_LIST',{payload});
  const settings = await getSettings();
  const folder = settings.useSubfolder ? 'Instagram/' : '';
  const code = /^[\w-]{5,24}$/.test(payload.code) ? payload.code : Date.now();
  const suffix = payload.slideIndex > 0 ? '_' + (payload.slideIndex+1) : '';
  let lastError;
  for (const choice of choices) {
    let file;
    try {
      file = await instagramEngine('IG_PREPARE',{choice});
      const filename = folder + 'instagram_' + code + suffix + '.' + file.ext;
      const downloadId = await saveBlobFile(file.url,filename);
      statsChain = statsChain.then(()=>recordDownload(filename)).catch(()=>{});
      await statsChain;
      return {ok:true,kind:choice.kind,filename,downloadId};
    } catch (error) {
      if (file || error.stop) throw error;
      lastError=error;
    } finally {
      if (file) instagramEngine('RELEASE',{url:file.url}).catch(()=>{});
    }
  }
  if (!lastError && payload.reelFeed) throw new Error('No video source found for this Reel. Let it start playing, then retry.');
  throw lastError || new Error('Open the Instagram post and try again. Sign in if Instagram requires it.');
}

// Pinterest's native player often has a blob: source. Its timestamped poster
// identifies the master playlist, even when the card has no pin link.
function posterPlaylist(payload, tabId) {
  const poster = payload.poster || payload.imgUrl;
  if (!isMedia(poster)) return;
  const match = new URL(poster).pathname.match(/\/videos\/thumbnails\/[^/]+\/((?:[a-f0-9]{2}\/){3}([a-f0-9]{32}))(?:\.\d+)?\.\w+$/i);
  if (!match) return;
  const cached = TAB_VIDEO_CACHE.get(tabId)?.find(item =>
    item.type === 'hls' && item.hash === match[2] && new URL(item.url).pathname.endsWith('/'+match[2]+'.m3u8'));
  return cached?.url || 'https://v1.pinimg.com/videos/iht/hls/'+match[1]+'.m3u8';
}

// Hover requests only return playback URLs. They never enter the download queue.
async function previewUrls(payload, sender) {
  const source = new URL(sender.url);
  if (/^(www\.)?instagram\.com$/i.test(source.hostname)) {
    await ensureOffscreen();
    const choices = await instagramEngine('IG_LIST',{payload});
    // Prefer a single playable MP4 with sound over a video-only DASH track.
    return choices.filter(c=>c.kind==='video' && !c.dash).map(c=>c.url);
  }
  if (!/(^|\.)pinterest\.[a-z]{2,3}(\.[a-z]{2})?$/i.test(source.hostname)) return [];
  const media = candidates(payload,sender.tab.id);
  const playlist = posterPlaylist(payload,sender.tab.id);
  if (playlist && !payload.silentUrl && !payload.recover) {
    return [...new Set([payload.videoUrl,playlist].filter(url=>isMedia(url) && /\.(?:mp4|m3u8)(?:[?#]|$)/i.test(url)))];
  }
  // A muted thumbnail stream may have no audio track. Look up the full
  // pin even when we already know the URL of its silent preview.
  const direct = () => [...media.videos.values()]
    .filter(v=>!v.hls && v.url!==payload.silentUrl && (!payload.recover || v.url!==payload.videoUrl))
    .sort((a,b)=>b.pixels-a.pixels).map(v=>v.url);
  if (/^\d{5,25}$/.test(payload.pinId) && !direct().length) {
    // An unlabelled story pin can report isVideo=false and have only a JPG
    // on the grid. Its actual video lives in the pin page's story blocks.
    if (!payload.isVideo) {
      for (const item of await pagePin(payload.pinId,source.origin) || []) media.collect(item);
    }
    if (!direct().length) {
      const data = await fetchPinResourceJson(payload.pinId,source.origin);
      if (!data?.id || String(data.entityId ?? data.id)===payload.pinId) media.collect(data);
    }
    if (payload.isVideo && !direct().length) {
      for (const item of await pagePin(payload.pinId,source.origin) || []) media.collect(item);
    }
  }
  const streams = [...media.videos.values()].filter(v => v.hls && v.url !== payload.silentUrl);
  // Pass actual playlists to the hover player. It handles variants and
  // separate audio tracks, with no need to assemble a download.
  streams.sort((a,b)=>b.pixels-a.pixels);
  return [...direct(), ...streams.map(v=>v.url)];
}

chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if (msg?.type!=='HOVER_PREVIEW' || !sender.tab) return false;
  previewUrls(msg.payload,sender).then(urls=>reply({urls}),()=>reply({urls:[]}));
  return true;
});
