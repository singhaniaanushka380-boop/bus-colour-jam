import { openPausePanel } from '../ui/PausePanel.js';
import { showGreatJob } from '../ui/GreatJob.js';
import Phaser from 'phaser';
import { GAME_W, GAME_H, BOOST_COST, COLORS } from '../config.js';
import { gm } from '../systems/GameManager.js';
import { LevelManager } from '../systems/LevelManager.js';
import {
  createState, remainingQueue, exitBus, whyBlocked, isWon, isStuck, hintMove, findFreeBay, isRevealed, isSpawned,
  settle, unlockVip, unlockExtra, nextLockedBay, bayOpen, shufflePassengers, shuffleColors, TOTAL_BAYS, VIP_BAY,
} from '../systems/PuzzleValidator.js';
import { getStage } from '../three/TerminalStage.js';
import { HUD } from '../ui/HUD.js';
import { adManager } from '../systems/AdManager.js';
import { UI, Fx } from '../ui/UIManager.js';

const FAIL_TIPS = [
  'Passengers standing on the circle board the parked vehicle of their own colour. Park one and watch them run to it!',
  'A vehicle nobody is waiting for blocks a precious bay. Keep one bay free!',
  'Vehicles cannot drive through other vehicles. Free the one in front first.',
  'Shuffle People or Shuffle Colors can rescue a bad jam.',
  'Plan ahead: look at the passengers in line before you move a vehicle out.',
];

/**
 * Gameplay scene: a real 3D terminal (TerminalStage, Three.js) underneath, Phaser HUD / labels / dialogs on top.
 * Rules come from PuzzleValidator; this scene only translates rule events into 3D animations.
 */
export class GameScene extends Phaser.Scene {
  constructor() {
    super('Game');
  }

  init(data) {
    this.levelId = data?.levelId || gm.currentLevelId;
    this.carriedRestarts = data?.restarts || 0;
  }

  create() {
    UI.enter(this);
    this.dead = false;
    this.token = 0;
    this.busy = false;
    this.over = false;
    this.paused = false;
    this.labels = [];

    this.stage = getStage(this.game);
    if (!this.stage.ok) {
      UI.toast(this, 'Your browser does not support WebGL', 480);
      this.time.delayedCall(1800, () => UI.go(this, 'Menu'));
      return;
    }

    this.level = LevelManager.get(this.levelId);
    gm.checkLevel(this.level);
    gm.save.setCurrent(this.level.id);
    this.state = createState(this.level);
    this.moveCount = 0;
    this.assists = { undos: 0, hints: 0, restarts: this.carriedRestarts, mistakes: 0 };

    // tall phones: the design space grows taller than 960 so the HUD sits at the top and the dock at the very bottom (no empty bars)
    this.designH = Math.round(Math.min(1300, Math.max(GAME_H, (GAME_W * window.innerHeight) / Math.max(1, window.innerWidth))));
    if (this.designH !== this.scale.height) this.scale.setGameSize(GAME_W, this.designH);
    this.stage.setDesignHeight(this.designH);
    this.stage.load(this.level);
    this.stage.sync(this.state);
    this.stage.show();
    this.shownBoarded = 0;
    this.resetFlow();

    this.input.setTopOnly(true);
    this.tapZone = this.add.zone(0, 0, GAME_W, this.designH).setOrigin(0).setInteractive().setDepth(1);
    this.tapZone.on('pointerdown', (p) => { this.onTap(p.x, p.y); this.holdSpin(p.x, p.y); });
    const stopSpin = () => this.stage.setSpinFast(false);
    this.input.on('pointerup', stopSpin);
    this.input.on('pointerupoutside', stopSpin);
    this.game.events.on('blur', stopSpin);

    this.hud = new HUD(this, this.level, {
      onPause: () => this.openPause(),
      onRestart: () => this.restart(true),
      onVip: () => this.boostVip(),
      onShufflePax: () => this.boostPeople(),
      onShuffleColors: () => this.boostColors(),
    });

    this.buildLabels();
    this.refreshLabels();
    this.hud.setProgress(0);
    this.hud.setVipUsed(false);

    const offInv = gm.onInv((inv) => this.hud?.setInventory(inv));
    this.events.once('shutdown', () => {
      offInv();
      this.dead = true;
      this.stage.setSpinFast(false);
      this.game.events.off('blur', stopSpin);
      this.token++;
      this.hud?.destroy();
      this.stage.anim.clear();
      this.stage.hide();
      this.scale.setGameSize(GAME_W, GAME_H);
      this.stage.setDesignHeight(GAME_H);
    });

    if (this.level.tip) this.showTip(this.level.tip);
    if (this.level.id === 1) this.time.delayedCall(900, () => this.stage.setHint(hintMove(this.level, this.state)));
  }

