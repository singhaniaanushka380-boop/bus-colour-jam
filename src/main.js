import './styles/style.css';
import { createGame } from './game.js';
import { adManager } from './systems/AdManager.js';
import { updateManager } from './systems/UpdateManager.js';

const start = () => {
  const game = createGame('game-root');
  // Stop the browser from scrolling / zooming / showing context menus while playing on touch devices.
  const root = document.getElementById('game-root');
  root.addEventListener('contextmenu', (e) => e.preventDefault());
  window.__busColorJam = game; // handy for debugging in dev tools
  window.__adManager = adManager;

  // Initialize AdMob (banner + rewarded). Interstitials are shown from the level-complete screen, every 2nd level.
  adManager.init();

  // Offer an update as soon as a newer build is live (web: reload, Android: new APK / store page).
  updateManager.start();
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
