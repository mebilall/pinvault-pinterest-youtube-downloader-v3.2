// PinVault v2.3 — Content Script
// Single top-layer floating overlay button with strict singleton deduplication.

(() => {
  'use strict';

  // Prevent double initialization in the same frame
  if (window.__PINVAULT_INITIALIZED__) return;
  window.__PINVAULT_INITIALIZED__ = true;

  // Remove any stale or duplicate download buttons from earlier versions/reloads
  document.querySelectorAll('#pinvault-floating-btn, .pinvault-dl-btn').forEach((el) => el.remove());

  const MIN_MEDIA_SIZE = 90;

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
  // 3. Pin & Media Detection Helpers
  // -------------------------------------------------------------------------
  function extractPinIdFromUrl(url) {
    if (!url) return null;
    const m = url.match(/\/pin\/(?:[^/?#]*--)?(\d{5,25})(?=[/?#]|$)/);
    return m ? m[1] : null;
  }

  function extractPinIdFromElement(el) {
    if (!el) return extractPinIdFromUrl(location.href);

    let cur = el;
    for (let i = 0; i < 10 && cur; i++, cur = cur.parentElement) {
      const attrId =
        cur.getAttribute?.('data-test-pin-id') ||
        cur.getAttribute?.('data-pin-id');
      if (attrId && /^\d{5,25}$/.test(attrId)) return attrId;

      if (cur.tagName === 'A' && cur.href) {
        const fromHref = extractPinIdFromUrl(cur.href);
        if (fromHref) return fromHref;
      }

      if (
        cur.getAttribute?.('data-test-id') === 'pin' ||
        cur.getAttribute?.('data-test-id') === 'pinWrapper' ||
        cur.getAttribute?.('data-grid-item') === 'true'
      ) {
        const link = cur.querySelector('a[href*="/pin/"]');
        if (link) {
          const fromLink = extractPinIdFromUrl(link.getAttribute('href') || link.href);
          if (fromLink) return fromLink;
        }
      }
    }

    const innerLink = el.querySelector?.('a[href*="/pin/"]');
    if (innerLink) {
      const fromInner = extractPinIdFromUrl(innerLink.getAttribute('href') || innerLink.href);
      if (fromInner) return fromInner;
    }

    if (el.closest?.('[data-grid-item],[data-test-id="pinWrapper"]')) return null;
    return extractPinIdFromUrl(location.href);
  }

  function pickLargestSrcFromSrcset(img) {
    const srcset = img.getAttribute('srcset');
    if (!srcset) return img.currentSrc || img.src || '';
    let bestUrl = img.currentSrc || img.src || '';
    let bestWidth = 0;

    for (const part of srcset.split(',')) {
      const tokens = part.trim().split(/\s+/);
      if (tokens.length < 1) continue;
      const url = tokens[0];
      const descriptor = tokens[1] || '';
      const w = (parseFloat(descriptor) || 0) * (descriptor.endsWith('x') ? 1000 : 1);
      if (w > bestWidth) {
        bestWidth = w;
        bestUrl = url;
      }
    }
    return bestUrl;
  }

  function isValidMediaElement(el) {
    if (!el) return false;
    const tag = el.tagName;
    if (tag !== 'IMG' && tag !== 'VIDEO') return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < MIN_MEDIA_SIZE || rect.height < MIN_MEDIA_SIZE) return false;
    if (tag === 'IMG') {
      const src = el.currentSrc || el.src || '';
      if (!src || src.startsWith('data:image/svg') || src.includes('/75x75') || src.includes('/30x30')) {
        return false;
      }
    }
    return true;
  }

  const CARD_SELECTORS = [
    '[data-test-pin-id]',
    '[data-pin-id]',
    '[data-test-id="pinrep-video"]',
    '[data-test-id="gated-pin-video"]',
    'a[href*="/pin/"]',
    '[data-test-id="pinWrapper"]',
    '[data-test-id="pin"]',
    '[data-grid-item="true"]',
    '[data-test-id="closeup-body-image-container"]',
    '[data-test-id="pin-closeup-image"]',
    '[data-test-id="story-pin-image-block"]',
    '[data-test-id="story-pin-video-block"]',
    '[data-test-id="video-snippet"]',
    '[data-test-id="visual-content-container"]',
  ].join(',');

  function findTargetUnderCursor(x, y, ignoreButton = false) {
    const stack = document.elementsFromPoint(x, y);
    let mediaEl = null;
    let cardEl = null;

    for (const el of stack) {
      if (el.id === 'pinvault-floating-btn' || el.closest?.('#pinvault-floating-btn')) {
        if (ignoreButton) continue;
        return { keepCurrent: true };
      }
      if (!mediaEl && isValidMediaElement(el)) {
        mediaEl = el;
      }
      if (!cardEl && el.matches?.(CARD_SELECTORS)) {
        cardEl = el;
      }
      if (mediaEl && cardEl) break;
    }

    if (!mediaEl && cardEl) {
      const candidates = Array.from(cardEl.querySelectorAll('video, img')).filter(isValidMediaElement);
      for (const cand of candidates) {
        const r = cand.getBoundingClientRect();
        if (x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8) {
          mediaEl = cand;
          break;
        }
      }
      if (!mediaEl && candidates.length > 0) {
        candidates.sort((a, b) => {
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          return rb.width * rb.height - ra.width * ra.height;
        });
        mediaEl = candidates[0];
      }
    }

    if (!mediaEl) return null;
    const container = cardEl || mediaEl.closest(CARD_SELECTORS) || mediaEl.parentElement || mediaEl;
    return { mediaEl, container };
  }

  function inspectMediaContext(mediaEl, container) {
    const scope = mediaEl.closest('[data-test-id="pin"],[data-test-id="pinWrapper"],[data-grid-item="true"]') || container || mediaEl;
    const videoEl = mediaEl.tagName === 'VIDEO' ? mediaEl : scope.querySelector?.('video');
    const imgEl = mediaEl.tagName === 'IMG'
      ? mediaEl
      : Array.from(scope.querySelectorAll?.('img') || []).find(isValidMediaElement) || null;

    const hasVideoTestId = Boolean(
      scope.querySelector?.(
        '[data-test-id="pinrep-video-duration"], [data-test-id="pinrep-video"], [data-test-id="video-snippet"], [data-test-id="story-pin-video-block"], [data-test-id="video-player"]'
      )
    );
    const hasDurationText = Array.from(scope.querySelectorAll?.('div, span') || []).some((el) => {
      if (el.children.length > 0) return false;
      return /^\d{1,2}:\d{2}$/.test((el.textContent || '').trim());
    });

    const isVideo = Boolean(videoEl || hasVideoTestId || hasDurationText || /\/videos\/(?:thumbnails|covers)\//i.test(imgEl?.currentSrc || imgEl?.src || ''));

    let videoUrl = '';
    if (videoEl) {
      videoUrl = videoEl.currentSrc || videoEl.src || '';
      if (!videoUrl || videoUrl.startsWith('blob:')) {
        const srcEl = videoEl.querySelector('source[src]');
        if (srcEl) videoUrl = srcEl.src;
      }
    }

    const imgUrl = imgEl ? pickLargestSrcFromSrcset(imgEl) : videoEl?.poster || '';
    const title =
      imgEl?.alt ||
      scope.querySelector?.('h1, [data-test-id="pinTitle"]')?.textContent?.trim() ||
      '';
    const pinId = extractPinIdFromElement(mediaEl) || extractPinIdFromElement(scope);

    return {
      isVideo,
      mediaType: isVideo ? 'video' : 'auto',
      videoUrl,
      poster:videoEl?.poster,
      imgUrl,
      title,
      pinId,
    };
  }

  // -------------------------------------------------------------------------
  // 4. Single Floating Overlay Button (per-pin download state)
  // -------------------------------------------------------------------------
  // Positioned in document coordinates (position: absolute on <html>) so the
  // browser compositor scrolls the button in lockstep with the image without
  // any 1-frame fixed-position jitter or shaking.
  const pinStates = new Map(); // key -> 'busy' | 'done' | 'err'
  const stateTimers = new Map();

  const btn = document.createElement('button');
  btn.id = 'pinvault-floating-btn';
  btn.type = 'button';
  btn.className = 'pinvault-dl-btn';
  btn.setAttribute('aria-label', 'Download');
  btn.innerHTML = ICON_DOWNLOAD;
  document.documentElement.appendChild(btn);

  function removeForeignDuplicates() {
    document.querySelectorAll('.pinvault-dl-btn').forEach((el) => {
      if (el !== btn) el.remove();
    });
  }

  let activeMediaEl = null;
  let activeContainer = null;
  let activeContext = null;
  let activeKey = null;
  let hideTimer = null;
  let lastDocLeft = null;
  let lastDocTop = null;

  function keyFor(ctx) {
    return [ctx.pinId, ctx.imgUrl || ctx.videoUrl].filter(Boolean).join('|') || null;
  }

  function renderButton() {
    const state = (activeKey && pinStates.get(activeKey)) || '';
    btn.classList.toggle('pinvault-busy', state === 'busy');
    btn.classList.toggle('pinvault-done', state === 'done');
    btn.classList.toggle('pinvault-err', state === 'err');

    let icon = ICON_DOWNLOAD;
    let label = activeContext?.isVideo ? 'Download video' : 'Download image';
    if (state === 'busy') { icon = ICON_SPINNER; label = 'Downloading…'; }
    else if (state === 'done') { icon = ICON_CHECK; label = 'Saved'; }
    else if (state === 'err') { icon = ICON_ERROR; label = 'Failed — click to retry'; }

    if (btn.dataset.icon !== state || !btn.firstChild) {
      btn.innerHTML = icon;
      btn.dataset.icon = state;
    }
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }

  function setPinState(key, state, clearAfterMs) {
    clearTimeout(stateTimers.get(key));
    stateTimers.delete(key);
    if (state) pinStates.set(key, state);
    else pinStates.delete(key);
    if (clearAfterMs) {
      stateTimers.set(key, setTimeout(() => setPinState(key, null), clearAfterMs));
    }
    if (key === activeKey) renderButton();
  }

  function positionButtonForElement(el) {
    removeForeignDuplicates();
    if (!el || !el.isConnected) {
      hideButton();
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width < MIN_MEDIA_SIZE || rect.height < MIN_MEDIA_SIZE || rect.bottom < 0 || rect.top > window.innerHeight) {
      hideButton();
      return;
    }

    const size = 32;
    const scrollX = window.scrollX || document.documentElement.scrollLeft || 0;
    const scrollY = window.scrollY || document.documentElement.scrollTop || 0;

    // Anchor cleanly to the top-left corner of the media in document coordinates
    const docLeft = Math.round(
      Math.max(scrollX + 8, Math.min(rect.left + scrollX + 10, scrollX + window.innerWidth - size - 8))
    );
    const docTop = Math.round(
      Math.max(rect.top + scrollY + 10, Math.min(rect.bottom + scrollY - size - 10, rect.top + scrollY + 10))
    );

    if (docLeft !== lastDocLeft) {
      btn.style.left = `${docLeft}px`;
      lastDocLeft = docLeft;
    }
    if (docTop !== lastDocTop) {
      btn.style.top = `${docTop}px`;
      lastDocTop = docTop;
    }
    btn.classList.add('pinvault-visible');
  }

  function previewPin() {
    if (!activeMediaEl || (!activeContext?.isVideo && !activeContext?.pinId)) return;
    const pin = activeContext;
    const closeup = activeMediaEl.closest('[data-test-id="CloseupMainPin"],[data-test-id="story-pin-closeup"],[data-test-id="closeup-body-image-container"]');
    pinVaultPreviews.start(activeMediaEl, activeContainer || activeMediaEl, activeKey, false,
      () => ({...pin, pageUrl:location.href}), pin.isVideo ? 100 : 450, !closeup);
  }

  function hideButton() {
    pinVaultPreviews.stop();
    btn.classList.remove('pinvault-visible');
    activeMediaEl = null;
    activeContainer = null;
    activeContext = null;
    activeKey = null;
    lastDocLeft = null;
    lastDocTop = null;
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!btn.matches(':hover')) hideButton();
    }, 160);
  }

  function isPointInRect(x, y, rect) {
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  function updateTarget(x, y, fromScroll = false) {
    // If the currently hovered media element is still under the cursor,
    // keep it locked so scrolling never jitters between overlapping layers.
    if (activeMediaEl && activeMediaEl.isConnected) {
      const activeRect = activeMediaEl.getBoundingClientRect();
      if (isPointInRect(x, y, activeRect)) {
        clearTimeout(hideTimer);
        if (!fromScroll) positionButtonForElement(activeMediaEl);
        previewPin();
        return;
      }
    }

    const found = findTargetUnderCursor(x, y, fromScroll);

    if (!found) {
      if (fromScroll) {
        hideButton();
      } else {
        scheduleHide();
      }
      return;
    }
    clearTimeout(hideTimer);

    if (found.keepCurrent) {
      if (activeMediaEl && !fromScroll) positionButtonForElement(activeMediaEl);
      return;
    }

    if (found.mediaEl !== activeMediaEl) {
      activeMediaEl = found.mediaEl;
      activeContainer = found.container;
      activeContext = inspectMediaContext(activeMediaEl, activeContainer);
      activeKey = keyFor(activeContext);
      renderButton();
    }

    positionButtonForElement(activeMediaEl);
    previewPin();
  }

  let rafPending = false;
  let lastX = -1;
  let lastY = -1;

  // Pinterest replaces skeletons, covers and entire video nodes under a
  // stationary pointer. A replacement does not always fire pointermove.
  function refreshHover() {
    if (lastX < 0 || document.hidden || !document.hasFocus()) return;
    const found = findTargetUnderCursor(lastX,lastY,true);
    if (!found || found.keepCurrent) {
      if (activeMediaEl && !activeMediaEl.isConnected) hideButton();
      return;
    }
    const {mediaEl,container} = found;
    if (!isPointInRect(lastX,lastY,mediaEl.getBoundingClientRect())) return;
    const context = inspectMediaContext(mediaEl,container);
    const key = keyFor(context);
    if (mediaEl !== activeMediaEl || key !== activeKey || context.isVideo !== activeContext?.isVideo) {
      activeMediaEl = mediaEl;
      activeContainer = container;
      activeContext = context;
      activeKey = key;
      renderButton();
      positionButtonForElement(mediaEl);
    }
    clearTimeout(hideTimer);
    previewPin();
  }
  let hoverCheck;
  function trackHover(e) {
    if (e.pointerType === 'touch') return;
    lastX = e.clientX;
    lastY = e.clientY;
    if (!hoverCheck) hoverCheck = setInterval(refreshHover,350);
  }
  document.addEventListener('pointerover',trackHover,{passive:true,capture:true});

  function queueUpdate(fromScroll = false) {
    if (rafPending || lastX < 0) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      updateTarget(lastX, lastY, fromScroll);
    });
  }

  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType === 'touch') return;
      trackHover(e);
      // A new card must be clickable before the next animation frame.
      if (!activeMediaEl?.isConnected || !isPointInRect(lastX, lastY, activeMediaEl.getBoundingClientRect())) {
        updateTarget(lastX, lastY);
      } else {
        queueUpdate(false);
      }
    },
    { passive: true, capture: true }
  );

  // On scroll, the button moves natively with the page via document coordinates.
  // Only re-check which pin is under the cursor when scrolling switches pins.
  window.addEventListener(
    'scroll',
    (e) => {
      if (lastX < 0) return;
      const isWindowScroll = e.target === document || e.target === window || e.target === document.documentElement;
      if (isWindowScroll) {
        queueUpdate(true);
      } else {
        // Nested scroll container (e.g., closeup modal): reposition immediately
        updateTarget(lastX, lastY, false);
      }
    },
    { passive: true, capture: true }
  );
  window.addEventListener('resize', () => queueUpdate(false));

  document.addEventListener('loadedmetadata', e => {
    if (activeContainer?.contains(e.target) && e.target.matches('video') && activeMediaEl) {
      activeContext = inspectMediaContext(activeMediaEl,activeContainer);
      previewPin();
    }
  }, true);

  document.documentElement.addEventListener('pointerleave', () => {
    clearInterval(hoverCheck);
    hoverCheck = null;
    lastX = -1;
    lastY = -1;
    scheduleHide();
  });

  btn.addEventListener('pointerenter', () => clearTimeout(hideTimer));
  btn.addEventListener('pointerleave', () => queueUpdate(false));

  const stopAll = (e) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  // Ordinary clicks always work independently of pointer event support.
  // A press that ends just outside the moving button also gets one chance.
  const pendingCounts = new Map();
  let press = null;
  btn.addEventListener('pointerdown', (e) => {
    stopAll(e);
    if (e.button !== 0 || e.isPrimary === false) return;
    press = { id: e.pointerId, target: snapshotPin(), x: e.clientX, y: e.clientY };
  }, true);
  btn.addEventListener('mousedown', stopAll, true);
  window.addEventListener('pointercancel', (e) => {
    if (press?.id === e.pointerId) press = null;
  }, true);
  window.addEventListener('pointerup', (e) => {
    if (press?.id !== e.pointerId || e.button !== 0) return;
    const original = press;
    // Let the native click take priority. Never require pointer capture.
    const outside = !e.composedPath().includes(btn);
    setTimeout(() => {
      if (original.handled) return;
      if (press === original) press = null;
      if (outside && original.target && Math.hypot(e.clientX - original.x, e.clientY - original.y) <= 48) {
        submitPin(original.target);
      }
    }, 100);
  }, true);
  btn.addEventListener('click', (e) => {
    stopAll(e);
    const target = (e.detail && press?.target) || snapshotPin();
    if (press) press.handled = true;
    press = null;
    if (target) submitPin(target);
  }, true);

  function snapshotPin() {
    if (!activeMediaEl) return;

    const fresh = inspectMediaContext(activeMediaEl, activeContainer);
    const key = keyFor(fresh) || activeKey;
    if (!key) {
      showToast('Could not detect media for this pin.', true);
      return;
    }
    activeKey = key;
    return {
      key,
      payload: {
        pinId: fresh.pinId,
        mediaType: fresh.mediaType,
        imgUrl: fresh.imgUrl,
        displayedUrl: activeMediaEl.tagName === 'IMG' ? activeMediaEl.currentSrc || activeMediaEl.src : activeMediaEl.poster,
        videoUrl: fresh.videoUrl,
        pageUrl: location.href,
        title: fresh.title,
      },
    };
  }

  function submitPin({ key, payload }) {
    pendingCounts.set(key, (pendingCounts.get(key) || 0) + 1);
    setPinState(key, 'busy');
    const finish = (resp) => {
        const remaining = pendingCounts.get(key) - 1;
        if (remaining) pendingCounts.set(key, remaining);
        else pendingCounts.delete(key);
        if (!resp?.ok) {
          const errMsg = resp?.error || 'Download failed.';
          if (!remaining) setPinState(key, 'err', 2500);
          showToast(`PinVault: ${errMsg}`, true);
          return;
        }
        if (!remaining) setPinState(key, 'done', 2000);
        showToast(resp.kind === 'video' ? 'Saved HD video to Downloads' : 'Saved HD image to Downloads');
    };
    try {
      chrome.runtime.sendMessage({ type: 'DOWNLOAD_PIN', payload }).then(finish, err => finish({error: err.message}));
    } catch {
      finish({error: 'Refresh this Pinterest tab to reconnect PinVault.'});
    }
  }
})();
