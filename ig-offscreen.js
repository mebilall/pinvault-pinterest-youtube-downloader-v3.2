// Instagram resolver. Preview lookups return streams without preparing download files.
import { BlobSource, mergeToMp4 } from './yt-mux.js';
import { BufferTarget } from './lib/mediabunny.min.mjs';

function mediaUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password ||
        !/(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/i.test(u.hostname)) return '';
    // Player requests may carry a byte window. Preserve the other signed
    // query parameters byte-for-byte when requesting the complete file.
    if (/[?&](bytestart|byteend)=/i.test(u.search)) {
      const query=u.search.slice(1).split('&').filter(x=>!/^(bytestart|byteend)=/i.test(x));
      u.search=query.join('&');
    }
    return u.href;
  } catch { return ''; }
}

function numericId(code) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let n = 0n;
  for (const ch of code) n = n * 64n + BigInt(alphabet.indexOf(ch));
  return String(n);
}

async function lookup(payload) {
  const {code,route} = payload;
  if (!/^[\w-]{5,24}$/.test(code)) return [];
  const id = numericId(code);
  const root = 'https://www.instagram.com';
  try {
    const r = await fetch(root+'/api/v1/media/'+id+'/info/', {
      credentials:'include',signal:AbortSignal.timeout(7000),
      headers:{'X-IG-App-ID':'936619743392459',Accept:'application/json'},
    });
    const item = r.ok && (await r.json()).items?.[0];
    if (item && (!item.code || item.code===code)) return [item];
  } catch {}
  const items = [];
  // A public permalink may also contain the post's original media versions.
  try {
    const r = await fetch(root+(/^reel/.test(route)?'/reel/':'/p/')+code+'/', {
      credentials:'include',signal:AbortSignal.timeout(8000),
    });
    if (!r.ok || (r.redirected && !r.url.includes('/'+code+'/'))) return [];
    const html = await r.text();
    function visit(obj,depth=0) {
      if (!obj || typeof obj!=='object' || depth>40) return;
      if (obj.code===code || obj.shortcode===code || String(obj.pk)===id) items.push(obj);
      else for (const value of Object.values(obj)) visit(value,depth+1);
    }
    for (const [,body] of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
      if (!body.includes(code) && !body.includes(id)) continue;
      try { visit(JSON.parse(body)); } catch {}
    }
    if (!items.length) {
      const og = {};
      for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
        const name = tag.match(/property=["']og:(video|image)(?::secure_url|:url)?["']/i)?.[1];
        const url = tag.match(/content=["']([^"']+)["']/i)?.[1]?.replaceAll('&amp;','&');
        if (name && mediaUrl(url)) og[name==='video'?'video_url':'display_url']=url;
      }
      items.push(og);
    }
  } catch {}
  return items;
}

function imageList(item) {
  return [...(item.image_versions2?.candidates||[]), ...(item.display_resources||[]),
    {url:item.display_url,width:item.dimensions?.width,height:item.dimensions?.height}];
}

function selected(item, payload) {
  const slides = item.carousel_media || item.edge_sidecar_to_children?.edges?.map(e=>e.node);
  if (!slides?.length) return item;
  const path = mediaUrl(payload.poster).split('?')[0].split('/').pop();
  const match = path && slides.find(slide=>imageList(slide).some(i=>(i.url||i.src||'').split('?')[0].endsWith('/'+path)));
  return match || slides[payload.slideIndex] || null;
}

function dashTracks(xml) {
  if (!xml || typeof xml!=='string' || xml.length>2000000 || /<!DOCTYPE/i.test(xml)) return [];
  const doc = new DOMParser().parseFromString(xml,'application/xml');
  const video=[], audio=[];
  for (const rep of doc.getElementsByTagNameNS('*','Representation')) {
    const attr = name=>rep.getAttribute(name)||rep.parentElement.getAttribute(name);
    const url = mediaUrl(rep.getElementsByTagNameNS('*','BaseURL')[0]?.textContent.trim());
    if (!url || rep.parentElement.querySelector('ContentProtection,SegmentTemplate')) continue;
    const track={url,width:+attr('width'),height:+attr('height'),bitrate:+attr('bandwidth')};
    const type = attr('mimeType')||attr('contentType')||'';
    if (type.startsWith('audio')) audio.push(track);
    else if (type.startsWith('video')) video.push(track);
  }
  const best = audio.sort((a,b)=>b.bitrate-a.bitrate)[0];
  return video.map(v=>({...v,audio:best?.url,dash:true}));
}

async function choices(payload) {
  const list = [];
  let isVideo = payload.video;
  function add(kind,meta) {
    const url=mediaUrl(meta.url||meta.src);
    if (!url) return;
    const width=Number(meta.width||meta.config_width)||0;
    const height=Number(meta.height||meta.config_height)||width;
    list.push({kind,url,pixels:width*height,bitrate:Number(meta.bitrate)||0,audio:meta.audio,dash:meta.dash});
  }
  const items = await lookup(payload);
  if (payload.player) items.push(payload.player);
  if (payload.embedded && !items.some(m=>m.carousel_media || m.edge_sidecar_to_children)) items.push(payload.embedded);
  for (const item of items) {
    const m=selected(item,payload);
    if (!m) continue;
    isVideo ||= m.is_video || m.media_type===2 || !!m.video_url || !!m.video_versions?.length;
    for (const v of m.video_versions||[]) add('video',v);
    add('video',{url:m.video_url,...m.dimensions});
    for (const v of dashTracks(m.video_dash_manifest || m.dash_info?.video_dash_manifest)) add('video',v);
    for (const img of imageList(m)) add('image',img);
  }
  add('video',{url:payload.direct,width:payload.width,height:payload.height});
  add('image',{url:payload.poster,width:payload.width,height:payload.height});
  for (const src of (payload.srcset||'').split(',')) {
    const [url,w]=src.trim().split(/\s+/);
    const width=parseFloat(w);
    add('image',{url,width,height:width*payload.height/payload.width});
  }
  const kind = isVideo || list.some(i=>i.kind==='video') ? 'video':'image';
  const ranked=list.filter(c=>c.kind===kind).sort((a,b)=>b.pixels-a.pixels || b.bitrate-a.bitrate);
  const seen=new Set();
  return ranked.filter(c=>{
    const key = c.url+'|'+(c.audio||'');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function fetchTrack(url,kind) {
  if (!mediaUrl(url)) throw new Error('Invalid Instagram media link.');
  const r=await fetch(url,{signal:AbortSignal.timeout(120000),credentials:'omit'});
  const type=r.headers.get('content-type')||'';
  if (!r.ok || !mediaUrl(r.url) || /html|json|mpegurl/i.test(type)) throw new Error('Instagram media unavailable.');
  const data=await r.blob();
  const head=String.fromCharCode(...new Uint8Array(await data.slice(0,40).arrayBuffer()));
  if (!data.size || (kind==='image' ? !/^\xff\xd8\xff|^\x89PNG|^RIFF|^GIF8|ftypavi/.test(head) : !/ftyp|moov|mdat/.test(head)))
    throw new Error('Instagram returned invalid media.');
  return data;
}

const urls=new Set();
function release(url) {
  if (urls.delete(url)) URL.revokeObjectURL(url);
}
async function prepare(c) {
  let data=await fetchTrack(c.url,c.kind);
  if (c.audio) {
    const audio=await fetchTrack(c.audio,'audio');
    const target=new BufferTarget();
    await mergeToMp4({videoSource:new BlobSource(data),audioSource:new BlobSource(audio),target});
    data=new Blob([target.buffer],{type:'video/mp4'});
  }
  const url=URL.createObjectURL(data);
  urls.add(url);
  setTimeout(()=>release(url),3600000);
  const ext=c.kind==='video'?'mp4':({'image/webp':'webp','image/png':'png','image/avif':'avif','image/gif':'gif'}[data.type]||'jpg');
  return {url,ext};
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if (msg?.target!=='ig-offscreen'||sender.tab) return false;
  if (msg.type==='RELEASE') {release(msg.url);reply({ok:true});return false;}
  const task=msg.type==='IG_LIST'?choices(msg.payload):prepare(msg.choice);
  task.then(data=>reply({ok:true,data}),err=>reply({ok:false,error:err.message}));
  return true;
});