  update(_t, dt) {
    if (this.dead || !this.stage?.ok) return;
    this.stage.update(dt / 1000);
  }

  // ------------------------------------------------------------------ labels projected from 3D
  buildLabels() {
    const st = this.stage;
    const mk = (x, y, z, size, color = '#ffffff') => {
      const p = st.project(x, y, z);
      return UI.text(this, p.x, p.y, '', size, { color, thick: 4 }).setDepth(20);
    };
    // remaining-seat badge under every bay (coloured like the vehicle), as in the reference
    this.pills = Array.from({ length: TOTAL_BAYS }, (_, i) => {
      const bb = st.bayBadge(i);
      const p = st.project(bb.x, bb.y, bb.z);
      return { x: p.x, y: p.y, g: this.add.graphics().setDepth(20), t: UI.text(this, p.x, p.y, '', 17, { thick: 5 }).setDepth(21) };
    });
    this.labels = this.pills.flatMap((q) => [q.g, q.t]);
    this.pills.forEach((q) => { q.g.setVisible(false); q.t.setVisible(false); });
  }

  setPill(bay, busIdx, fill) {
    const q = this.pills[bay];
    // nothing is shown under the bays any more (no box, no number)
    q.g.clear().setVisible(false);
    q.t.setVisible(false);
  }

  refreshLabels() {
    const st = this.state;
    this.pills.forEach((q, bay) => {
      const bi = st.bayBus[bay];
      if (bi < 0) { q.g.setVisible(false); q.t.setVisible(false); return; }
      this.setPill(bay, bi, st.bayFill[bay]);
    });
    this.hud.setVipUsed(!!st.vip);
  }

  // ------------------------------------------------------------------ helpers
  alive(tk) { return !this.dead && tk === this.token; }
  wait(ms) { return new Promise((res) => this.time.delayedCall(ms, res)); }

  setBusy(b) {
    this.busy = b;
    this.hud.setBusy(b);
  }

  showTip(text) {
    const y = 160;
    const t = UI.text(this, GAME_W / 2, y, text, 17, { wrap: 440, thick: 4 }).setDepth(30);
    const w = Math.min(GAME_W - 30, t.width + 36);
    const h = t.height + 18;
    const bg = this.add.graphics().setDepth(29);
    bg.fillStyle(0x1b2a52, 0.9).fillRoundedRect(GAME_W / 2 - w / 2, y - h / 2, w, h, 18);
    bg.lineStyle(2, 0xffffff, 0.25).strokeRoundedRect(GAME_W / 2 - w / 2, y - h / 2, w, h, 18);
    const items = [t, bg];
    items.forEach((o) => o.setAlpha(0));
    this.tweens.add({ targets: items, alpha: 1, duration: 400, delay: 400 });
    this.tweens.add({ targets: items, alpha: 0, duration: 500, delay: 8000, onComplete: () => items.forEach((o) => o.destroy()) });
  }

  // ------------------------------------------------------------------ input
  /** A finger resting on an EMPTY spot of the parking lot (not on a vehicle) makes the circle spin fast (all levels). */
  holdSpin(x, y) {
    if (this.over || this.paused || this.dead) return;
    if (this.stage.pick(x, y) >= 0) return; // a tap on a vehicle only sends it away
    if (this.stage.pickLot(x, y)) this.stage.setSpinFast(true);
  }

  onTap(x, y) {
    if (this.busy || this.over || this.paused || this.dead) return;
    const bay = this.stage.pickBay(x, y);
    if (bay >= 0 && !bayOpen(this.state, bay)) { this.offerUnlock(bay); return; }
    const i = this.stage.pick(x, y);
    if (i < 0) return;
    gm.audio.unlock?.();
    const why = whyBlocked(this.level, this.state, i);
    if (why && why.reason === 'gone') return null;
    if (why) return this.deny(i, why);
    return this.doMove(i);
  }

