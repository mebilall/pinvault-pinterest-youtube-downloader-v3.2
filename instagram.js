// PinVault on Instagram. Hover previews and click-to-download use separate requests.
(() => {
  'use strict';
  if (window.__pinVaultInstagram) return;
  window.__pinVaultInstagram = true;
  const ICON_DOWNLOAD = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
  const ICON_SPINNER = `<svg class="pinvault-spin" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 2a10 10 0 1 0 10 10"/></svg>`;
  const ICON_CHECK = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
  const ICON_ERROR = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;

  // -------------------------------------------------------------------------
  // 2. Toast Notification
  // -------------------------------------------------------------------------
  let toastTimer = null;
  function showToast(text, isError = false) {
    let toast = document.getElementById('pinvault-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'pinvault-toast';
      document.documentElement.appendChild(toast);
    }
    toast.textContent = text;
    toast.className = isError ? 'pinvault-toast pinvault-toast-err show' : 'pinvault-toast show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('show');
    }, 2800);
  }

  // -------------------------------------------------------------------------

  const btn = document.createElement('button');
  btn.id = 'pinvault-floating-btn';
  btn.type = 'button';
  btn.className = 'pinvault-dl-btn';
  document.documentElement.append(btn);

  const resultsPath = /^\/(?:explore|search|popular)(?:\/|$)/i;
  const postPath = /\/(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,24})(?:\/|$)/;
  const links = 'a[href*="/p/"],a[href*="/reel/"],a[href*="/reels/"],a[href*="/tv/"]';
  const pending = new Map();
  let active, x = -1, y = -1, frame, press;
  const inside = r => x >= r.left && x < r.right && y >= r.top && y < r.bottom;

  function postFor(media) {
    const own = media.closest(links);
    if (own && postPath.test(own.pathname)) return own;
    // Stop at the smallest container identifying a single post.
    for (let el = media.parentElement; el && el !== document.body; el = el.parentElement) {
      if (el.matches('main,section[role=main]')) break;
      const anchors = [...el.querySelectorAll(links)].filter(a=>postPath.test(a.pathname));
      if (anchors.length) {
        const time = anchors.find(a=>a.querySelector('time'));
        if (time) return time;
        if (new Set(anchors.map(a=>a.pathname.match(postPath)[2])).size === 1) return anchors[0];
        break;
      }
      if (el.matches('article,[role=dialog]')) break;
    }
    return postPath.test(location.pathname) ? location : null;
  }

  const dialogs = 'dialog[open],[role="dialog"],[aria-modal="true"]';
  function visible(el) {
    if (el.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 &&
      r.top < innerHeight && r.left < innerWidth && getComputedStyle(el).visibility !== 'hidden';
  }

  function viewerRoot() {
    const onPost = postPath.test(location.pathname) && !/^\/reels\//i.test(location.pathname);
    for (const dialog of [...document.querySelectorAll(dialogs)].reverse()) {
      if (!visible(dialog)) continue;
      if (!onPost && dialog.querySelector('input[type=search],input[placeholder*="Search" i]')) continue;
      return dialog;
    }
    // Some Instagram layouts render the open post as an article without a dialog role.
    if (onPost) {
      for (const article of [...document.querySelectorAll('article')].reverse()) {
        if (!visible(article)) continue;
        if (article.querySelector('video,img') && !article.closest(links)) return article;
      }
    }
    return null;
  }

  function viewerMedia(root) {
    // Ignore the cursor and choose the largest visible slide in the viewer.
    let best, area = 0;
    const bounds = root.getBoundingClientRect();
    for (const el of root.querySelectorAll('video,img')) {
      if (el.closest('header,nav,[role=navigation]') || /profile picture/i.test(el.alt||'') || !visible(el)) continue;
      const r = el.getBoundingClientRect();
      let left = Math.max(0,bounds.left,r.left), right = Math.min(innerWidth,bounds.right,r.right);
      let top = Math.max(0,bounds.top,r.top), bottom = Math.min(innerHeight,bounds.bottom,r.bottom);
      // A hidden carousel slide can have a full rectangle outside the slide viewport.
      // Check clipping instead of relying on pointer events on Instagram's video.
      for (let parent=el.parentElement; parent && parent!==root; parent=parent.parentElement) {
        const style=getComputedStyle(parent);
        if (style.overflowX==='visible' && style.overflowY==='visible') continue;
        const clip=parent.getBoundingClientRect();
        if (style.overflowX!=='visible') {
          left=Math.max(left,clip.left);
          right=Math.min(right,clip.right);
        }
        if (style.overflowY!=='visible') {
          top=Math.max(top,clip.top);
          bottom=Math.min(bottom,clip.bottom);
        }
      }
      if (right-left < 85 || bottom-top < 85) continue;
      const score = (right-left)*(bottom-top) + (el.tagName==='VIDEO' ? 1 : 0);
      if (score > area) { area=score; best=el; }
    }
    return best;
  }

  function findMedia() {
    const stack = document.elementsFromPoint(x,y);
    const eligible = m => {
      if (m.closest('header,nav,aside,[role=navigation]') || /profile picture/i.test(m.alt||'')) return false;
      const r = m.getBoundingClientRect();
      return r.width >= 85 && r.height >= 85 && inside(r);
    };
    for (const el of stack) {
      if (el === btn || btn.contains(el)) return active?.media;
      if (el.matches('video,img') && eligible(el)) return el;
      // Instagram often places a transparent layer above its player.
      if (el.matches('div,a,article,li') && el.childElementCount && el.childElementCount < 40) {
        const r = el.getBoundingClientRect();
        if (r.height > innerHeight * 2 || !inside(r)) continue;
        const match = [...el.querySelectorAll('video,img')].find(eligible);
        if (match) return match;
      }
    }
  }

  function describe(media) {
    const link = viewerRoot()?.contains(media) && postPath.test(location.pathname) ? location : postFor(media);
    const match = link?.pathname.match(postPath);
    const isVideo = media.tagName === 'VIDEO';
    const src = media.currentSrc || media.src || '';
    if (!match && (!isVideo || !(resultsPath.test(location.pathname) || /^\/reels?(?:\/|$)/i.test(location.pathname)))) return null;
    const code = match?.[2] || '';
    const slide = media.closest('li');
    const siblings = slide ? [...slide.parentElement.children].filter(el=>el.matches('li') && el.querySelector('img,video')) : [];
    const index = Number(new URLSearchParams(link?.search).get('img_index')) - 1;
    const reelFeed = /^\/reels?(?:\/|$)/i.test(location.pathname) && !media.closest(dialogs);
    const slideIndex = reelFeed ? 0 : index >= 0 ? index : Math.max(0,siblings.indexOf(slide));
    const poster = isVideo ? media.poster || media.parentElement?.querySelector('img')?.currentSrc : src;
    const tile = media.closest(links);
    const video = isVideo || /^reel/.test(match?.[1]) ||
      !!tile?.querySelector('svg[aria-label*="Reel" i],svg[aria-label*="video" i]');
    return {
      media, key: [code, slideIndex, poster || src].join('|'),
      payload: {code, route: match?.[1] || (reelFeed ? 'reel' : undefined), reelFeed, video, slideIndex, poster,
        direct: isVideo ? src : '', width: media.videoWidth || media.naturalWidth, height: media.videoHeight || media.naturalHeight,
        srcset: isVideo ? '' : media.srcset || ''},
    };
  }

  function render(state) {
    const label = {busy:'Downloading…',done:'Saved',err:'Failed — click to retry'}[state] || 'Download Instagram media';
    if (btn.title !== label) {
      btn.title = label;
      btn.setAttribute('aria-label',label);
      btn.innerHTML = {busy:ICON_SPINNER,done:ICON_CHECK,err:ICON_ERROR}[state] || ICON_DOWNLOAD;
      for (const type of ['busy','done','err']) btn.classList.toggle('pinvault-'+type,state===type);
    }
  }

  function previewReel(info) {
    const {media,payload} = info;
    const grid = resultsPath.test(location.pathname) ||
      media.closest('[role=search], [role=dialog], nav')?.querySelector('input[type=search],input[placeholder*="Search" i]');
    if (!grid) return;
    const tile = media.closest(links) || media.closest('article') || media.parentElement;
    const native = tile?.querySelector('video');
    // Popular results use /p/ for both videos and photos, often without a
    // labelled Reel icon. Check the post after the hover delay. Only actual
    // video streams returned by the preview resolver are eligible for playback.
    const unknownPost = payload.route === 'p' && /^\/popular(?:\/|$)/i.test(location.pathname);
    if (!payload.video && !native && !unknownPost) return;
    pinVaultPreviews.start(media,tile,info.key,true,()=>({
      ...payload, embedded:pageMedia(payload),
    }));
  }

  function hide() { pinVaultPreviews.stop(); active = null; btn.classList.remove('pinvault-visible'); }
  function update(force = false) {
    const viewer = viewerRoot();
    if (viewer) pinVaultPreviews.stop();
    if (!viewer && (x < 0 || y < 0)) return hide();
    if (!viewer && !active?.viewer && !force && active?.media.isConnected && inside(active.media.getBoundingClientRect())) {
      previewReel(active);
      return;
    }
    const media = viewer ? viewerMedia(viewer) : findMedia();
    if (!media?.isConnected) return hide();
    const info = describe(media);
    if (!info) return hide();
    if (active?.key !== info.key) render(pending.has(info.key) ? 'busy' : '');
    info.viewer = viewer;
    active = info;
    if (!viewer) previewReel(info);
    const r = media.getBoundingClientRect();
    btn.style.left = Math.round(scrollX + Math.max(6,r.left+10)) + 'px';
    btn.style.top = Math.round(scrollY + Math.max(6,r.top+10)) + 'px';
    btn.classList.add('pinvault-visible');
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(()=>{frame=0;update(true);});
  }
  document.addEventListener('pointermove',e=>{
    x=e.clientX; y=e.clientY;
    if (!btn.contains(e.target) && !(active?.viewer?.isConnected && visible(active.viewer))) update();
  },{capture:true,passive:true});
  document.documentElement.addEventListener('pointerleave',()=>{x=-1;if (!active?.viewer) hide();});
  // Instagram opens and replaces the viewer without a page load or mouse move.
  new MutationObserver(records=>{
    if (records.some(r=>r.target!==btn && !btn.contains(r.target) &&
      (active?.viewer || r.target.closest?.(dialogs) ||
       [...r.addedNodes,...r.removedNodes].some(n=>n.nodeType===1 &&
         (n.matches(dialogs+',article') || n.querySelector(dialogs+',article')))))) schedule();
  }).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-hidden','aria-modal','role','open','src']});
  window.addEventListener('popstate',schedule);
  document.addEventListener('transitionend',e=>{if (active?.viewer?.contains(e.target) || e.target.matches?.(dialogs)) schedule();},true);
  schedule();
  window.addEventListener('scroll',schedule,true);
  window.addEventListener('resize',schedule);
  document.addEventListener('loadedmetadata',schedule,true);

  // A Reels player can use a blob URL without a permalink. Match only the
  // displayed poster or exact post code, never the last video played in a tab.
  function pageMedia(payload) {
    const name = payload.poster?.split('?')[0].split('/').pop();
    const needle = payload.code || name;
    if (!needle || needle.length < 5) return;
    function find(obj, depth=0) {
      if (!obj || typeof obj!=='object' || depth>36) return;
      const images = obj.image_versions2?.candidates || [];
      const matches = payload.code ? obj.code===payload.code || obj.shortcode===payload.code :
        [obj.display_url, obj.thumbnail_src, ...images.map(i=>i.url)].some(url=>url?.split('?')[0].endsWith('/'+name));
      if (matches && (obj.video_versions || obj.video_url || obj.video_dash_manifest || obj.display_url || images.length)) {
        return {code:obj.code||obj.shortcode,video_versions:obj.video_versions,video_url:obj.video_url,
          video_dash_manifest:obj.video_dash_manifest||obj.dash_info?.video_dash_manifest,
          dimensions:obj.dimensions,display_url:obj.display_url,image_versions2:{candidates:images}};
      }
      for (const child of Object.values(obj)) {
        const match=find(child,depth+1);
        if (match) return match;
      }
    }
    for (const script of document.querySelectorAll('script[type="application/json"]')) {
      const json=script.textContent;
      if (!json.includes(needle)) continue;
      try {
        const item=find(JSON.parse(json));
        if (item) return item;
      } catch {}
    }
  }

  async function resolvePlayer(media,payload) {
    const video = media.matches('video') ? media : media.parentElement?.querySelector('video');
    if (!video?.isConnected) return;
    const token = crypto.randomUUID();
    video.dataset.pinvaultReel = token;
    try {
      const player = await chrome.runtime.sendMessage({type:'READ_REEL_PLAYER',token,src:video.currentSrc || video.src});
      if (!player) return;
      if (player.code) payload.code = player.code;
      if (!payload.code && player.pk) {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
        let n = BigInt(player.pk);
        for (;n;n >>= 6n) payload.code = chars[Number(n & 63n)] + payload.code;
      }
      payload.player = player;
    } catch { /* DOM metadata and direct media are still usable. */ }
    finally {
      if (video.dataset.pinvaultReel===token) delete video.dataset.pinvaultReel;
    }
  }

  async function save(info) {
    const {key,payload} = info;
    pending.set(key,(pending.get(key)||0)+1);
    if (active?.key===key) render('busy');
    let ok = false;
    try {
      if (payload.reelFeed) await resolvePlayer(info.media,payload);
      if (!payload.slideIndex) {
        payload.embedded = pageMedia(payload);
        payload.code ||= payload.embedded?.code || '';
      }
      const result = await chrome.runtime.sendMessage({type:'DOWNLOAD_INSTAGRAM',payload});
      if (!result?.ok) throw new Error(result?.error || 'Download failed.');
      ok = true;
      showToast('Saved Instagram '+result.kind+' to Downloads');
    } catch (e) {
      showToast('PinVault: '+(e.message || 'Refresh this tab and try again.'),true);
    } finally {
      if (pending.get(key)>1) pending.set(key,pending.get(key)-1);
      else {
        pending.delete(key);
        if (active?.key===key) render(ok?'done':'err');
        setTimeout(()=>{if (active?.key===key && !pending.has(key)) render('');},2000);
      }
    }
  }
  const stop = e=>{e.preventDefault();e.stopImmediatePropagation();};
  function shortcutTarget() {
    // Re-evaluate after navigation, even if the mouse has not moved.
    const viewer = viewerRoot();
    if (viewer) {
      const media = viewerMedia(viewer);
      return media && describe(media);
    }
    const hovered = x >= 0 && y >= 0 && findMedia();
    if (hovered?.isConnected) {
      const info = describe(hovered);
      if (info) return info;
    }
    // In the scrolling Reels viewer the pointer can be over the controls.
    const videos = [...document.querySelectorAll('video')].filter(visible).map(media=>{
      const r = media.getBoundingClientRect();
      const width = Math.min(innerWidth,r.right)-Math.max(0,r.left);
      const height = Math.min(innerHeight,r.bottom)-Math.max(0,r.top);
      return {media,area:width>=85 && height>=85 ? width*height : 0};
    }).filter(item=>item.area>0);
    const playing = videos.filter(item=>!item.media.paused && !item.media.ended);
    const best = /^\/reels?(?:\/|$)/i.test(location.pathname)
      ? videos.sort((a,b)=>b.area-a.area)[0]
      : playing.sort((a,b)=>b.area-a.area)[0] || (videos.length===1 && videos[0]);
    return best && describe(best.media);
  }

  // Keep the Instagram preference independent of YouTube's speed shortcut.
  const speedKey = 'igSpeedBoost';
  let boosted = false;
  let speedInitialized = false;

  function syncRate(video) {
    if (!(video instanceof HTMLVideoElement)) return;
    const rate = boosted ? 2 : 1;
    if (video.playbackRate !== rate) video.playbackRate = rate;
  }

  function previewPlayer() {
    return document.querySelector('[data-pinvault-preview]')?.shadowRoot?.querySelector('video');
  }

  function setSpeed(enabled) {
    speedInitialized = true;
    if (enabled === boosted) return;
    boosted = enabled;
    document.querySelectorAll('video').forEach(syncRate);
    syncRate(previewPlayer());
  }

  chrome.storage.local.get(speedKey).then(data=>{
    if (!speedInitialized) setSpeed(data[speedKey] === true);
  }).catch(()=>{});
  chrome.storage.onChanged.addListener((changes,area)=>{
    if (area === 'local' && speedKey in changes) setSpeed(changes[speedKey].newValue === true);
  });

  // Reels replace or reuse the player as you scroll. A source change can reset the rate.
  function watchRates(root) {
    for (const type of ['loadedmetadata','playing','ratechange']) {
      root.addEventListener(type,e=>{ if (boosted) syncRate(e.target); },true);
    }
  }
  watchRates(document);
  // Media events inside the preview's shadow root don't reach the document.
  new MutationObserver(records=>{
    for (const record of records) for (const node of record.addedNodes) {
      if (!node.matches?.('[data-pinvault-preview]') || !node.shadowRoot) continue;
      watchRates(node.shadowRoot);
      if (boosted) syncRate(node.shadowRoot.querySelector('video'));
    }
  }).observe(document.documentElement,{childList:true});

  function hasActiveVideo() {
    const viewer = viewerRoot();
    if (viewer) return [...viewer.querySelectorAll('video')].some(visible);
    return !!previewPlayer() || [...document.querySelectorAll('video')].some(visible);
  }

  window.addEventListener('keydown',e=>{
    const key = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : e.code === 'KeyB' ? 'b' : '';
    if ((key!=='m' && key!=='b') || e.ctrlKey || e.altKey || e.metaKey ||
        e.isComposing || e.keyCode===229 || document.designMode==='on') return;
    if (e.composedPath().some(el=>el.isContentEditable ||
        el.matches?.('input,textarea,select,[role="textbox"],[role="searchbox"],[role="combobox"]'))) return;
    if (key==='b') {
      if (!boosted && !hasActiveVideo()) return;
      stop(e);
      if (!e.repeat) {
        setSpeed(!boosted);
        chrome.storage.local.set({[speedKey]:boosted}).catch(()=>{});
      }
      return;
    }
    const info = shortcutTarget();
    if (!info) return;
    stop(e);
    if (e.repeat) return;
    // An unlabelled /p/ tile may be a Reel. Never save its cover as a photo.
    info.payload = {...info.payload, video:true};
    save(info);
  },true);

  btn.addEventListener('pointerdown',e=>{
    stop(e);
    update(true);
    if (e.button===0 && active) press = {id:e.pointerId,info:describe(active.media)||active,x:e.clientX,y:e.clientY};
  },true);
  btn.addEventListener('mousedown',stop,true);
  btn.addEventListener('pointercancel',()=>{press=null;});
  window.addEventListener('pointerup',e=>{
    if (press?.id!==e.pointerId) return;
    const original = press;
    const outside = !e.composedPath().includes(btn);
    setTimeout(()=>{
      if (press===original) press=null;
      if (outside && !original.handled && Math.hypot(e.clientX-original.x,e.clientY-original.y)<=48) save(original.info);
    },100);
  },true);
  btn.addEventListener('click',e=>{
    stop(e);
    const info = press?.info || (active && describe(active.media));
    if (press) press.handled=true;
    press=null;
    if (info) save(info);
  },true);
})();
