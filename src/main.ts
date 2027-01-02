import './style.css';
import * as THREE from 'three';
import { InputManager } from './core/input';
import { EventBus } from './core/events';
import { loadSettings, saveSettings } from './core/settings';
import type { GameSettings, ClassId } from './core/settings';
import { QUALITY_PRESETS, CLASSES } from './config/balance';
import type { MapId } from './config/balance';
import { audio } from './audio/audioEngine';
import { BattleSession } from './game';
import type { SessionOptions } from './game';
import { loadAllClassLoadouts } from './combat/gunsmith/presets';
import { MainMenu } from './ui/mainMenu';
import type { MenuConfigState } from './ui/mainMenu';
import { DeploymentUI } from './ui/deployment';
import { GunsmithUI } from './ui/gunsmithUI';
import { HUD } from './ui/hud';
import { ScoreboardUI } from './ui/scoreboard';
import { EndScreenUI } from './ui/endScreen';
import { initMeritStore, onMeritChange, awardMeritForMatch, getMeritProfile, flushMeritWrites } from './core/merit';
import type { MeritMatchSummary } from './core/merit';

type AppMode = 'menu' | 'gunsmith' | 'deploy' | 'playing' | 'range' | 'ended';

class WarZoneApp {
  renderer: THREE.WebGLRenderer;
  canvas: HTMLCanvasElement;
  input: InputManager;
  settings: GameSettings;
  loadouts = loadAllClassLoadouts();

  mainMenu: MainMenu;
  deploymentUI: DeploymentUI;
  gunsmithUI: GunsmithUI;
  hud: HUD;
  scoreboardUI: ScoreboardUI;
  endScreenUI: EndScreenUI;

  session: BattleSession | null = null;
  appMode: AppMode = 'menu';

  private lastFrameTime = performance.now();
  private pauseEnteredAt = 0;
  private returnFromGunsmith: 'menu' | 'deploy' | 'range' | 'end' = 'menu';
  private gunsmithOverlayActive = false; // gunsmith opened as overlay from range or deploy
  private tabHandledInKeyDown = false;
  private deploySpawnBeforeGunsmith = '';

  constructor() {
    this.canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.autoClear = true;

    this.settings = loadSettings();
    audio.setVolume(this.settings.volume);
    const e2e = new URLSearchParams(window.location.search).has('e2e');
    this.input = new InputManager(this.canvas, new EventBus());
    this.input.onKeyDownCallback = (code: string) => {
      // Instant Tab handling in gun range (toggle open/close without losing taps on slow frames)
      if (code === 'Tab' && this.session && this.session.rangeMode) {
        if (this.gunsmithUI.isOpen && this.gunsmithUI.returnTo === 'range') {
          this.tabHandledInKeyDown = true;
          this.gunsmithUI.close();
        } else if (this.appMode === 'range' && !this.gunsmithUI.isOpen && !this.scoreboardUI.isOpen) {
          this.tabHandledInKeyDown = true;
          this.openGunsmith('range', this.session.player.classId, this.session.player.slotIndex === 1 ? 'secondary' : 'primary');
        }
      }
    };
    if (e2e) this.input.debugLock = true;

    this.applyQuality();

    const uiRoot = document.getElementById('ui-root')!;
    const floatLayer = document.getElementById('floating-layer')!;

    this.mainMenu = new MainMenu(uiRoot, this.settings);
    this.deploymentUI = new DeploymentUI(uiRoot, this.loadouts);
    this.gunsmithUI = new GunsmithUI(uiRoot, this.loadouts);
    this.hud = new HUD(uiRoot, floatLayer);
    this.scoreboardUI = new ScoreboardUI(uiRoot);
    this.endScreenUI = new EndScreenUI(uiRoot);

    this.bindUIEvents();
    this.bindGlobalEvents();

    // Start main menu with live 3D battlefield flyover
    this.startMenuPreview(this.mainMenu.config.mapId);
    this.exposeTestAPI();

    // Hydrate persistent IndexedDB merit profile (merges with localStorage mirror) and refresh menu card
    onMeritChange(() => {
      if (this.appMode === 'menu' && !this.mainMenu.root.classList.contains('hidden')) this.mainMenu.refreshMerit();
    });
    initMeritStore().then(() => {
      if (this.appMode === 'menu') this.mainMenu.refreshMerit();
    }).catch(() => {});

    window.addEventListener('resize', () => this.onResize());
    this.onResize();
    requestAnimationFrame((t) => this.loop(t));
  }