  deny(i, why) {
    gm.audio.sfx('error');
    this.assists.mistakes++;
    this.stage.bump(i);
    if (why.reason === 'bus') {
      this.stage.flashBlockers(why.blockers);
      UI.toast(this, 'Blocked! Move the vehicle in front first.');
    } else if (why.reason === 'bay') {
      this.stage.flashBays(this.state);
      UI.toast(this, 'All bays are full!');
    }
  }

  // ------------------------------------------------------------------ moves
  // The rules (PuzzleValidator) are applied INSTANTLY on tap. The animation then runs as a pipeline:
  //  - the tapped vehicle starts driving to its bay right away (it only waits if a bus is still pulling out of that bay),
  //  - passengers board in queue order (35 ms apart) as soon as their vehicle is in its bay,
  //  - a vehicle leaves the very moment its last passenger has hopped in.
  // So the player can keep tapping without waiting for anyone to finish boarding.
  resetFlow() {
    this.arrive = {};
    this.after = {};
    this.bayFree = Array.from({ length: TOTAL_BAYS }, () => Promise.resolve());
    this.held = new Array(TOTAL_BAYS).fill(0); // bays whose vehicle is still boarding / pulling out (animation side)
    this.animQ = Promise.resolve();
    this.inflight = 0;
    this.idleWaiters = [];
  }

  /** Resolves when every running vehicle / boarding animation has finished. */
  whenIdle() {
    return this.inflight === 0 ? Promise.resolve() : new Promise((res) => this.idleWaiters.push(res));
  }

  heldMask() {
    let m = 0;
    for (let k = 0; k < this.held.length; k++) if (this.held[k] > 0) m |= 1 << k;
    return m;
  }

  doMove(i) {
    const tk = this.token;
    this.stage.setHint(null);
    this.moveCount++;
    const res = exitBus(this.level, this.state, i, this.heldMask());
    return this.launch(res.events, tk); // resolves when the animation is over (callers normally do not wait)
  }

  afterMove() {
    if (isWon(this.level, this.state)) return this.win();
    if (isStuck(this.level, this.state)) return this.fail();
    return null;
  }

  /** Starts the animation of rule events that were already applied to this.state. */
  launch(events, tk) {
    const st = this.stage;
    this.inflight++;
    for (const ev of events) {
      if (ev.type === 'park') {
        gm.audio.sfx('park');
        const e = st.buses[ev.bus];
        st.hitList = st.hitList.filter((h) => h !== e.obj.hit); // can't be tapped twice
        const prev = this.bayFree[ev.bay];
        this.arrive[ev.bus] = prev.then(() => {
          if (!this.alive(tk)) return false;
          const drive = st.driveToBay(ev.bus, ev.bay);
          // as soon as the vehicle has pulled away, garages push out their next vehicle and mystery vehicles show their colour
          this.after[ev.bus] = st.anim.wait(350).then(() => (this.alive(tk) ? this.aftermath() : null));
          return drive;
        }).then((ok) => {
          if (ok && this.alive(tk)) this.labelBay(ev.bay, ev.bus, 0);
          return !!ok;
        });
      } else if (ev.type === 'depart') {
        ev.free = {};
        this.bayFree[ev.bay] = new Promise((res) => { ev.free.resolve = res; });
        this.held[ev.bay]++;
        this.bayFree[ev.bay].then(() => { this.held[ev.bay]--; });
      }
    }
    const slot = this.animQ.then(() => this.dispatch(events, tk));
    this.animQ = slot.then(() => {}, () => {});
    return slot.then((r) => (r ? r.done : false)).catch(() => false).then((ok) => {
      this.inflight--;
      if (this.alive(tk) && this.inflight === 0) {
        this.shownBoarded = this.state.boarded;
        this.hud.setProgress(this.state.boarded);
        this.refreshLabels();
        const waiters = this.idleWaiters.splice(0);
        waiters.forEach((f) => f());
        if (!this.busy) this.afterMove();
      }
      return ok;
    });
  }

