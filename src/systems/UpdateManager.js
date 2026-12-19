// "Update available" prompt, on every platform, as soon as the game opens.
//  - Web (Vercel): the page is always the latest when it loads, but a tab that was left open can be old -> we compare the build id
//    baked into this bundle (__BUILD_ID__) with the live ./version.json and offer a reload.
//  - Android app (Capacitor): the web code is bundled inside the APK, so we fetch the live site's version.json; if its build id differs
//    the player is offered the new APK / store page (androidUrl in version.json, set by the build).
// The prompt is plain HTML over the game, so it works before any Phaser scene exists. "Later" hides it until the next launch.
import { UPDATE_CHECK_URL, UPDATE_RECHECK_MS } from '../config.js';

const BUILD = typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : 'dev';
const VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0';
const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

/** A newer build is live when its id is known and differs from ours (never in dev builds). */
export function needsUpdate(localBuild, remote) {
  return !!(remote && typeof remote.build === 'string' && remote.build && localBuild !== 'dev' && remote.build !== localBuild);
}

class UpdateManager {
  constructor() { this.last = 0; this.dismissed = null; this.shown = false; }

  start() {
    this.check();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - this.last > UPDATE_RECHECK_MS) this.check();
    });
  }

  async check() {
    if (BUILD === 'dev' || this.shown) return;
    this.last = Date.now();
    try {
      const url = (isNative() ? UPDATE_CHECK_URL : './version.json') + `?t=${Date.now()}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return;
      const remote = await res.json();
      if (needsUpdate(BUILD, remote) && this.dismissed !== remote.build) this.prompt(remote);
    } catch (e) { /* offline or blocked: just play */ }
  }

  prompt(remote) {
    if (this.shown) return;
    this.shown = true;
    const native = isNative();
    const wrap = document.createElement('div');
    wrap.className = 'update-wrap';
    wrap.innerHTML = `<div class="update-card" role="dialog" aria-modal="true">
      <div class="update-icon">⬆️</div>
      <h2>Update available</h2>
      <p>A new version of Bus Color Jam is ready${remote.version ? ` (v${remote.version})` : ''}.<br>${native ? 'Update now to get the latest levels and fixes.' : 'Reload to get the latest levels and fixes.'}</p>
      <button class="update-go" type="button">${native ? 'Update now' : 'Reload now'}</button>
      <button class="update-later" type="button">Later</button>
    </div>`;
    const close = () => { wrap.remove(); this.shown = false; };
    wrap.querySelector('.update-go').addEventListener('click', () => {
      if (native) { const u = remote.androidUrl || ''; if (u) { try { window.open(u, '_blank'); } catch (e) { window.location.href = u; } } close(); } else window.location.reload();
    });
    wrap.querySelector('.update-later').addEventListener('click', () => { this.dismissed = remote.build; close(); });
    document.body.appendChild(wrap);
  }
}

export const updateManager = new UpdateManager();
export { VERSION as APP_VERSION };
