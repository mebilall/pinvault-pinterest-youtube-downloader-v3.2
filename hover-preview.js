// Shared by the Instagram and Pinterest content scripts in their isolated worlds.
// At most one preview owns playback. A late lookup cannot revive a previous tile.
globalThis.pinVaultPreviews = (() => {
  let current, x = -1, y = -1;
  const inside = r => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  const cache = new Map();
  const pinterest = /(^|\.)pinterest\./i.test(location.hostname);
  function releasePlayer(s) {
    const v = s.player;
    if (!v) return;
    s.player = null;
    s.listeners.abort();
    if (s.frameRequest != null) cancelAnimationFrame(s.frameRequest);
    s.frameRequest = null;
    s.host?.remove();
    s.host = null;
    if (!s.native) {
      s.hls?.destroy();
      s.hls = null;
      v.pause();
      v.removeAttribute('src');
      v.load();
    } else {
      if (s.original.paused && !v.paused) v.pause();
      v.muted = s.original.muted;
      v.volume = s.original.volume;
      v.loop = s.original.loop;
    }
  }

  function stop() {
    const s = current;
    current = null;
    if (!s) return;
    clearTimeout(s.timer);
    clearInterval(s.watch);
    releasePlayer(s);
  }

  function nativeVideo(s) {
    if (s.el.matches('video')) return s.el;
    return [...s.container.querySelectorAll('video')].find(v => {
      const r = v.getBoundingClientRect();
      return r.width >= 60 && r.height >= 60 && inside(r);
    });
  }

  function position(s) {
    const r = s.el.getBoundingClientRect();
    Object.assign(s.host.style, {
      top:r.top+'px', left:r.left+'px', width:r.width+'px', height:r.height+'px',
      borderRadius:getComputedStyle(s.el).borderRadius,
    });
  }

  function mountPreview(s, surface) {
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.dataset.pinvaultPreview = '';
    host.style.cssText = 'position:fixed;overflow:hidden;pointer-events:none;visibility:hidden;z-index:2147483645;';
    surface.style.cssText = 'display:block;width:100%;height:100%;object-fit:cover;pointer-events:none';
    host.attachShadow({mode:'open'}).append(surface);
    s.host = host;
    position(s);
    document.documentElement.append(host);
  }

  // The feed can keep a poster on top of its native player. Draw that
  // player's decoded frames above the poster, even for a blob: source.
  function mirrorFeedVideo(s, video) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', {alpha:false});
    if (!context) return next(s,video);
    mountPreview(s,canvas);
    let lastTime = -1;
    function paint() {
      if (current !== s || s.player !== video) return;
      if (!video.paused && video.readyState >= 2 && video.videoWidth && video.videoHeight &&
          video.currentTime !== lastTime) {
        const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
        const width = Math.max(1, Math.round(video.videoWidth * scale));
        const height = Math.max(1, Math.round(video.videoHeight * scale));
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        try {
          context.drawImage(video, 0, 0, width, height);
          lastTime = video.currentTime;
          s.host.style.visibility = 'visible';
        } catch {
          return next(s,video);
        }
      }
      s.frameRequest = requestAnimationFrame(paint);
    }
    s.frameRequest = requestAnimationFrame(paint);
  }

  async function play(s, v) {
    if (current !== s || s.player !== v) return;
    try {
      v.muted = !s.sound;
      if (s.sound && !v.volume) v.volume = 1;
      await v.play();
      if (s.player === v) s.blocked = false;
    } catch (e) {
      if (s.player !== v || e.name === 'AbortError') return;
      if (s.sound && e.name === 'NotAllowedError') {
        s.blocked = true;
        v.muted = true;
        await v.play().catch(()=>{});
      } else if (e.name !== 'NotAllowedError') next(s,v);
    }
  }

  function attach(s,v,native = false) {
    s.player = v;
    s.native = native;
    s.listeners = new AbortController();
    s.original = {muted:v.muted,volume:v.volume,paused:v.paused,loop:v.loop};
    s.started = performance.now();
    s.checkedAudio = false;
    s.retried = false;
    s.blocked = false;
    v.loop = true;
    const opts = {signal:s.listeners.signal};
    v.addEventListener('error',()=>next(s,v),opts);
    v.addEventListener('playing',()=>{
      if (!native && s.host) s.host.style.visibility = 'visible';
    },opts);
    if (!s.sound) {
      v.addEventListener('volumechange', () => { if (!v.muted) v.muted = true; }, opts);
    }
    if (native && s.mirror) mirrorFeedVideo(s,v);
    play(s,v);
  }

  function next(s,v) {
    if (current !== s || s.player !== v) return;
    if (v && s.native) s.failed = v;
    releasePlayer(s);
    if (!s.urls) return lookup(s);
    const url = s.urls.shift();
    if (!url) {
      if (pinterest && s.payload().pinId && !s.recovered && s.attempted?.size) {
        s.recovered = true;
        lookup(s);
      }
      return;
    }
    (s.attempted ??= new Set()).add(url);
    const player = document.createElement('video');
    player.playsInline = true;
    mountPreview(s,player);
    const playlist = /\.m3u8(?:[?#]|$)/i.test(url);
    if (playlist && globalThis.Hls?.isSupported()) {
      const hls = s.hls = new Hls({
        enableWorker:false,
        maxBufferLength:10,
        maxMaxBufferLength:15,
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) next(s,player);
      });
      hls.loadSource(url);
      hls.attachMedia(player);
      attach(s,player);
    } else {
      player.src = url;
      attach(s,player);
    }
  }

  async function lookup(s, silentPlayer = null) {
    if (s.loading || current !== s) return;
    s.loading = true;
    try {
      const cached = cache.get(s.key);
      const silentUrl = silentPlayer?.currentSrc;
      let urls = !s.recovered && cached?.expires > Date.now() ? cached.urls : null;
      if (!urls || (silentUrl && !urls.some(url=>url!==silentUrl))) {
        const result = await chrome.runtime.sendMessage({
          type:'HOVER_PREVIEW',payload:{...s.payload(),silentUrl,recover:s.recovered},
        });
        urls = result?.urls || [];
        if (urls.length || (result?.urls && s.unknownPin)) {
          if (cache.size >= 32) cache.delete(cache.keys().next().value);
          cache.set(s.key,{urls,expires:Date.now()+(urls.length?90000:30000)});
        }
      }
      if (current !== s || s.player !== silentPlayer) return;
      if (silentPlayer) {
        // Keep the native preview playing until an alternative actually exists.
        urls = urls.filter(url=>url !== silentPlayer.currentSrc);
        if (!urls.length || silentPlayer.webkitAudioDecodedByteCount > 0) return;
        s.failed = silentPlayer;
        releasePlayer(s);
      }
      s.urls = urls.filter(url=>!s.attempted?.has(url));
      next(s,null);
    } catch { /* Keep the site's own thumbnail when no preview is available. */ }
    finally { s.loading = false; }
  }

  function watch(s) {
    if (current !== s) return;
    if (document.hidden || location.href !== s.page || !s.el.isConnected || !inside(s.el.getBoundingClientRect())) {
      stop();
      return;
    }
    if (s.host) position(s);
    const native = nativeVideo(s);
    if ((!s.player || s.native) && native && native !== s.failed && native !== s.player &&
        (native.src || native.currentSrc || native.srcObject || native.querySelector('source'))) {
      releasePlayer(s);
      attach(s,native,true);
    }
    const v = s.player;
    if (!v) return;
    const age = performance.now()-s.started;
    if (!s.native && age > 6500 && s.host.style.visibility !== 'visible') {
      next(s,v);
    } else if (pinterest && s.native && !s.retried && age > 250 && v.paused) {
      s.retried = true;
      play(s,v);
    } else if (s.native && age > 1800 &&
               (!v.readyState || v.error || v.paused || (s.mirror && s.host.style.visibility !== 'visible'))) {
      next(s,v);
    } else if (s.native && s.sound && !s.checkedAudio && !s.loading && age > 950 &&
               !v.paused && v.readyState >= 2 && v.webkitAudioDecodedByteCount === 0) {
      s.checkedAudio = true;
      lookup(s,v);
    } else if (s.native && s.sound && !s.blocked && v.muted && age < 1800 && !s.retried) {
      s.retried=true;
      play(s,v);
    }
  }

  function start(el,container,key,sound,payload,delay=180,mirror=false) {
    if (current?.el===el && current.key===key && current.page===location.href) return;
    stop();
    if (!el || document.hidden || !inside(el.getBoundingClientRect())) return;
    const s = current = {el,container,key,sound,payload,mirror,page:location.href,player:null,unknownPin:delay>180};
    s.timer = setTimeout(()=>{
      if (current !== s) return;
      watch(s);
      if (current !== s) return;
      s.watch = setInterval(()=>watch(s),200);
      if (!s.player) lookup(s);
    },delay);
  }

  function trackPointer(e) {
    x=e.clientX; y=e.clientY;
    if (current && !inside(current.el.getBoundingClientRect())) stop();
  }
  document.addEventListener('pointermove',trackPointer,{capture:true,passive:true});
  if (pinterest) document.addEventListener('pointerover',trackPointer,{capture:true,passive:true});
  document.documentElement.addEventListener('pointerleave',stop);
  window.addEventListener('pagehide',stop);
  window.addEventListener('blur',stop);
  document.addEventListener('visibilitychange',()=>{if (document.hidden) stop();});
  window.addEventListener('scroll',()=>{
    if (current && !inside(current.el.getBoundingClientRect())) stop();
    else if (current?.host) position(current);
  },{capture:true,passive:true});
  function unlock(e) {
    if (e.isTrusted && current?.blocked && current.player) play(current,current.player);
  }
  window.addEventListener('pointerdown',unlock,true);
  window.addEventListener('keydown',unlock,true);
  return {start,stop};
})();