  /** Aftermath of a vehicle leaving the grid: garages push out the next vehicle, mystery vehicles show their colour. */
  aftermath() {
    const st = this.stage;
    const jobs = [];
    this.level.buses.forEach((b, j) => {
      const e = st.buses[j];
      if (e.where === 'garage' && isSpawned(this.level, this.state, j)) jobs.push(st.emerge(j));
      else if (e.where === 'lot' && !e.obj.revealed && isRevealed(this.level, this.state, j)) jobs.push(st.reveal(j));
    });
    return Promise.all(jobs);
  }

  /** Hands passengers to their vehicles one after another. Resolves {done} once they have all been dispatched. */
  async dispatch(events, tk) {
    const st = this.stage;
    const jobs = [];
    const boards = new Map();
    for (const ev of events) {
      if (!this.alive(tk)) return { done: Promise.resolve(false) };
      if (ev.type === 'park') {
        jobs.push((this.arrive[ev.bus] || Promise.resolve(true)).then(() => this.after[ev.bus]));
      } else if (ev.type === 'board') {
        const ok = await (this.arrive[ev.bus] || Promise.resolve(true)); // passengers set off only once the vehicle is parked in its bay
        if (!ok || !this.alive(tk)) return { done: Promise.resolve(false) };
        const col = COLORS[ev.color];
        const job = st.boardOne(ev.bus, ev.bay, ev.seat, null, ev.color).then((done) => {
          if (!done || !this.alive(tk)) return;
          this.shownBoarded++;
          this.hud.setProgress(this.shownBoarded);
          this.labelBay(ev.bay, ev.bus, ev.seat + 1);
          gm.audio.sfx('board', Math.min(7, ev.seat));
          const bw = st.bayWorld(ev.bay, 2);
          const p = st.project(bw.x, 1, bw.z);
          Fx.burst(this, p.x, p.y, { color: col.light, count: 5, speed: 45, life: 350 });
        });
        if (!boards.has(ev.bus)) boards.set(ev.bus, []);
        boards.get(ev.bus).push(job);
        jobs.push(job);
        // (no pause: everybody for this vehicle leaves the circle together)
      } else if (ev.type === 'depart') {
        // the vehicle is full: it pulls out at once, the moment its last passenger is inside
        jobs.push(Promise.all(boards.get(ev.bus) || []).then(() => this.departNow(ev, tk)));
      }
    }
    return { done: Promise.all(jobs).then(() => true) };
  }

  async departNow(ev, tk) {
    const st = this.stage;
    if (!this.alive(tk)) return;
    gm.audio.sfx('depart');
    this.pills[ev.bay].g.setVisible(false);
    this.pills[ev.bay].t.setVisible(false);
    const bw = st.bayWorld(ev.bay, 2);
    const p = st.project(bw.x, 1, bw.z);
    Fx.burst(this, p.x, p.y, { color: 0xffffff, count: 12, speed: 70, life: 520 });
    Fx.ring(this, p.x, p.y, COLORS[st.buses[ev.bus].obj.color].main);
    // the bay counts as free for the next vehicle as soon as this one has pulled clear of it
    st.anim.wait(280).then(() => ev.free?.resolve());
    await st.departBus(ev.bus, ev.bay);
    ev.free?.resolve();
  }

  labelBay(bay, busIdx, fill) {
    this.setPill(bay, busIdx, fill);
  }

  // ------------------------------------------------------------------ boosters
  pay(cost) {
    if (gm.spendCoins(cost)) return true;
    gm.audio.sfx('error');
    UI.toast(this, `Not enough coins (${cost} needed)`);
    return false;
  }

  costOf(bay) { return bay === VIP_BAY ? BOOST_COST.vip : BOOST_COST.extra; }

  async boostVip() {
    if (this.busy || this.over) return;
    if (this.state.vip) { UI.toast(this, 'VIP slot is already open'); return; }
    this.offerUnlock(VIP_BAY);
  }

  /** Rewarded ad with the common "ad not available" handling. Resolves true only if the reward was earned. */
  async playAd() {
    const tk = this.token;
    this.setBusy(true);
    let ok = false;
    try { ok = await adManager.showRewarded(); } catch (e) { ok = false; }
    if (!this.alive(tk)) return false;
    this.setBusy(false);
    if (!ok) { gm.audio.sfx('error'); UI.toast(this, 'Ad not available right now. Try again!'); }
    return !!ok;
  }

