// Runs on demand in the page's main world. Only inspect the marked player
// and its own component ancestors. Never use a tab's most recent CDN request.
export function readReelPlayer(token, expectedSrc) {
  // The sender URL can still be the original Explore page after pushState.
  if (!/^\/reels?(\/|$)/i.test(location.pathname)) return null;
  if (!/^[a-f0-9-]{36}$/.test(token)) return null;
  const video = document.querySelector('video[data-pinvault-reel="'+token+'"]');
  if (!video || (expectedSrc && expectedSrc !== (video.currentSrc || video.src))) return null;
  const result = {video_versions:[]};
  const seen = new WeakSet();
  function mediaUrl(value) {
    if (typeof value !== 'string') return;
    try {
      const u = new URL(value);
      if (u.protocol==='https:' && /(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/i.test(u.hostname)) return u.href;
    } catch {}
  }
  function add(raw, width, height) {
    const url=mediaUrl(raw);
    if (!url || result.video_versions.some(v=>v.url===url) || result.video_versions.length>=16) return;
    result.video_versions.push({url,width:Number(width)||0,height:Number(height)||0});
  }
  function visit(obj,depth=0) {
    if (!obj || typeof obj!=='object' || depth>6 || seen.has(obj) || Array.isArray(obj)) return;
    seen.add(obj);
    const code = obj.shortcode || obj.shortCode || obj.code;
    const id = obj.mediaId || obj.media_id || obj.pk || obj.id;
    const versions = obj.video_versions || obj.videoVersions;
    const manifest = obj.video_dash_manifest || obj.dashManifest || obj.dash_manifest || obj.dash_info?.video_dash_manifest;
    const source = obj.video_url || obj.videoUrl || obj.playable_url || obj.playable_url_quality_hd;
    const isMedia = versions || source || manifest || obj.media_type===2 || obj.is_video || obj.__typename==='GraphVideo' || obj.product_type==='clips';
    if (obj.shortcode || obj.shortCode || isMedia) {
      if (typeof code==='string' && /^[\w-]{5,24}$/.test(code)) {
        if (result.code && code!==result.code) return;
        result.code=code;
      }
    }
    if (!result.pk && (isMedia || obj.mediaId || obj.media_id) && /^\d{12,24}(_\d+)?$/.test(String(id))) {
      result.pk=String(id).split('_')[0];
    }
    if (Array.isArray(versions)) for (const v of versions.slice(0,16)) add(v?.url||v?.src,v?.width,v?.height);
    add(source,obj.width,obj.height);
    if (!result.video_dash_manifest && typeof manifest==='string' && manifest.length<2000000 && manifest.includes('<MPD')) {
      result.video_dash_manifest=manifest;
    }
    for (const k of ['media','mediaInfo','mediaData','mediaItem','video','videoData','videoInfo','post','clip','clipsMedia','data','item','node','videoConfig','videoPlayerProps','playbackData','videoDeliveryResponse','playback_video','props']) {
      visit(obj[k],depth+1);
    }
  }
  for (const source of video.querySelectorAll('source[src]')) add(source.src,video.videoWidth,video.videoHeight);
  let root=video;
  while (root.parentElement && !root.matches('article,main,li,[role=dialog]') &&
         root.parentElement.querySelectorAll('video').length===1 && root.parentElement!==document.body) root=root.parentElement;
  for (let el=video; el && root.contains(el); el=el.parentElement) {
    for (const key of Object.keys(el)) {
      if (key.startsWith('__reactProps$')) visit(el[key]);
      if (!key.startsWith('__reactFiber$')) continue;
      let fiber=el[key];
      for (let n=0;fiber && n<55;n++,fiber=fiber.return) {
        if (fiber.stateNode instanceof Element && !root.contains(fiber.stateNode)) break;
        visit(fiber.memoizedProps);
      }
    }
    const id=el.getAttribute('data-media-id');
    if (id) visit({mediaId:id});
  }
  return result;
}
