# PinVault — Pinterest, Instagram & YouTube HD Downloader (v3.4.14)

- **Hover previews** — On Pinterest Home, Explore or Search, hold the pointer over a video to play it silently in the tile. Move away or leave the tab to stop the preview. Instagram Explore, Search and Popular results play Reels with sound when the browser allows it. If sound is blocked, click once inside Instagram.
- **Instagram** — Press **B** for 2× playback and press it again to return every video to 1×. Instagram remembers this across Reels, tabs and reloads separately from YouTube. Press **M** to save the open video or the Reel under your pointer. The shortcut ignores typing fields and held-key repeats. Hover over a post or Reel and click the top-left arrow. The same control works on linked media in Explore, Search, and profiles. While a post is open, the button stays on its media and ignores the dimmed grid. Open the desired carousel slide first. PinVault tries the highest-resolution available version, merges separate video and audio tracks where available, and saves to Downloads/Instagram when site folders are enabled. Instagram may require sign-in or limit access. Refresh existing tabs after reloading the extension.
- **Pinterest** — Hover any image, GIF or video and click the top-left **HD** button.
- **YouTube**: click the PinVault icon, then click a quality (**144p, 240p, 360p, 480p, 720p, 1080p, 1440p, 4K** or **Audio only**). That's it. The download shows up in **Chrome's own Downloads** (the bubble and `chrome://downloads`) right away with live progress, and video and audio are merged into one MP4.
- **Playlists**: on any `…&list=…` or `/playlist?list=…` page, switch to **Whole playlist** and click a quality. Items are processed one at a time in temporary storage (allow roughly twice the largest file size). If a stream is refused, another format or lower quality is tried. Each finished file is saved to `Downloads/YouTube/<Playlist name>/01 - Title [1080p].mp4`.
- **Keyboard shortcuts on YouTube** (new in 3.2):

  | Key | Action |
  | --- | --- |
  | **Z** | Back 5 seconds |
  | **X** | Forward 5 seconds |
  | **B** | 2x speed on. Press **B** again to go back to your previous speed. |

  2x stays on for the next videos, ads, Shorts and after a page reload until you press **B** again (or choose a speed in YouTube's own menu). Shortcuts are ignored while you type in the search box or a comment, and they work in fullscreen and the mini-player. Shortcuts no longer add an on-player status label.

## What changed in 3.1

| Problem | Fix |
| --- | --- |
| "YouTube refused the stream (HTTP 403)" | YouTube can accept a stream URL and then refuse it partway through the file. PinVault now asks a **different player client** (ANDROID_VR → TV_SIMPLY → TV → VISIONOS → WEB_EMBEDDED → IOS → MWEB → WEB) for the same stream and **resumes at the exact byte** where it stopped. Every client serves an identical file, so nothing is re-downloaded. |
| Download stayed inside the extension / sometimes never appeared in Chrome | Every download now goes through Chrome's download manager from the first second. You can pause, cancel and open it from Chrome like any other file. |
| Popup took several seconds to show qualities | Quality buttons appear immediately. Sizes and fallback resolutions fill in when metadata arrives. |
| Playlists only downloaded the current video | New **This video / Whole playlist** toggle. Mixes (`list=RD…`) are read from the page. |

## Install (Chrome / Edge / Brave, version 116+)

1. Unzip the archive.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. If an older PinVault is loaded, click **Remove** on it first. Version 3.1 uses a module service worker, so a plain Reload isn't always enough.
4. Click **Load unpacked** and select the folder that contains `manifest.json`.
5. Pin PinVault to the toolbar (puzzle icon → pin).

## How it works

| Step | What happens |
| --- | --- |
| Popup | Opening the popup reads metadata only. Media requests begin after a quality or audio click. After a worker restart, select a quality on the same playlist to resume pending items. |
| Click | The popup sends the quality and closes whenever you like. PinVault picks the best stream at or below that quality (H.264 first, then AV1) plus AAC audio. |
| Into Chrome | A hidden frame opens `chrome-extension://…/yt-stream/<job>`. The service worker answers with a **streamed response** of exactly the final size, so Chrome shows a real progress bar. The filename (and `YouTube/` folder) is set with `chrome.downloads.onDeterminingFilename`. |
| Merge on the fly | YouTube's streams are fragmented MP4, so `yt-fmp4.js` builds one header with both tracks and then interleaves the untouched video and audio fragments by timestamp. There's no re-encoding and no temporary files, and the output starts flowing to disk immediately. |
| Download | `yt-range.js` fetches each stream in `range=` chunks with two requests in flight. Network errors are retried. A 401/403/410 switches to another player client at the same byte offset. |
| WebM-only qualities | Some 1440p/4K videos only exist as VP9/WebM. Those are downloaded to private browser storage (OPFS), remuxed to MP4 with [Mediabunny](https://github.com/Vanilagy/mediabunny), then streamed to Chrome. The download still appears in Chrome right away, but its progress only moves once the conversion finishes. The popup shows that progress. |

### Files

| File | Purpose |
| --- | --- |
| `manifest.json` | MV3 manifest (module service worker) |
| `background.js` | Pinterest resolver (unchanged) + imports the YouTube module |
| `yt-background.js` | YouTube jobs, streamed downloads into Chrome, filenames, playlist queue, badge |
| `yt-fmp4.js` | Streaming lossless video + audio merger for fragmented MP4 |
| `yt-range.js` | Chunked googlevideo downloader with player-client failover |
| `yt-formats.js` | Maps YouTube's streams onto the 144p–8K quality ladder |
| `offscreen.html/.js` | YouTube engine: stream lookup, URL refresh, playlists, download trigger, WebM remux |
| `sandbox.html/.js` | Isolated evaluator for YouTube's player cipher |
| `yt-mux.js` | Mediabunny-based WebM → MP4 remuxer (fallback only) |
| `popup.html/.css/.js` | One-click popup (light and dark theme) |
| `content.js`, `styles.css` | Pinterest hover button (Pinterest only) |
| `yt-keys.js` | YouTube keyboard shortcuts: Z −5s, X +5s, B 2x speed (YouTube only) |
| `lib/` | Bundled YouTube.js and Mediabunny builds + licenses |

## Troubleshooting

- **The toolbar badge shows a number**: that's how many YouTube downloads are running or queued. A **!** means one failed. Open the popup to see why.
- **"…refused the stream on every player client"**: open the video on YouTube once (signed in) and let it play for a second, then try again. VPNs and datacenter IPs trigger YouTube's bot checks more often.
- **Age-restricted or members-only videos**: these need a signed-in YouTube session in the same browser profile.
- **Live streams**: these can only be downloaded after the stream ends.
- **YouTube changed something**: update `lib/youtubei.min.js` from the latest [YouTube.js release](https://github.com/LuanRT/YouTube.js/releases) (`bundle/browser.js`).

For personal use only. Respect creators' rights and YouTube's Terms of Service. Extensions that download from YouTube aren't allowed on the Chrome Web Store, so load this one with **Load unpacked**.