  /**
   * Locked bay (VIP or a green "+" slot). Rule: with enough coins it costs coins; without enough coins the
   * ONLY way to open it is a rewarded ad.
   */
  offerUnlock(bay) {
    if (this.busy || this.over || this.paused) return;
    this.paused = true;
    const vip = bay === VIP_BAY;
    const cost = this.costOf(bay);
    const token = vip && gm.inv.vip > 0; // a VIP slot won in the shop / lucky spin
    const rich = gm.coins >= cost;
    const d = UI.dialog(this, { title: vip ? 'VIP SLOT' : 'EXTRA SLOT', w: 420, h: 360, onClose: () => (this.paused = false) });
    const c = d.c;
    const what = vip ? 'Open the VIP parking slot\nand park one more vehicle!' : 'Unlock one more parking slot\nfor this level!';
    c.add(UI.text(this, 0, -90, token || rich ? what : `${what}\n(You need ${cost} coins)`, 20, { color: '#1b2a52', stroke: '#ffffff', thick: 0 }));
    if (token) {
      c.add(UI.button(this, 0, 0, 320, 72, `USE FREE VIP (${gm.inv.vip})`, {
        color: 0xffb62e, icon: 'lock', size: 22,
        onClick: () => { if (!gm.useItem('vip')) return; d.close(true); this.applyUnlock(bay); },
      }));
    } else if (rich) {
      c.add(UI.button(this, 0, 0, 320, 72, `USE ${cost} COINS`, {
        color: 0xffb62e, icon: 'lock', size: 24,
        onClick: () => { if (!this.pay(cost)) return; d.close(true); this.applyUnlock(bay); },
      }));
    } else {
      c.add(UI.button(this, 0, 0, 320, 72, 'WATCH AD - FREE', {
        color: 0x3ed16a, icon: 'play', size: 24,
        onClick: async () => { d.close(true); if (await this.playAd()) await this.applyUnlock(bay); },
      }));
    }
    c.add(UI.button(this, 0, 90, 200, 48, 'NO THANKS', { color: 0xa566ff, size: 18, onClick: () => d.close() }));
  }

  /**
   * Booster payment. Enough coins -> pay and resolve 'coins'. Not enough -> a dialog offering a rewarded ad;
   * resolves 'ad' after the reward, or null if the player backs out / no ad was available.
   */
  payOrAd(cost, title, text, kind) {
    if (kind && gm.useItem(kind)) return Promise.resolve('item'); // free token from a bundle / lucky spin
    if (gm.spendCoins(cost)) return Promise.resolve('coins');
    return new Promise((resolve) => {
      this.paused = true;
      let settled = false;
      const fin = (v) => { if (!settled) { settled = true; resolve(v); } };
      const d = UI.dialog(this, { title, w: 420, h: 360, onClose: () => { this.paused = false; fin(null); } });
      const c = d.c;
      c.add(UI.text(this, 0, -90, `${text}\nNot enough coins (${cost} needed).`, 20, { color: '#1b2a52', stroke: '#ffffff', thick: 0 }));
      c.add(UI.button(this, 0, 0, 320, 72, 'WATCH AD - FREE', {
        color: 0x3ed16a, icon: 'play', size: 24,
        onClick: async () => {
          settled = true; // the dialog's own close must not resolve with null
          d.close(true);
          const ok = await this.playAd();
          resolve(ok ? 'ad' : null);
        },
      }));
      c.add(UI.button(this, 0, 90, 200, 48, 'NO THANKS', { color: 0xa566ff, size: 18, onClick: () => d.close() }));
    });
  }

  async applyUnlock(bay) {
    const tk = this.token;
    this.setBusy(true);
    let opened = bay;
    if (bay === VIP_BAY) unlockVip(this.state); else opened = unlockExtra(this.state); // slots open in order, whichever pad was tapped
    gm.audio.sfx('unlock');
    this.refreshLabels();
    await this.stage.openBay(opened, true);
    if (!this.alive(tk)) return;
    this.setBusy(false);
    UI.toast(this, bay === VIP_BAY ? 'VIP slot unlocked!' : 'Extra slot unlocked!');
  }