  private applyQuality(): void {
    const q = QUALITY_PRESETS[this.settings.quality];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    this.renderer.shadowMap.enabled = q.shadows;
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
  }

  private onResize(): void {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    if (this.session) this.session.resize(w / h);
  }

  private bindGlobalEvents(): void {
    // Unlock/resume WebAudio on the earliest capture-phase user gesture (before UI click handlers emit sounds).
    const unlockAudio = () => audio.unlock();
    window.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
    window.addEventListener('touchstart', unlockAudio, { capture: true, passive: true });
    window.addEventListener('keydown', unlockAudio, { capture: true });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) audio.unlock(); });
    window.addEventListener('focus', unlockAudio);
    window.addEventListener('pageshow', unlockAudio);

    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.canvas;
      if (!locked && (this.appMode === 'playing' || this.appMode === 'range') && !this.gunsmithOverlayActive && !this.deploymentUI.isOpen && !this.endScreenUI.isOpen && !this.scoreboardUI.isOpen && !this.input.debugLock) {
        // ESC released lock -> open pause menu
        this.openPauseMenu();
      }
    });

    window.addEventListener('blur', () => {
      if ((this.appMode === 'playing' || this.appMode === 'range') && !this.input.debugLock && !this.gunsmithOverlayActive && !this.scoreboardUI.isOpen) {
        this.openPauseMenu();
      }
    });

    window.addEventListener('keydown', (e) => {
      const inTextInput = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (e.code === 'Tab' && !inTextInput) e.preventDefault();
      if (e.code === 'Escape') {
        if (performance.now() - this.pauseEnteredAt < 260) return; // ignore same ESC that exited lock
        if (this.gunsmithUI.isOpen) {
          e.preventDefault();
          this.gunsmithUI.close();
        } else if (this.appMode === 'playing' || this.appMode === 'range') {
          if (this.scoreboardUI.isOpen) this.resumeFromPause();
          else this.openPauseMenu();
        }
      }
    });

    this.canvas.addEventListener('mousedown', (e) => {
      // Clicking canvas during unpaused play when pointer unlocked -> request lock & resume
      if ((this.appMode === 'playing' || this.appMode === 'range') && !this.scoreboardUI.isOpen && !this.deploymentUI.isOpen && !this.gunsmithUI.isOpen) {
        if (!this.input.isPointerActive()) {
          this.input.requestLock();
        }
        void e;
      }
    });
  }

  private bindUIEvents(): void {
    this.mainMenu.onPreviewMapChange = (mapId) => {
      if (this.appMode === 'menu') this.startMenuPreview(mapId);
    };
    this.mainMenu.onSettingsChanged = (s) => {
      this.settings = s;
      audio.setVolume(s.volume);
      this.applyQuality();
      if (this.session) {
        this.session.weather.applyQuality(this.session.scene, QUALITY_PRESETS[this.settings.quality]);
      }
    };
    this.mainMenu.onStartMatch = (cfg) => {
      this.startMatch(cfg);
    };
    this.mainMenu.onOpenGunsmith = () => {
      this.openGunsmith('menu', this.mainMenu.config.classId, 'primary');
    };
    this.mainMenu.onEnterRange = () => {
      this.enterRange(this.mainMenu.config.classId);
    };

    this.deploymentUI.onDeploy = (_cls, spawnOptionId) => {
      this.mainMenu.config.classId = _cls;
      this.deploymentUI.close();
      this.scoreboardUI.hide();
      this.hud.hideDeathOverlay();
      this.hud.show();
      if (!this.session) return;
      this.session.paused = false;
      this.input.clearAll();
      this.session.deployPlayer(spawnOptionId);
      this.appMode = this.session.rangeMode ? 'range' : 'playing';
      this.input.requestLock();
      audio.init();
    };
    this.deploymentUI.onOpenGunsmith = () => {
      this.deploySpawnBeforeGunsmith = this.deploymentUI.getSelectedSpawnId();
      this.openGunsmith('deploy', this.deploymentUI.getSelectedClassId() || this.mainMenu.config.classId, 'primary');
    };
    this.deploymentUI.onBackToMenu = () => {
      this.returnToMainMenu();
    };

    this.gunsmithUI.onClose = () => {
      if (this.returnFromGunsmith === 'range') {
        this.gunsmithOverlayActive = false;
        this.gunsmithUI.isOpen = false;
        if (this.session) {
          const cid = this.gunsmithUI.editingClass;
          // Sync current class in range to the class edited
          this.session.applyClassToPlayer(cid);
          this.session.applyLiveBuildsToPlayer(this.loadouts[cid].primary, this.loadouts[cid].secondary, cid);
          this.session.paused = false;
        }
        this.appMode = 'range';
        this.input.requestLock();
      } else if (this.returnFromGunsmith === 'deploy') {
        this.gunsmithOverlayActive = false;
        if (this.session) this.deploymentUI.open(this.session, this.gunsmithUI.editingClass, this.deploySpawnBeforeGunsmith);
        this.appMode = 'deploy';
      } else if (this.returnFromGunsmith === 'end') {
        this.returnToMainMenu();
      } else {
        this.returnFromGunsmith = 'menu';
        this.mainMenu.show();
        if (!this.session || !this.session.isMenuPreview) {
          this.startMenuPreview(this.mainMenu.config.mapId);
        }
        this.appMode = 'menu';
      }
    };
    this.gunsmithUI.onGoRange = () => {
      this.gunsmithOverlayActive = false;
      const cid = this.gunsmithUI.editingClass;
      this.enterRange(cid);
    };
    this.gunsmithUI.onBuildApplied = (classId, primary, secondary) => {
      if (this.appMode === 'range' && this.session && this.session.rangeMode) {
        if (this.session.player.classId !== classId) {
          this.session.applyClassToPlayer(classId);
        }
        this.session.applyLiveBuildsToPlayer(primary, secondary, classId);
      }
    };
    this.gunsmithUI.onToast = (text, kind) => {
      // Lightweight inline toast inside gunsmith or HUD toast
      this.hud.pushToast(text, kind);
      this.showTopToast(text, kind);
    };

    this.scoreboardUI.onResume = () => this.resumeFromPause();
    this.scoreboardUI.onRedeploy = () => this.openDeploymentScreen();
    this.scoreboardUI.onQuitToMenu = () => this.returnToMainMenu();
    this.scoreboardUI.onOpenGunsmithFromRange = () => this.openGunsmith('range', this.session?.player.classId ?? 'assault', 'primary');
    this.scoreboardUI.onSettingsChanged = (s) => {
      this.settings = s;
      audio.setVolume(s.volume);
      this.applyQuality();
      if (this.session) this.session.weather.applyQuality(this.session.scene, QUALITY_PRESETS[this.settings.quality]);
    };

    this.endScreenUI.onPlayAgain = () => {
      const cfg = this.mainMenu.config;
      this.startMatch(cfg);
    };
    this.endScreenUI.onMainMenu = () => this.returnToMainMenu();
    this.endScreenUI.onOpenGunsmith = () => {
      this.openGunsmith('end', this.mainMenu.config.classId, 'primary');
    };
  }

  // Floating lightweight toast visible above all overlays (gunsmith etc.)
  private topToastEl: HTMLDivElement | null = null;
  private showTopToast(text: string, kind: 'info' | 'warn' | 'good' = 'info'): void {
    if (!this.topToastEl) {
      this.topToastEl = document.createElement('div');
      this.topToastEl.className = 'app-top-toast';
      document.body.appendChild(this.topToastEl);
    }
    this.topToastEl.dataset.kind = kind;
    this.topToastEl.textContent = text;
    const vp = this.gunsmithUI.isOpen ? document.querySelector('#gs-viewport') : null;
    if (vp) {
      const r = vp.getBoundingClientRect();
      this.topToastEl.style.top = `${Math.round(r.top + 44)}px`;
      this.topToastEl.style.left = `${Math.round(r.left + r.width * 0.65)}px`;
    } else {
      this.topToastEl.style.top = '68px';
      this.topToastEl.style.left = '50%';
    }
    this.topToastEl.style.opacity = '1';
    window.clearTimeout((this.topToastEl as any)._t);
    (this.topToastEl as any)._t = window.setTimeout(() => {
      if (this.topToastEl) this.topToastEl.style.opacity = '0';
    }, 2400);
  }

  private startMenuPreview(mapId: MapId): void {
    this.disposeSession();
    this.session = new BattleSession({
      modeId: 'menuPreview',
      mapId,
      playerTeam: this.mainMenu.config.playerTeam,
      settings: this.settings,
      loadouts: this.loadouts,
      classId: this.mainMenu.config.classId,
      aspect: window.innerWidth / window.innerHeight,
      isMenuPreview: true,
    });
  }

  startMatch(cfg: MenuConfigState): void {
    audio.unlock();
    this.mainMenu.config = { ...cfg };
    this.mainMenu.hide();
    this.endScreenUI.hide();
    this.scoreboardUI.hide();
    this.gunsmithUI.close(false);
    this.disposeSession();

    // For breakthrough: playerTeam chooses faction; attackerSideIsPlayer determines attackerTeam
    const attackerTeam: 0 | 1 = cfg.attackerSideIsPlayer ? cfg.playerTeam : (cfg.playerTeam === 0 ? 1 : 0);

    const opts: SessionOptions = {
      modeId: cfg.modeId,
      mapId: cfg.mapId,
      playerTeam: cfg.playerTeam,
      attackerTeam,
      settings: this.settings,
      loadouts: this.loadouts,
      classId: cfg.classId,
      aspect: window.innerWidth / window.innerHeight,
    };
    this.session = new BattleSession(opts);
    // Breakthrough attackers stage from the north base (bases[0]) regardless of faction index
    const homeBaseIdx = cfg.modeId === 'breakthrough' ? (cfg.playerTeam === attackerTeam ? 0 : 1) : cfg.playerTeam;
    const baseX = this.session.map.bases[homeBaseIdx].x, baseZ = this.session.map.bases[homeBaseIdx].z;
    this.session.player.spawnAt(baseX, this.session.map.heightAt(baseX, baseZ), baseZ, 0, 0);
    this.session.applyClassToPlayer(cfg.classId);
    this.wireSessionCallbacks(this.session);
    this.hud.buildMinimapBackground(this.session.map);

    this.appMode = 'deploy';
    this.deploymentUI.open(this.session, cfg.classId);
  }

  private wireSessionCallbacks(s: BattleSession): void {
    s.onKillFeed = (e) => this.hud.pushKillFeed(e);
    s.onRadio = (text, friendly) => this.hud.pushRadio(text, friendly);
    s.onHitmarker = (hs, killed) => this.hud.showHitmarker(hs, killed);
    s.onPlayerDamaged = (_dmg, angle) => {
      this.hud.showDamageFlash(_dmg);
      this.hud.showDamageArc(angle);
    };
    s.onScorePopup = (pts, label) => this.hud.pushScorePopup(pts, label);
    s.onSectorBanner = (title, sub) => this.hud.showBanner(title, sub);
    s.onToast = (text, kind) => this.hud.pushToast(text, kind);
    s.onDamageNumber = (x, y, z, text, kind) => this.hud.spawnDamageNumber(x, y, z, text, kind);
    s.onMatchEnd = (winner, reason) => {
      this.appMode = 'ended';
      this.input.exitLock();
      this.deploymentUI.close();
      this.scoreboardUI.hide();
      this.hud.hide();
      const summary = this.settleSessionMerit(s, winner);
      this.endScreenUI.show(s, winner, reason, summary);
    };
  }

  private meritSettledSessions = new WeakSet<BattleSession>();
  private sessionBestStreak = new WeakMap<BattleSession, number>();

  private settleSessionMerit(s: BattleSession | null, winner: number): MeritMatchSummary | null {
    if (!s || s.rangeMode || s.isMenuPreview || this.meritSettledSessions.has(s)) return null;
    this.meritSettledSessions.add(s);
    const p = s.player;
    const bestStreak = Math.max(this.sessionBestStreak.get(s) ?? 0, p.streak);
    const meaningful = p.score >= 100 || p.kills > 0 || p.captures > 0;
    return awardMeritForMatch({
      isPlayerMatch: true, score: p.score, kills: p.kills, deaths: p.deaths, assists: p.assists,
      captures: p.captures, vehicleKills: p.vehicleKills, bestStreak, winner, playerTeam: p.team,
      modeId: s.mode?.modeId ?? 'conquest', meaningful,
    });
  }

  openDeploymentScreen(): void {
    if (!this.session || !this.session.mode) return;
    // Exit pointer lock BEFORE showing interactive deployment UI (set mode first to avoid auto-pause)
    this.appMode = 'deploy';
    this.input.exitLock();
    this.input.clearAll();
    this.scoreboardUI.hide();
    // Hide combat HUD and death overlay so they never cover the deployment screen
    // (state stays 'dead' until deployPlayer, and hud.update is not called in deploy mode)
    this.hud.hideDeathOverlay();
    this.hud.hide();
    this.session.paused = false;
    this.deploymentUI.open(this.session, this.session.player.classId, this.deploymentUI.getSelectedSpawnId());
  }

  private enterRange(classId: ClassId): void {
    audio.unlock();
    this.mainMenu.hide();
    this.deploymentUI.close();
    this.scoreboardUI.hide();
    this.endScreenUI.hide();
    this.gunsmithUI.close(false);
    this.disposeSession();

    this.session = new BattleSession({
      modeId: 'range',
      mapId: this.mainMenu.config.mapId,
      playerTeam: 0,
      settings: this.settings,
      loadouts: this.loadouts,
      classId,
      aspect: window.innerWidth / window.innerHeight,
    });
    this.wireSessionCallbacks(this.session);
    this.session.applyClassToPlayer(classId);
    this.session.deployPlayerInRange();
    this.hud.resetTransient();
    this.hud.show();
    this.appMode = 'range';
    this.input.requestLock();
  }

  private openGunsmith(returnTo: 'menu' | 'deploy' | 'range' | 'end', classId: ClassId, slotType: 'primary' | 'secondary'): void {
    this.returnFromGunsmith = returnTo;
    this.gunsmithOverlayActive = true;
    this.input.exitLock();
    this.scoreboardUI.hide();
    this.deploymentUI.close();
    this.mainMenu.hide();
    if (this.session) this.session.paused = true;

    const gsReturn = returnTo === 'end' ? 'menu' : returnTo;
    this.gunsmithUI.open({ returnTo: gsReturn, classId, slotType });
  }

  private openPauseMenu(): void {
    if (!this.session || this.session.isMenuPreview || this.appMode === 'menu' || this.appMode === 'ended' || this.deploymentUI.isOpen || this.gunsmithUI.isOpen) return;
    this.pauseEnteredAt = performance.now();
    this.session.paused = true;
    this.input.exitLock();
    this.scoreboardUI.showPause(this.session, this.settings);
  }

  private resumeFromPause(): void {
    audio.unlock();
    this.scoreboardUI.hide();
    if (this.session) this.session.paused = false;
    this.input.requestLock();
  }

  private returnToMainMenu(): void {
    this.appMode = 'menu';
    this.input.exitLock();
    this.input.clearAll();
    this.endScreenUI.hide();
    this.deploymentUI.close();
    this.scoreboardUI.hide();
    this.gunsmithUI.close(false);
    this.hud.hide();
    this.hud.resetTransient();
    this.gunsmithOverlayActive = false;
    this.mainMenu.show();
    this.startMenuPreview(this.mainMenu.config.mapId);
  }

  private disposeSession(): void {
    if (this.session) {
      // Settle partial merit for abandoned matches (guarded by WeakSet against double-settlement).
      const lossTeam = this.session.player.team === 0 ? 1 : 0;
      this.settleSessionMerit(this.session, lossTeam);
      this.session.dispose();
      this.session = null;
    }
  }

  private handleHotkeys(): void {
    const s = this.session;
    if (!s) return;

    // Tab behavior: scoreboard in battle, gunsmith panel in gun range
    if (s.rangeMode && this.appMode === 'range') {
      if (!this.gunsmithUI.isOpen) {
        if (this.input.wasPressed('Tab') && !this.tabHandledInKeyDown && !this.scoreboardUI.isOpen) {
          this.openGunsmith('range', s.player.classId, s.player.slotIndex === 1 ? 'secondary' : 'primary');
        } else if (this.input.wasPressed('KeyP') && !this.scoreboardUI.isOpen) {
          s.resetRangeStats();
        }
      }
      this.tabHandledInKeyDown = false;
      return;
    }
    this.tabHandledInKeyDown = false;

    if (this.appMode === 'playing' && !this.gunsmithUI.isOpen) {
      if (this.input.isDown('Tab')) {
        if (!this.scoreboardUI.isOpen || this.scoreboardUI['mode'] !== 'scoreboard') {
          this.scoreboardUI.showScoreboard(s);
        }
      } else if (this.scoreboardUI.isOpen && this.scoreboardUI['mode'] === 'scoreboard') {
        this.scoreboardUI.hide();
      }
    }
  }

  private loop(t: number): void {
    requestAnimationFrame((nt) => this.loop(nt));
    const rawDt = (t - this.lastFrameTime) / 1000;
    this.lastFrameTime = t;
    const dt = Math.min(0.05, Math.max(0.0005, rawDt));

    // Handle hotkeys before clearing frame edge flags
    this.handleHotkeys();

    if (this.gunsmithUI.isOpen) {
      this.gunsmithUI.update(dt);
      this.gunsmithUI.renderToRenderer(this.renderer);
      this.input.endFrame();
      return;
    }

    const s = this.session;
    if (s) {
      if (s.isMenuPreview) {
        s.update(dt, this.input, true);
      } else if (this.appMode === 'deploy') {
        // Battle continues live in background while choosing deployment; HUD stays hidden under deploy screen
        if (this.hud.visible) this.hud.hide();
        s.paused = false;
        s.update(dt, null, true);
        if (this.deploymentUI.isOpen) {
          // Position cinematic overview camera over selected spawn
          this.updateDeployCamera(s, dt);
          this.deploymentUI.updateLive();
        }
      } else if (this.appMode === 'playing' || this.appMode === 'range') {
        // Check if died & death delay finished -> open deployment
        if (s.state === 'dead' && s.respawnDelay <= 0 && !this.deploymentUI.isOpen) {
          this.openDeploymentScreen();
        } else {
          s.update(dt, this.input, !this.scoreboardUI.isOpen || this.scoreboardUI['mode'] === 'scoreboard');
          if (s.player.streak > (this.sessionBestStreak.get(s) ?? 0)) this.sessionBestStreak.set(s, s.player.streak);
          this.hud.update(dt, s, this.input.isPointerActive(), this.scoreboardUI.isOpen);
          this.scoreboardUI.updateLive(s);
        }
      }

      // Render world scene + first-person viewmodel overlay pass
      this.renderer.autoClear = true;
      this.renderer.setRenderTarget(null);
      this.renderer.setScissorTest(false);
      this.renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
      const fogColor = s.scene.fog ? (s.scene.fog as THREE.FogExp2).color : new THREE.Color(0x8d969c);
      this.renderer.setClearColor(fogColor, 1);
      this.renderer.render(s.scene, s.camera);

      const showVM = !s.isMenuPreview && !s.player.vehicle && s.player.alive && (s.state === 'playing' || s.state === 'range' || s.state === 'deploying') && !s.paused;
      if (showVM) {
        this.renderer.autoClear = false;
        this.renderer.clearDepth();
        this.renderer.render(s.vm.scene, s.vm.camera);
        this.renderer.autoClear = true;
      }
    }

    this.input.endFrame();
  }

  private deployCamInit = false;
  private deployCamCurrent = new THREE.Vector3();
  private updateDeployCamera(s: BattleSession, dt: number): void {
    // Smooth overview above frontlines (player spawn anchor)
    const px = s.player.pos.x, pz = s.player.pos.z;
    // Orbit slowly over map center for overview
    const angle = s.realElapsed * 0.06;
    const target = new THREE.Vector3(Math.sin(angle) * 60, 115, pz * 0.25 + Math.cos(angle) * 90);
    if (!this.deployCamInit) { this.deployCamCurrent.copy(target); this.deployCamInit = true; }
    this.deployCamCurrent.lerp(target, Math.min(1, dt * 2.5));
    s.camera.position.copy(this.deployCamCurrent);
    s.camera.lookAt(px * 0.2, 0, pz * 0.35);
    s.camera.fov = 58;
    s.camera.updateProjectionMatrix();
    s.camera.updateMatrixWorld();
  }

  private exposeTestAPI(): void {
    (window as any).__WZ = {
      app: this,
      getMode: () => this.appMode,
      getSession: () => this.session,
      getGunsmith: () => this.gunsmithUI,
      startMatch: (overrides?: Partial<MenuConfigState>) => {
        const cfg: MenuConfigState = { ...this.mainMenu.config, ...overrides };
        this.mainMenu.config = cfg;
        this.startMatch(cfg);
        return true;
      },
      deploy: (spawnId?: string) => {
        if (!this.session) return false;
        this.deploymentUI.close();
        this.scoreboardUI.hide();
        this.hud.hideDeathOverlay();
        this.hud.show();
        this.session.applyClassToPlayer(this.session.player.classId);
        this.session.deployPlayer(spawnId);
        this.appMode = this.session.rangeMode ? 'range' : 'playing';
        return true;
      },
      openGunsmith: (returnTo?: any) => this.openGunsmith(returnTo ?? 'menu', this.mainMenu.config.classId, 'primary'),
      enterRange: (classId?: ClassId) => this.enterRange(classId ?? this.mainMenu.config.classId),
      returnToMainMenu: () => this.returnToMainMenu(),
      setDebugLock: (v: boolean) => { this.input.debugLock = v; },
      simulateMouseLook: (dx: number, dy: number) => { this.input.deltaX += dx; this.input.deltaY += dy; },
      getMerit: () => getMeritProfile(),
      flushMerit: () => flushMeritWrites(),
      audio,
    };
  }
}

// Bootstrap
try {
  new WarZoneApp();
} catch (err) {
  console.error('Failed to bootstrap War Zone:', err);
  const pre = document.createElement('pre');
  pre.style.cssText = 'position:fixed;inset:20px;color:#fca5a5;background:#111;padding:20px;z-index:999;white-space:pre-wrap;';
  pre.textContent = `启动失败：${(err as Error)?.message ?? err}\n${(err as Error)?.stack ?? ''}`;
  document.body.appendChild(pre);
}