  applyVip() { return this.applyUnlock(VIP_BAY); }

  /** Gives back what a booster cost when it turned out to change nothing. */
  refund(how, cost, kind) {
    if (how === 'coins') gm.addCoins(cost);
    else if (how === 'item') gm.addItem(kind, 1);
  }

  async boostPeople() {
    if (this.busy || this.over || this.paused) return;
    if (this.state.queue.length - this.state.qp < 2) { UI.toast(this, 'Nobody to shuffle'); return; }
    const how = await this.payOrAd(BOOST_COST.pax, 'ARRANGE', 'Re-arrange the waiting passengers\nso the right colours come first.', 'pax');
    if (!how || this.dead) return;
    const tk = this.token;
    await this.whenIdle(); // let running vehicles finish first
    if (!this.alive(tk)) return;
    this.setBusy(true);
    const changed = shufflePassengers(this.level, this.state);
    if (!changed) { this.refund(how, BOOST_COST.pax, 'pax'); UI.toast(this, 'Queue is already ideal' + (how !== 'ad' ? ' - refunded' : '')); this.setBusy(false); return; }
    gm.audio.sfx('unlock');
    this.stage.resetQueue(remainingQueue(this.state), 0, true, this.state.ring);
    UI.toast(this, 'Passengers shuffled!');
    await this.wait(500);
    const events = settle(this.level, this.state);
    if (events.length && !(await this.launch(events, tk))) return;
    if (!this.alive(tk)) return;
    this.refreshLabels();
    this.setBusy(false);
    this.afterMove();
  }

  async boostColors() {
    if (this.busy || this.over || this.paused) return;
    const how = await this.payOrAd(BOOST_COST.colors, 'JUMBLE', 'Shuffle the colours of the\nparked and waiting vehicles.', 'colors');
    if (!how || this.dead) return;
    const tk = this.token;
    await this.whenIdle();
    if (!this.alive(tk)) return;
    this.setBusy(true);
    const changed = shuffleColors(this.level, this.state);
    if (!changed) { this.refund(how, BOOST_COST.colors, 'colors'); UI.toast(this, 'No better colours' + (how !== 'ad' ? ' - refunded' : '')); this.setBusy(false); return; }
    gm.audio.sfx('unlock');
    await this.stage.recolor(this.state.col, this.state);
    if (!this.alive(tk)) return;
    this.refreshLabels();
    this.setBusy(false);
    UI.toast(this, 'Vehicle colours shuffled!');
  }

  // ------------------------------------------------------------------ player tools
  restart(countAsAssist) {
    if (this.over) return;
    const restarts = this.assists.restarts + (countAsAssist && this.moveCount ? 1 : 0);
    UI.go(this, 'Game', { levelId: this.level.id, restarts });
  }

  // ------------------------------------------------------------------ pause
  openPause() {
    if (this.paused || this.over) return;
    this.paused = true;
    // new artwork popup (falls back to the old drawn one when the picture is missing)
    if (openPausePanel(this, {
      levelText: `Level ${this.level.id} - ${this.level.name}`,
      onClose: () => (this.paused = false),
      onRestart: () => this.restart(false),
    })) return;
    const d = UI.dialog(this, { title: 'PAUSED', w: 420, h: 560, onClose: () => (this.paused = false) });
    const c = d.c;
    c.add(UI.text(this, 0, -170, `Level ${this.level.id} - ${this.level.name}`, 24, { thick: 4 }).setColor('#1b2a52').setStroke('#ffffff', 0));
    c.add(UI.button(this, 0, -100, 300, 70, 'RESUME', { color: 0x3ed16a, icon: 'play', onClick: () => d.close() }));
    c.add(UI.button(this, 0, -10, 300, 64, 'RESTART', { color: 0xff9a3c, icon: 'restart', size: 26, onClick: () => { d.close(true); this.restart(false); } }));
    c.add(UI.button(this, 0, 76, 300, 64, 'LEVELS', { color: 0x3d8bff, icon: 'levels', size: 26, onClick: () => UI.go(this, 'LevelSelect') }));
    c.add(UI.button(this, 0, 162, 300, 64, 'MENU', { color: 0xa566ff, icon: 'home', size: 26, onClick: () => UI.go(this, 'Menu') }));
    c.add(UI.toggleButton(this, -60, 238, 62, 'sound', () => gm.audio.soundOn, (v) => gm.audio.setSound(v), 0x3d8bff));
    c.add(UI.toggleButton(this, 60, 238, 62, 'music', () => gm.audio.musicOn, (v) => gm.audio.setMusic(v), 0xff7ac8));
  }

  // ------------------------------------------------------------------ end states
  async win() {
    if (this.over) return;
    this.over = true;
    const tk = this.token;
    const stars = LevelManager.starsFor(this.assists);
    const result = gm.completeLevel(this.level, stars, this.assists);
    gm.audio.sfx('win');
    Fx.confetti(this, 60);
    await this.wait(500);
    if (!this.alive(tk)) return;
    // "GREAT JOB!" popup (coins won + NEXT button), then the Level Complete screen (if the picture is missing: short pause as before)
    if (!(await showGreatJob(this, { coins: result.reward.total }))) await this.wait(700);
    if (!this.alive(tk)) return;
    UI.go(this, 'LevelComplete', { levelId: this.level.id, stars, result, assists: this.assists });
  }

  async fail() {
    if (this.over) return;
    this.over = true;
    gm.failLevel();
    gm.audio.sfx('fail');
    const tk = this.token;
    await this.wait(500);
    if (!this.alive(tk)) return;
    const noBay = findFreeBay(this.state) < 0;
    const d = UI.dialog(this, { title: 'OUT OF SPACE!', w: 440, h: 560, depth: 1100, closable: false });
    const c = d.c;
    c.add(UI.text(this, 0, -170, 'TRAFFIC JAM', 30, { color: '#e23a3a', stroke: '#ffffff', thick: 0 }));
    c.add(UI.text(this, 0, -120, noBay ? 'Every bay is full and\nno passenger can board!' : 'No vehicle can drive out\nany more!', 22, { color: '#1b2a52', stroke: '#ffffff', thick: 0 }));
    const tip = FAIL_TIPS[(this.level.id + this.assists.restarts) % FAIL_TIPS.length];
    const box = this.add.graphics();
    box.fillStyle(0xfff2c2).fillRoundedRect(-185, -75, 370, 80, 18);
    c.add(box);
    c.add(UI.text(this, 0, -35, `Tip: ${tip}`, 16, { color: '#6b4a00', stroke: '#fff2c2', thick: 0, wrap: 330 }));
    const lb = nextLockedBay(this.state);
    if (lb >= 0) {
      const cost = this.costOf(lb);
      const done = () => { d.close(true); this.over = false; };
      if (lb === VIP_BAY && gm.inv.vip > 0) {
        c.add(UI.button(this, 0, 62, 330, 62, `REVIVE - FREE VIP (${gm.inv.vip})`, {
          color: 0xffb62e, icon: 'lock', size: 20,
          onClick: () => { if (!gm.useItem('vip')) return; done(); this.applyUnlock(lb).then(() => this.afterMove()); },
        }));
      } else if (gm.coins >= cost) {
        c.add(UI.button(this, 0, 62, 330, 62, `REVIVE  ${cost} COINS`, {
          color: 0xffb62e, icon: 'lock', size: 22,
          onClick: () => { if (!this.pay(cost)) return; done(); this.applyUnlock(lb).then(() => this.afterMove()); },
        }));
      } else {
        c.add(UI.button(this, 0, 62, 330, 62, 'REVIVE - WATCH AD', {
          color: 0x3ed16a, icon: 'play', size: 22,
          onClick: async () => {
            if (!(await this.playAd())) return;
            done();
            this.applyUnlock(lb).then(() => this.afterMove());
          },
        }));
      }
    }
    c.add(UI.button(this, 0, 140, 330, 60, 'RETRY', { color: 0x3ed16a, icon: 'restart', size: 26, onClick: () => UI.go(this, 'Game', { levelId: this.level.id, restarts: 0 }) }));
    c.add(UI.button(this, 0, 214, 330, 50, 'MENU', { color: 0xa566ff, icon: 'home', size: 20, onClick: () => UI.go(this, 'Menu') }));
  }
}

export default GameScene;
