import * as PIXI from 'pixi.js';
import {
  GameState, ElementType, EnemyType, ALL_ELEMENTS, CANVAS_W, CANVAS_H,
  WORLD_W, WORLD_H, PLAYER_SPEED, PLAYER_WIDTH, PLAYER_HEIGHT,
  INVINCIBLE_FRAMES, WAVE_DURATION, AUTO_ATTACK_INTERVAL,
  ELEMENT_ORB_DROP_CHANCE, WeaponEffectState,
  LevelEvent, LevelEventResolution,
  isBossType, BOSS_TO_ELEMENT, SkillId,
  EnemyState, EnemyProjectileState, PlayerState,
  UI_W, UI_H, BASE_X, BASE_Y, BASE_RADIUS, ENEMY_TO_ELEMENT, ELEMENT_DROP_CHANCE, INSTALL_SEED_ELEMENTS,
  comboIdOf, COMBO_NAMES, InstallState, FlyingElementState, SnipeShotState,
  PouchItem, BuffType, BUFF_TYPES, isElementItem, WallState,
} from './types';
import { rollStatChoices, applyStatChoice } from './levelup/upgrades';
import {
  createPlayer, createEnemyPool, createProjectilePool, createEnemyProjectilePool,
  createXPOrbPool, createElementOrbPool, updateEnemies, updateProjectiles,
  updateXPOrbs, updateElementOrbs, fireProjectile, spawnXPOrb, spawnRandomElementOrb,
  spawnEnemy,
} from './entities';
import { SpatialHash, checkProjectileEnemyCollisions, checkPlayerEnemyCollisions, checkWeaponEffectEnemyCollisions } from './collision';
import { createParticlePool, updateParticles, spawnExplosionParticles, spawnHitParticles, spawnLevelUpParticles } from './particles';
import { spawnWaveEnemies, getMaxEnemies, pickEnemyType } from './spawner';
import { playHit, playHitChain, playHitBeam, playKill, playFieldDrop, playImpact, playMeteorImpact, playGravitonThud, playAtomicDecay, playIsotopeWarp, playDeepBoom, playRollingBoom, playDynamoClap, playRiftBurst, playMireZap, startFireRoar, stopFireRoar, setDeepHumActive, setAbyssShimmerActive, setTornadoHowlActive, setGravityWellActive, setMireSwampActive } from '../sound/gameSounds';
import { getWeaponForElements, activateAllWeapons, updateWeaponEffects } from './weapons';
import {
  createGameGraphics, drawGround, drawPlayer, createPlayerSprite, drawEnemies,
  drawProjectiles, drawXPOrbs, drawElementOrbs, drawParticles, drawWeaponEffects,
  drawEnemyProjectiles, drawPlayerBars,
  createParticleRenderer, ParticleRenderState, GROUND_DARK_BG,
  updateCamera, applyCamera,
} from './renderer';
import {
  UIElements, createUI, updateUI,
  GameOverOverlay, createGameOverOverlay, showGameOver,
  DevPanel, createDevPanel,
} from './ui';
import { EffectManager, FireBuffFx, SizeBuffFx } from './effects/EffectManager';
import { TidalWaveSkill } from './effects/TidalWaveSkill';
import { InfernoSkill } from './effects/InfernoSkill';
import { EarthquakeSkill } from './effects/EarthquakeSkill';
import { ThunderStormSkill } from './effects/ThunderStormSkill';
import { LightJudgmentSkill } from './effects/LightJudgmentSkill';
import { AbyssSkill } from './effects/AbyssSkill';

export class GameEngine {
  app: PIXI.Application;
  state!: GameState;
  keys: Set<string> = new Set();
  spatialHash: SpatialHash = new SpatialHash();
  destroyed = false;

  // 슬롯 변경 시에만 무효화되는 activeEffects Set 캐시 (매 프레임 재계산 회피)
  private _activeEffectsCache: Set<string> | null = null;
  private _activeEffectsDirty = true;

  // 보스 큐 — 9슬롯 완성 후 Lv 10배수마다 순서대로 등장
  private _bossQueue: EnemyType[] = ['boss_water', 'boss_fire', 'boss_earth', 'boss_electric', 'boss_light', 'boss_dark'];
  private _bossQueueIndex = 0;

  // 액티브 스킬 이펙트
  private tidalWaveSkill!: TidalWaveSkill;
  private infernoSkill!: InfernoSkill;
  private earthquakeSkill!: EarthquakeSkill;
  private thunderStormSkill!: ThunderStormSkill;
  private lightJudgmentSkill!: LightJudgmentSkill;
  private abyssSkill!: AbyssSkill;
  private skillLayer!: PIXI.Container;

  // Graphics references
  private worldContainer!: PIXI.Container;
  private uiContainer!: PIXI.Container;
  private groundGfx!: PIXI.Graphics;
  private playerGfx!: PIXI.Sprite;
  private enemyGfx: PIXI.Graphics[] = [];
  private projGfx: PIXI.Graphics[] = [];
  private orbGfx: PIXI.Graphics[] = [];
  private elementOrbGfx: PIXI.Graphics[] = [];
  private particleRenderer!: ParticleRenderState;
  private effectGfx: PIXI.Graphics[] = [];
  private enemyProjectileGfx!: PIXI.Graphics;
  private enemyProjectileGlowGfx!: PIXI.Graphics;
  private playerBarsGfx!: PIXI.Graphics;
  private entityLayer!: PIXI.Container;
  private effectLayer!: PIXI.Container;
  private particleLayer!: PIXI.Container;
  private playerLayer!: PIXI.Container;

  private ui!: UIElements;
  private gameOverOverlay!: GameOverOverlay;
  private isDark = false; // 게임은 화이트모드 고정 — 테스트 패널에서만 어둡게 켤 수 있음
  private devMode: boolean;
  private devPanel!: DevPanel;
  /** User-initiated pause (Esc key, window blur). Distinct from `state.paused` which is set during level-up. */
  private userPaused = false;
  onUserPauseChange?: (paused: boolean) => void;

  isUserPaused(): boolean {
    return this.userPaused;
  }

  setUserPaused(paused: boolean): void {
    if (this.userPaused === paused) return;
    this.userPaused = paused;
    this.onUserPauseChange?.(paused);
  }
  private _waterCooldown = 0;
  private _electricTimer = 0;
  /** 1단계 전기 / 빛+전기 체인 노드: enemyIdx + 마지막 안전 좌표. enemies 풀 재사용 방어. */
  private _electricChainNodes: Array<{ enemyIdx: number; lastX: number; lastY: number }> = [];
  /** 단일 전기(s1:전기) 전용 타이머 — 콤보가 _electricTimer를 리셋해도 단일 체인은 독립 구동 */
  private _electricSingleTimer = 0;
  /** 화염방사 피해 틱 누적 (속도 강화만큼 빨리 찬다) */
  private _flameTickAcc = 0;
  private _electricSingleChainNodes: Array<{ enemyIdx: number; lastX: number; lastY: number }> = [];
  private _waterElectricStrikeTimer = 0;
  private _electricUltimateActive = false;
  private _electricUltimateBurstTimer = 0;
  /** 전기 AAA 사방 체인 노드: 그룹별 [캐릭터, 적1, 적2, ...] enemyIdx + lastX/Y. 풀 재사용 방어. */
  private _electricUltimateChainGroups: Array<Array<{ enemyIdx: number; lastX: number; lastY: number }>> = [];
  private _fireUltimateActive = false;
  private _waterUltimateActive = false;
  private _lightUltimateActive = false;
  /** 빛 AAA 캐스케이드 큐 — 한 볼리 시작 시 채워지고, 매 프레임 1발씩 pop해서 발사. */
  private _lightUltimateVolleyQueue: Array<{ enemyIdx: number }> = [];
  /** 빛 AAA 다음 볼리까지 쿨다운 (큐가 비었을 때만 카운트다운) */
  private _lightUltimateVolleyCooldown = 0;
  /** 빛 AAA 발사체 boltId → 추적 enemyIdx + lastX/Y. 풀 재사용 방어. */
  private _lightUltimateBoltMap: Map<number, { enemyIdx: number; lastX: number; lastY: number }> = new Map();
  private _darkPlaced = false;
  private _darkPosX = 0;
  private _darkPosY = 0;
  /** 단일 암흑(s1:암흑) 전용 설치 상태 — 콤보의 _darkPlaced 리셋과 독립 */
  private _darkSinglePlaced = false;
  private _darkSinglePosX = 0;
  private _darkSinglePosY = 0;
  private _darkUltimatePlaced = false;
  private _darkUltimatePosX = 0;
  private _darkUltimatePosY = 0;
  private _waterDarkPlaced = false;
  private _waterDarkPosX = 0;
  private _waterDarkPosY = 0;
  /** 물+전기+암흑 (흑뢰 토네이도) — 설치형 */
  private _waterElectricDarkPlaced = false;
  private _waterElectricDarkPosX = 0;
  private _waterElectricDarkPosY = 0;
  /** 물+흙+빛 (사구아로 선인장) — 설치형 */
  private _waterEarthLightPlaced = false;
  private _waterEarthLightPosX = 0;
  private _waterEarthLightPosY = 0;
  /** 물+불 화상 DoT: 적 인덱스 → 남은 프레임 (60→0) */
  private _steamBurnTargets = new Map<number, number>();
  /** 불+암흑 화상 DoT: 적 인덱스 → 남은 프레임 (60→0) */
  private _stellarBurnTargets = new Map<number, number>();
  /** 불+전기 체인 봄버 — 다음 체인 발사까지 쿨다운 카운터 */
  private _fireElectricTimer = 0;
  /** 불+전기 체인 노드: enemyIdx + 마지막 안전 좌표. enemies 풀 재사용 방어용. */
  private _fireElectricChainNodes: Array<{ enemyIdx: number; lastX: number; lastY: number }> = [];
  /** 불+전기 폭발 예약: 생성 시점 좌표 고정 (적 추적 X). timer가 0이 되면 폭발 트리거. */
  private _fireElectricPendingExplosions: Array<{ lastX: number; lastY: number; timer: number }> = [];
  /** 크리스탈 뇌격 — 다음 파동 펄스까지 쿨다운 카운터 */
  private _crystalPulseTimer = 0;
  /** 불+전기+암흑 연쇄 폭뢰 — 다분기 체인 상태 */
  private _fedCooldown = 0;
  private _fedPending: Array<{ idx: number; x: number; y: number; timer: number }> = [];
  private _fedUsed = new Set<number>();
  /** 이번 연쇄에서 터진 폭발 수 (FED_MAX_TOTAL에서 연쇄 종료) */
  private _fedTotal = 0;
  /** 빛+전기+암흑 (심연 진동) — 엔진은 상태 없음, 이펙트가 사이클 관리 */

  private effectManager!: EffectManager;

  // Mobile joystick
  private joystickActive = false;
  private joystickStartX = 0;
  private joystickStartY = 0;
  private joystickDX = 0;
  private joystickDY = 0;
  private joystickContainer!: PIXI.Container;
  private joystickBg!: PIXI.Graphics;
  private joystickKnob!: PIXI.Graphics;
  private isMobile = false;

  // Player facing (적이 위에서 오므로 기본은 위쪽)
  private facingX = 0;
  private facingY = -1;

  // ── 세로 방어전 ──
  /** 전장에 깔린 설치물 */
  installs: InstallState[] = [];
  private _installById: Map<string, InstallState> = new Map();
  /** 날아가는 원소 구슬 */
  private flying: FlyingElementState[] = [];
  /** 찍어서 쏘는 장거리 탄 */
  private shots: SnipeShotState[] = [];
  private blasts: Array<{ x: number; y: number; life: number; r: number; color: number }> = [];
  private tapMarks: Array<{ x: number; y: number; life: number; ok: boolean }> = [];
  snipeCharges = SNIPE_MAX;
  private snipeTimer = 0;
  /** 주머니: 잡은 원소가 쌓이는 곳 (최대 POUCH_MAX) */
  pouch: PouchItem[] = [];
  /** 나무 벽 */
  walls: WallState[] = [];
  /** 내 무기(3개 공통)에 붙은 강화 개수 — 세기: 데미지 / 속도·탄수: 발사 조합 / 크기: 장판 조합 */
  playerBuffs = { dmg: 0, spd: 0, multi: 0, size: 0 };
  /** 지금 내 무기들이 켜고 있는 조합 ID (설치물 조합은 제외) — 무기 강화 적용 대상 */
  private _weaponIds = new Set<string>();
  private _hpSnap = new Float32Array(0);
  private _buffActive = false;
  /** 원소를 고른 채 끌어서 방향을 정하는 중 (전장 좌표) */
  private aimDrag: { x: number; y: number; ax: number; ay: number } | null = null;
  /** 주머니에서 고른 칸 (없으면 null) */
  selected: number | null = null;
  /** 화면에 잠깐 띄우는 안내 문구 */
  notice = '';
  noticeTimer = 0;
  /** true = 축소(전장 전체), false = 확대(내 주변) */
  private zoomOut = false;
  private zoomT = 0;
  private _camX = 0;
  private _camY = WORLD_H / 2;
  /** 지금 화면에 보이는 전장 영역 */
  view = { x: 0, y: WORLD_H / 2, w: WORLD_W / 2, h: WORLD_H / 2 };
  private fieldGfx!: PIXI.Graphics;
  private fxGfx!: PIXI.Graphics;
  private installLabels: PIXI.Text[] = [];
  /** 내 원소칸에 원소가 들어온 순간 연출용 (HUD가 읽음) */
  slotPulse = 0;
  private _wrapper: HTMLElement | null = null;
  private _baseHitFlash = 0;

  isZoomedOut(): boolean { return this.zoomOut; }
  toggleZoom(): void { this.zoomOut = !this.zoomOut; }
  setZoomOut(v: boolean): void { this.zoomOut = v; }

  constructor(options: { devMode?: boolean } = {}) {
    this.devMode = options.devMode ?? false;
    this.app = new PIXI.Application({
      width: CANVAS_W,
      height: CANVAS_H,
      backgroundColor: 0xFAFBFC,
      antialias: true,
      // 전장 전체(1080×1920)를 한 장으로 그리므로 해상도 배율은 낮게 유지
      resolution: (window.devicePixelRatio || 1) > 1.5 ? 1.25 : 1,
      autoDensity: false,
    });
  }

  init(container: HTMLDivElement) {
    const canvas = this.app.view as HTMLCanvasElement;
    // 캔버스는 틀(container)을 꽉 채우고, 확대는 매 프레임 CSS transform으로 처리 (applyView)
    canvas.style.position = 'absolute';
    canvas.style.left = '0';
    canvas.style.top = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.transformOrigin = '0 0';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    container.appendChild(canvas);
    this._wrapper = container;

    this.isMobile = 'ontouchstart' in window;
    // 게임은 항상 화이트모드 고정 (다크모드 무시)
    this.isDark = false;

    this.setupState();
    this.setupGraphics();
    this.setupInput();
    this.app.ticker.add(this.gameLoop);
    if (this.devMode) {
      // 테스트 모드: Pixi가 실제로 그리는 시간(렌더 텍스처 포함)을 프레임마다 누적
      this.app.renderer.on('prerender', () => { this._perfDrawT0 = performance.now(); });
      this.app.renderer.on('postrender', () => { this._perfDrawAcc += performance.now() - this._perfDrawT0; });
    }
  }

  private setupState() {
    this.state = {
      player: createPlayer(),
      enemies: createEnemyPool(800),
      projectiles: createProjectilePool(100),
      enemyProjectiles: createEnemyProjectilePool(120),
      xpOrbs: createXPOrbPool(),
      elementOrbs: createElementOrbPool(),
      particles: createParticlePool(),
      wave: 1,
      waveTimer: WAVE_DURATION,
      frameCount: 0,
      autoAttackTimer: 0,
      paused: false,
      gameOver: false,
      cameraX: 0,
      cameraY: 0,
      shakeX: 0,
      shakeY: 0,
      shakeFrames: 0,
      waveAnnounceTimer: 90,
      comboDisplayTimer: 0,
      comboDisplayCount: 0,
      weaponEffects: [],
      beamAngles: [0, 0, 0],
      levelUpTextTimer: 0,
      pendingLevelEvent: null,
    };
  }

  // ── 레벨업 이벤트 구독 (React 오버레이 전용) ──
  onLevelEvent: ((event: LevelEvent) => void) | null = null;

  private setupGraphics() {
    const { worldContainer, uiContainer, groundLayer, entityLayer, effectLayer, particleLayer, playerLayer, overlayLayer } =
      createGameGraphics(this.app.stage);
    this.worldContainer = worldContainer;
    this.uiContainer = uiContainer;
    this.entityLayer = entityLayer;
    this.effectLayer = effectLayer;
    this.particleLayer = particleLayer;
    this.playerLayer = playerLayer;

    // Ground
    this.groundGfx = new PIXI.Graphics();
    drawGround(this.groundGfx, this.isDark);
    groundLayer.addChild(this.groundGfx);

    // Player — 전용 최상위 레이어 (overlayLayer 위) — atom1~4.webp 스프라이트
    this.playerGfx = createPlayerSprite();
    playerLayer.addChild(this.playerGfx);

    // 파티클 — ParticleContainer 배치 렌더 (500 → 1 draw call)
    this.particleRenderer = createParticleRenderer(particleLayer, this.app.renderer, this.state.particles.length);

    // 스킬 이펙트 — 개발서 규칙 4/7 준수 (Graphics → overlayLayer, GLSL → groundLayer)
    // 필살기는 '화면' = 확대 화면 범위(skillView). skillLayer를 그 범위 왼쪽 위로 옮겨 두면
    // 스킬 안의 스크린 좌표 그림과 (-camera 시프트한) 월드 좌표 그림이 둘 다 제자리에 그려진다.
    this.skillLayer = new PIXI.Container();
    overlayLayer.addChild(this.skillLayer);
    this.tidalWaveSkill = new TidalWaveSkill(this.skillLayer, groundLayer);
    this.infernoSkill = new InfernoSkill(this.skillLayer, groundLayer);
    this.earthquakeSkill = new EarthquakeSkill(this.skillLayer, groundLayer);
    this.thunderStormSkill = new ThunderStormSkill(this.skillLayer, groundLayer);
    this.lightJudgmentSkill = new LightJudgmentSkill(this.skillLayer, groundLayer);
    // 심연 — 중력 렌즈를 worldContainer 전체에 적용 (BigBang 패턴, 적/이펙트까지 시각 왜곡)
    this.abyssSkill = new AbyssSkill(this.skillLayer, worldContainer);

    // 적 투사체 그래픽 — glow(ADD blend) + 본체 2-layer
    this.enemyProjectileGlowGfx = new PIXI.Graphics();
    this.enemyProjectileGlowGfx.blendMode = PIXI.BLEND_MODES.ADD;
    effectLayer.addChild(this.enemyProjectileGlowGfx); // 아래 (bloom)
    this.enemyProjectileGfx = new PIXI.Graphics();
    effectLayer.addChild(this.enemyProjectileGfx);     // 위 (본체)

    // Player HP/XP 바 — 플레이어 레이어(최상위)에 추가
    this.playerBarsGfx = new PIXI.Graphics();
    playerLayer.addChild(this.playerBarsGfx);

    // UI
    this.ui = createUI(uiContainer);
    this.gameOverOverlay = createGameOverOverlay(uiContainer);

    // 조이스틱 그림 + 포인터 입력(끌기=이동, 톡=쏘기)
    this.setupJoystick();

    // 전장 그림: 핵/설치물 표시(바닥) + 구슬/탄(맨 위)
    this.fieldGfx = new PIXI.Graphics();
    groundLayer.addChild(this.fieldGfx);
    this.fxGfx = new PIXI.Graphics();
    particleLayer.addChild(this.fxGfx);
    for (let i = 0; i < MAX_INSTALLS; i++) {
      const t = new PIXI.Text('', new PIXI.TextStyle({
        fontFamily: 'Inter, "Segoe UI", system-ui, sans-serif',
        fontSize: 24, fontWeight: '800', fill: '#0f172a',
        stroke: '#ffffff', strokeThickness: 5, align: 'center',
      }));
      t.anchor.set(0.5, 1);
      t.visible = false;
      particleLayer.addChild(t);
      this.installLabels.push(t);
    }

    // 이펙트 매니저
    // - effectLayer: 일반 PIXI Graphics 이펙트
    // - groundLayer: GLSL Filter target (background만 filter 영향, 캐릭터/몬스터/이펙트는 위에 있어 안 가려짐)
    // - overlayLayer: 스크린 좌표 이펙트 (카메라 변환 안 받음)
    this.effectManager = new EffectManager(effectLayer, groundLayer, overlayLayer, this.app.renderer as PIXI.Renderer);

    this._uiContainerRef = uiContainer;

    // Dev panel (?test=1 URL — production 빌드에서는 차단됨)
    if (this.devMode) {
      this.enableDevMode();
    }
  }

  private _uiContainerRef!: PIXI.Container;

  /** dev 모드 진입 시 패널/스킬 언락 적용 (idempotent). 무기 슬롯은 사용자가 직접 선택. */
  private enableDevMode() {
    this.devMode = true;
    // 2) 모든 액티브 스킬 해금 (1~6 키 즉시 사용)
    const skills = this.state.player.skills;
    for (const key of Object.keys(skills) as SkillId[]) {
      skills[key].unlocked = true;
      skills[key].cooldown = 0;
    }
    if (import.meta.env.DEV) {
      console.info('[dev] test mode activated — all skills unlocked');
    }
  }

  private setupJoystick() {
    this.joystickContainer = new PIXI.Container();
    this.joystickContainer.visible = false;

    this.joystickBg = new PIXI.Graphics();
    this.joystickBg.beginFill(0xFFFFFF, 0.15);
    this.joystickBg.drawCircle(0, 0, 50);
    this.joystickBg.endFill();
    this.joystickBg.lineStyle(2, 0xFFFFFF, 0.3);
    this.joystickBg.drawCircle(0, 0, 50);

    this.joystickKnob = new PIXI.Graphics();
    this.joystickKnob.beginFill(0xFFFFFF, 0.4);
    this.joystickKnob.drawCircle(0, 0, 20);
    this.joystickKnob.endFill();

    this.joystickContainer.addChild(this.joystickBg, this.joystickKnob);
    this.uiContainer.addChild(this.joystickContainer);

    const canvas = this.app.view as HTMLCanvasElement;
    this._joystickCanvas = canvas;

    // 끌면 이동(조이스틱), 짧게 톡 치면 그 지점으로 장거리 탄 발사.
    const DRAG_PX = 14;
    const JOY_MAX = 56;
    this._ptrDown = (e) => {
      if (this.state.paused || this.state.gameOver || this.userPaused) return;
      if (this._ptrId !== null) return;
      this._ptrId = e.pointerId;
      this._ptrStartX = e.clientX;
      this._ptrStartY = e.clientY;
      this._ptrStartT = performance.now();
      this._ptrDrag = false;
      const r0 = canvas.getBoundingClientRect();
      this._ptrWorldX = ((e.clientX - r0.left) / r0.width) * WORLD_W;
      this._ptrWorldY = ((e.clientY - r0.top) / r0.height) * WORLD_H;
    };
    this._ptrMove = (e) => {
      if (e.pointerId !== this._ptrId) return;
      let dx = e.clientX - this._ptrStartX;
      let dy = e.clientY - this._ptrStartY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (this.selected !== null) {
        // 고른 것이 있으면 끌기 = 던질 방향 정하기 (이동 아님)
        if (dist > DRAG_PX) {
          this._ptrDrag = true;
          const r1 = canvas.getBoundingClientRect();
          const k = WORLD_W / r1.width;
          this.aimDrag = { x: this._ptrWorldX, y: this._ptrWorldY, ax: dx * k, ay: dy * k };
        }
        e.preventDefault();
        return;
      }
      if (!this._ptrDrag && dist > DRAG_PX) {
        this._ptrDrag = true;
        this.joystickActive = true;
        const wr = (this._wrapper ?? canvas).getBoundingClientRect();
        this.joystickContainer.visible = true;
        this.joystickContainer.x = ((this._ptrStartX - wr.left) / wr.width) * UI_W;
        this.joystickContainer.y = ((this._ptrStartY - wr.top) / wr.height) * UI_H;
      }
      if (!this._ptrDrag) return;
      if (dist > JOY_MAX) { dx = (dx / dist) * JOY_MAX; dy = (dy / dist) * JOY_MAX; }
      this.joystickDX = dx / JOY_MAX;
      this.joystickDY = dy / JOY_MAX;
      this.joystickKnob.x = (dx / JOY_MAX) * 50;
      this.joystickKnob.y = (dy / JOY_MAX) * 50;
      e.preventDefault();
    };
    this._ptrUp = (e) => {
      if (e.pointerId !== this._ptrId) return;
      this._ptrId = null;
      const wasDrag = this._ptrDrag;
      this._ptrDrag = false;
      this.joystickActive = false;
      this.joystickDX = 0;
      this.joystickDY = 0;
      this.joystickContainer.visible = false;
      const aim = this.aimDrag;
      this.aimDrag = null;
      if (aim && e.type !== 'pointercancel' && this.selected !== null
        && !this.state.paused && !this.state.gameOver && !this.userPaused) {
        this.throwSelected(aim.x, aim.y, Math.atan2(aim.ay, aim.ax));
        return;
      }
      if (wasDrag || e.type === 'pointercancel') return;
      if (performance.now() - this._ptrStartT > 450) return;
      if (this.state.paused || this.state.gameOver || this.userPaused) return;
      const r = canvas.getBoundingClientRect();
      const wx = ((e.clientX - r.left) / r.width) * WORLD_W;
      const wy = ((e.clientY - r.top) / r.height) * WORLD_H;
      if (this.selected !== null) this.throwSelected(wx, wy);
      else this.snipeAt(wx, wy);
    };
    this._wheel = (e) => {
      if (Math.abs(e.deltaY) < 1) return;
      this.zoomOut = e.deltaY > 0;
      e.preventDefault();
    };
    canvas.addEventListener('pointerdown', this._ptrDown);
    window.addEventListener('pointermove', this._ptrMove, { passive: false });
    window.addEventListener('pointerup', this._ptrUp);
    window.addEventListener('pointercancel', this._ptrUp);
    canvas.addEventListener('wheel', this._wheel, { passive: false });
  }

  private _joystickCanvas: HTMLCanvasElement | null = null;
  private _ptrDown!: (e: PointerEvent) => void;
  private _ptrMove!: (e: PointerEvent) => void;
  private _ptrUp!: (e: PointerEvent) => void;
  private _wheel!: (e: WheelEvent) => void;
  private _ptrId: number | null = null;
  private _ptrStartX = 0;
  private _ptrStartY = 0;
  private _ptrStartT = 0;
  private _ptrDrag = false;
  private _ptrWorldX = 0;
  private _ptrWorldY = 0;

  private setupInput() {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      this.keys.add(key);
      // 스페이스 = 확대/축소 전환
      if (e.code === 'Space' && !e.repeat) { this.zoomOut = !this.zoomOut; e.preventDefault(); return; }

      // DEV: shift + 1~6 특정 보스 직접 소환 (dev 모드에서만)
      if (this.devMode && e.shiftKey && e.code.startsWith('Digit')) {
        const digit = e.code.slice(5);
        const bossMap: Record<string, EnemyType> = {
          '1': 'boss_water',  '2': 'boss_fire',   '3': 'boss_earth',
          '4': 'boss_electric', '5': 'boss_light', '6': 'boss_dark',
        };
        const bt = bossMap[digit];
        if (bt) { this.devSpawnSpecificBoss(bt); return; }
      }

      // 액티브 스킬 발동 (1~6)
      if (key === '1') this.tryFireSkill('water_tidal');
      else if (key === '2') this.tryFireSkill('fire_inferno');
      else if (key === '3') this.tryFireSkill('earth_quake');
      else if (key === '4') this.tryFireSkill('electric_storm');
      else if (key === '5') this.tryFireSkill('light_judgment');
      else if (key === '6') this.tryFireSkill('dark_abyss');

      // DEV 전용 핫키 (dev 모드에서만 — production 빌드에서는 ?test=1 자체가 차단됨)
      else if (this.devMode && key === 'n') this.devSpawnNextBoss();
      else if (this.devMode && key === 'k') this.devKillAllBosses();
      else if (this.devMode && key === 'l') this.devLevelUp();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.key.toLowerCase());
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    // Store for cleanup
    this._keyDown = onKeyDown;
    this._keyUp = onKeyUp;
  }

  private _keyDown!: (e: KeyboardEvent) => void;
  private _keyUp!: (e: KeyboardEvent) => void;

  private gameLoop = () => {
    if (this.destroyed) return;
    if (this.devMode) this.perfFrameStart();
    if (this.state.gameOver) return;
    if (this.state.paused || this.userPaused) {
      this.render();
      return;
    }

    this.state.frameCount++;
    this.updatePlayer();
    this.updateWave();
    if (!this.devMode || this.devSpawning) spawnWaveEnemies(this.state);
    updateEnemies(this.state.enemies, this.state.player.x, this.state.player.y);
    this.updateWalls();
    this.updateDefense();
    this.updateBossBehavior();
    this.autoAttack();
    activateAllWeapons(this.state);
    updateWeaponEffects(this.state);
    updateProjectiles(this.state.projectiles);
    this.updateEnemyProjectiles();
    updateParticles(this.state.particles);
    this.handleCollisions();
    this.checkLevelUp();
    this.updateCombo();
    this.updateLevelUpText();
    this.updateSkills();
    updateCamera(this.state);
    // 카메라 업데이트 후 이펙트 갱신 (GLSL 필터와 Graphics 좌표 동기화)
    this.effectManager.updateCamera(this.state.cameraX, this.state.cameraY);
    this.effectManager.update(1);
    this.snapshotHp();
    this.updateElementEffects();
    this.applyBuffs();
    if (this.devMode && this.devInvincible) this.state.player.hp = this.state.player.maxHp;
    // 어떤 경로로든 체력이 바닥나면 게임 종료 (보스 탄, 지속 피해 등 포함)
    if (this.state.player.hp <= 0 && !this.state.gameOver) {
      this.state.player.hp = 0;
      this.state.gameOver = true;
      showGameOver(this.gameOverOverlay, this.state, () => this.restart());
    }
    if (!this.devMode) { this.render(); return; }
    const tLogic = performance.now();
    this._perfLogicMs = tLogic - this._perfLoopT0;
    this.render();
    this._perfPrepMs = performance.now() - tLogic;
  };

  /** Public skill trigger — used by React touch buttons + keyboard handler. */
  fireSkill(id: SkillId): void {
    if (this.state.gameOver || this.state.paused || this.userPaused) return;
    this.tryFireSkill(id);
  }

  // ── 액티브 스킬 시스템 ──
  private tryFireSkill(id: SkillId) {
    const slot = this.state.player.skills[id];
    if (!slot.unlocked) return;
    if (slot.cooldown > 0) return;
    const sv = this.syncSkillView();

    if (id === 'water_tidal') {
      this.tidalWaveSkill.start(sv.x, sv.y, sv.w, sv.h);
      slot.cooldown = slot.maxCooldown;
    } else if (id === 'fire_inferno') {
      this.infernoSkill.start(sv.x, sv.y, sv.w, sv.h);
      slot.cooldown = slot.maxCooldown;
    } else if (id === 'earth_quake') {
      this.earthquakeSkill.start(this.state.player.x, this.state.player.y);
      slot.cooldown = slot.maxCooldown;
    } else if (id === 'electric_storm') {
      this.thunderStormSkill.start(sv.x, sv.y, sv.w, sv.h);
      slot.cooldown = slot.maxCooldown;
    } else if (id === 'light_judgment') {
      this.lightJudgmentSkill.start(
        this.state.enemies,
        sv.x,
        sv.y,
        sv.w,
        sv.h,
      );
      slot.cooldown = slot.maxCooldown;
    } else if (id === 'dark_abyss') {
      this.abyssSkill.start(
        this.state.enemies,
        sv.x,
        sv.y,
        sv.w,
        sv.h,
      );
      slot.cooldown = slot.maxCooldown;
    }
  }

  /**
   * 필살기 범위 = 확대 화면 크기(전장의 1/4). 축소해서 보고 있어도 내 주변 확대 화면 기준.
   * 전장 전체를 범위로 잡으면 적 수천 마리가 한꺼번에 대상이 되어 렉이 걸린다.
   */
  private syncSkillView() {
    let v = this.view;
    if (this.zoomT !== 0) {
      const w = WORLD_W / 2;
      const h = WORLD_H / 2;
      const p = this.state.player;
      v = {
        x: Math.max(0, Math.min(WORLD_W - w, p.x - w / 2)),
        y: Math.max(0, Math.min(WORLD_H - h, p.y - h * 0.55)),
        w, h,
      };
    }
    this.skillLayer.position.set(v.x, v.y);
    return v;
  }

  private updateSkills() {
    const skills = this.state.player.skills;
    for (const key in skills) {
      const s = skills[key as SkillId];
      if (s.cooldown > 0) s.cooldown--;
    }
    const sv = this.syncSkillView();

    // 물 스킬 업데이트 + 데미지 판정
    if (this.tidalWaveSkill.isActive()) {
      this.tidalWaveSkill.update(
        1,
        this.state.enemies,
        this.state.particles,
        sv.x,
        sv.y,
        sv.w,
        sv.h,
        (idx) => this.killEnemy(idx),
      );
    }

    // 불 스킬 업데이트 + 연쇄 폭발 판정
    if (this.infernoSkill.isActive()) {
      this.infernoSkill.update(
        1,
        this.state.enemies,
        this.state.particles,
        sv.x,
        sv.y,
        sv.w,
        sv.h,
        (idx) => this.killEnemy(idx),
      );
    }

    // 흙 스킬 업데이트 + 균열 + 3연타 폭발 판정
    if (this.earthquakeSkill.isActive()) {
      this.earthquakeSkill.update(
        1,
        this.state.enemies,
        this.state.particles,
        sv.x,
        sv.y,
        sv.w,
        sv.h,
        (idx) => this.killEnemy(idx),
        (frames) => {
          this.state.shakeFrames = Math.max(this.state.shakeFrames, frames);
        },
      );
    }

    // 전기 스킬 업데이트 + 번개/체인 판정
    if (this.thunderStormSkill.isActive()) {
      this.thunderStormSkill.update(
        1,
        this.state.enemies,
        this.state.particles,
        sv.x,
        sv.y,
        sv.w,
        sv.h,
        (idx) => this.killEnemy(idx),
      );
    }

    // 빛 스킬 업데이트 + 일제 심판 판정
    if (this.lightJudgmentSkill.isActive()) {
      this.lightJudgmentSkill.update(
        1,
        this.state.enemies,
        this.state.particles,
        sv.x,
        sv.y,
        sv.w,
        sv.h,
        (idx) => this.killEnemy(idx),
      );
    }

    // 암흑 스킬 업데이트 + 시간 정지 + 중력 수렴 판정
    if (this.abyssSkill.isActive()) {
      this.abyssSkill.update(
        1,
        this.state.enemies,
        this.state.particles,
        sv.x,
        sv.y,
        sv.w,
        sv.h,
        (idx) => this.killEnemy(idx),
      );
    }
  }

  // ── 보스 AI — 속성별 다채로운 공격 패턴 + 난이도 스케일링 ──
  private updateBossBehavior() {
    const { enemies, player } = this.state;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e.active) continue;
      if (!isBossType(e.type)) continue;

      e.bossAttackTimer = (e.bossAttackTimer ?? 120) - 1;
      if (e.bossAttackTimer > 0) continue;

      // 난이도 팩터: 보스 큐를 몇 번 돌았는지 (0=첫 사이클)
      //   - 쿨다운 감소, 대미지/발사 수 증가
      const cycle = Math.floor(Math.max(0, this._bossQueueIndex - 1) / this._bossQueue.length);
      const diff = 1 + cycle * 0.45;                         // 대미지/개수 스케일
      const cdBase = 140;                                    // 기본 쿨다운 (frames)
      const cd = Math.max(50, Math.floor(cdBase - cycle * 18));

      // 공격 패턴 랜덤 선택 (속성별 헬퍼 내부에서 처리)
      switch (e.type) {
        case 'boss_water':    this.bossAttackWater(e, player, diff); break;
        case 'boss_fire':     this.bossAttackFire(e, player, diff); break;
        case 'boss_earth':    this.bossAttackEarth(e, player, diff); break;
        case 'boss_electric': this.bossAttackElectric(e, player, diff); break;
        case 'boss_light':    this.bossAttackLight(e, player, diff); break;
        case 'boss_dark':     this.bossAttackDark(e, player, diff); break;
        default: break;
      }

      e.bossAttackTimer = cd;
    }
  }

  /** 별자리 재단 헬퍼 — (cx, cy) 기준 반경 내 가장 가까운 적 N마리 (제외 idx 지원) */
  private findClosestEnemies(
    cx: number, cy: number,
    range: number, count: number,
    exclude?: Set<number>,
  ): Array<{ idx: number; d2: number }> {
    const range2 = range * range;
    const picks: Array<{ idx: number; d2: number }> = [];
    const candidates = this.spatialHash.query(cx, cy, range * 2, range * 2, this.state.enemies.length);
    for (let ci = 0; ci < candidates.length; ci++) {
      const i = candidates[ci];
      if (exclude && exclude.has(i)) continue;
      const e = this.state.enemies[i];
      if (!e.active) continue;
      const dx = e.x - cx;
      const dy = e.y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 > range2) continue;
      picks.push({ idx: i, d2 });
    }
    picks.sort((a, b) => a.d2 - b.d2);
    return picks.slice(0, count);
  }

  /** 풀에서 비활성 투사체 획득 (없으면 null) */
  private acquireEnemyProjectile(): EnemyProjectileState | null {
    for (const pr of this.state.enemyProjectiles) {
      if (!pr.active) return pr;
    }
    return null;
  }

  /** 공통 helper — 기본값으로 투사체 초기화 후 variant 세팅 */
  private initProjectile(
    pr: EnemyProjectileState,
    x: number, y: number,
    vx: number, vy: number,
    radius: number, damage: number, life: number, color: number,
    variant?: EnemyProjectileState['variant'],
  ) {
    pr.x = x; pr.y = y;
    pr.vx = vx; pr.vy = vy;
    pr.radius = radius;
    pr.damage = damage;
    pr.life = life;
    pr.color = color;
    pr.active = true;
    pr.variant = variant;
    pr.delay = undefined;
    pr.travelFramesLeft = undefined;
    pr.orbitalReleaseAt = undefined;
    pr.originX = undefined;
    pr.originY = undefined;
    pr.targetX = undefined;
    pr.targetY = undefined;
    pr.orbitRadius = undefined;
    pr.homing = undefined;
    pr.spinAngle = undefined;
    pr.spinSpeed = undefined;
    // pool 재사용 시 stale wave/expire 방지
    pr.waveBaseVx = undefined;
    pr.waveBaseVy = undefined;
    pr.wavePerpX = undefined;
    pr.wavePerpY = undefined;
    pr.waveAmp = undefined;
    pr.wavePhase = undefined;
    pr.wavePhaseSpeed = undefined;
    pr.onExpireSpawnCount = undefined;
    pr.onExpireSpawnSpeed = undefined;
    pr.onExpireSpawnLife = undefined;
    pr.onExpireSpawnRadius = undefined;
    pr.onExpireSpawnDamage = undefined;
    pr.onExpireSpawnColor = undefined;
    pr.onExpireSpawnVariant = undefined;
  }

  // ── Phase Resonator (물 보스) ──
  // A. Resonance Pulse     : 미니 atom 1개 (core + 궤도 + 전자 + hex frame + log-spiral trail)
  // B. Harmonic Wave Array : 5~7 sine-undulating beam + splash + 위상 간섭
  // C. Tidal Mesh Field    : 예고 → expanding ring-to-ring fan triangulation mesh AOE
  private bossAttackWater(e: EnemyState, player: PlayerState, diff: number) {
    const roll = Math.random();
    const dx = player.x - e.x;
    const dy = player.y - e.y;
    const base = Math.atan2(dy, dx);

    if (roll < 0.40) {
      // A. Resonance Pulse — 1개의 미니 Phase Resonator atom.
      //    공 아님 — 궤도·전자·hex frame까지 전부 보스 silhouette 축소판.
      const pr = this.acquireEnemyProjectile(); if (!pr) return;
      const spd = 2.4;
      this.initProjectile(pr, e.x, e.y,
        Math.cos(base) * spd, Math.sin(base) * spd,
        18, 22 * diff, 210, 0x0ea5e9, 'water_resonance_pulse');
      pr.spinAngle = base; // 진행 방향 저장 (trail 역산용)

    } else if (roll < 0.75) {
      // B. Phase Helix — 3 미니 Phase Resonator atom이 baseline 주위로 브레이딩.
      //    각자 120° 위상 엇갈림 → 서로 교차하며 helix 형성. 직선 X.
      const n = 3;
      const speed = 3.4;
      const baseVx = Math.cos(base) * speed;
      const baseVy = Math.sin(base) * speed;
      const perpX = -Math.sin(base);
      const perpY =  Math.cos(base);
      for (let k = 0; k < n; k++) {
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        this.initProjectile(pr, e.x, e.y, baseVx, baseVy,
          12, 14 * diff, 170, 0x3b82f6, 'water_harmonic_beam');
        pr.waveBaseVx = baseVx;
        pr.waveBaseVy = baseVy;
        pr.wavePerpX = perpX;
        pr.wavePerpY = perpY;
        pr.waveAmp = 78;                          // 큰 진폭 — 가시성 + 교차
        pr.wavePhase = (k / n) * Math.PI * 2;     // 120° 엇갈림 (braiding)
        pr.wavePhaseSpeed = 0.16;
        pr.spinAngle = base;                      // 진행 방향 (trail 역산)
      }

    } else {
      // C. Tidal Mesh Field — 보스에서 target으로 비행 → 도착 후 preview → mesh AOE.
      //    delay=115 (비행 35 + preview 60 + flash 20).
      const TRAVEL = 35;
      const TOTAL_DELAY = 95; // 비행+정지 preview 합친 delay
      const tx = player.x, ty = player.y;
      const ddx = tx - e.x, ddy = ty - e.y;
      const vxCast = ddx / TRAVEL;
      const vyCast = ddy / TRAVEL;
      const pr = this.acquireEnemyProjectile(); if (!pr) return;
      this.initProjectile(pr, e.x, e.y,
        vxCast, vyCast,
        62, 22 * diff, 115, 0x2563eb, 'water_tidal_preview');
      pr.delay = TOTAL_DELAY;
      pr.travelFramesLeft = TRAVEL; // 35 프레임 동안 비행 → 정지
      pr.onExpireSpawnCount = 1;
      pr.onExpireSpawnSpeed = 0;
      pr.onExpireSpawnLife = 70;
      pr.onExpireSpawnRadius = 110;
      pr.onExpireSpawnDamage = 20 * diff;
      pr.onExpireSpawnColor = 0x0ea5e9;
      pr.onExpireSpawnVariant = 'water_tidal_mesh';
    }
  }

  // ── Plasma Fusor (불 보스) ──
  // A. Plasma Whip         : 1개 미니 Plasma Star, spinSpeed로 큰 곡선 호 (옆에서 휘어 들어감)
  // B. Twin Comet Cross    : 2개가 양쪽에서 곡선 진입해 플레이어 지점에서 교차
  // C. Supernova           : 보스→target 비행 → 수축 링 (밖→안) → radial flame ray burst
  private bossAttackFire(e: EnemyState, player: PlayerState, diff: number) {
    const roll = Math.random();
    const dx = player.x - e.x;
    const dy = player.y - e.y;
    const base = Math.atan2(dy, dx);

    if (roll < 0.40) {
      // A. Plasma Whip — 1개 미니 Plasma Star가 옆에서 크게 휘어 들어옴.
      //    초기각 = base ± 0.75rad(~43°) 벗어남 → spinSpeed로 곡률 → 플레이어 쪽 휘어감.
      const pr = this.acquireEnemyProjectile(); if (!pr) return;
      const sideSign = Math.random() < 0.5 ? 1 : -1;
      const initAng = base + 0.75 * sideSign;
      const spd = 4.0;
      this.initProjectile(pr, e.x, e.y,
        Math.cos(initAng) * spd, Math.sin(initAng) * spd,
        18, 24 * diff, 150, 0xf97316, 'fire_plasma_pulse');
      pr.spinAngle = initAng;
      pr.spinSpeed = -sideSign * 0.014;  // 플레이어 쪽으로 휘어감

    } else if (roll < 0.75) {
      // B. Twin Comet Cross — 2발이 양쪽에서 곡선 진입 → 플레이어 지점에서 교차.
      //    spinSpeed 반대 방향 → 서로 converge.
      for (let k = 0; k < 2; k++) {
        const sideSign = (k === 0) ? 1 : -1;
        const initAng = base + 0.55 * sideSign;
        const spd = 3.6;
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        this.initProjectile(pr, e.x, e.y,
          Math.cos(initAng) * spd, Math.sin(initAng) * spd,
          13, 16 * diff, 155, 0xea580c, 'fire_solar_flare');
        pr.spinAngle = initAng;
        pr.spinSpeed = -sideSign * 0.011;
      }

    } else {
      // C. Solar Pursuit — 1 큰 homing 플라즈마 orb, 느리게 플레이어 추적.
      //    구조적 차별: A는 곡선 whip, B는 곡선 교차, C는 추적 (spin 없음).
      const pr = this.acquireEnemyProjectile(); if (!pr) return;
      const spd = 2.2;   // 느리지만 끈질기게 쫓아옴
      this.initProjectile(pr, e.x, e.y,
        Math.cos(base) * spd, Math.sin(base) * spd,
        22, 26 * diff, 220, 0xdc2626, 'fire_plasma_pulse');
      pr.homing = true;
    }
  }

  // ── Planet Earth (흙 보스) ──
  // A. Orbital Meteor    : 보스 주위 반회전 선회 → 탈출해서 플레이어 쪽 직진
  // B. Tectonic Cleave   : 플레이어 좌우에서 crystal wall 2개 접근 (수렴 압착)
  // C. Seismic Quake     : 플레이어 위치 → branching crack network → crystal pillar burst
  private bossAttackEarth(e: EnemyState, player: PlayerState, diff: number) {
    const roll = Math.random();
    const dx = player.x - e.x;
    const dy = player.y - e.y;
    const base = Math.atan2(dy, dx);

    if (roll < 0.40) {
      // A. Orbital Meteor — 보스 주위 접선 방향 시작 → 궤도 도는 동안 플레이어 쪽으로 선회 →
      //    orbitalReleaseAt 만료 시 탈출해서 직진.
      const pr = this.acquireEnemyProjectile(); if (!pr) return;
      const sideSign = Math.random() < 0.5 ? 1 : -1;
      const tangentAng = base + (Math.PI / 2) * sideSign; // 보스 기준 접선 방향
      const spd = 3.4;
      this.initProjectile(pr, e.x, e.y,
        Math.cos(tangentAng) * spd, Math.sin(tangentAng) * spd,
        17, 22 * diff, 175, 0xb45309, 'earth_orbital_meteor');
      pr.spinAngle = tangentAng;
      pr.spinSpeed = -sideSign * 0.048;   // 타이트 궤도 (반경 ≈ 71px)
      pr.orbitalReleaseAt = 42;           // 42 프레임 후 spinSpeed=0 (궤도 탈출)

    } else if (roll < 0.75) {
      // B. Tectonic Cleave — 플레이어 좌우 220px 떨어진 곳에서 벽 2개 spawn → 서로 접근.
      //    수렴 압착.
      const WALL_OFFSET = 220;
      const perpX = -Math.sin(base);
      const perpY =  Math.cos(base);
      for (let k = 0; k < 2; k++) {
        const sideSign = (k === 0) ? 1 : -1;
        const wx = player.x + perpX * WALL_OFFSET * sideSign;
        const wy = player.y + perpY * WALL_OFFSET * sideSign;
        // 이동 방향: 플레이어 쪽 (perpendicular 반대)
        const moveX = -perpX * sideSign;
        const moveY = -perpY * sideSign;
        const spd = 2.3;
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        this.initProjectile(pr, wx, wy,
          moveX * spd, moveY * spd,
          18, 22 * diff, 115, 0xd97706, 'earth_tectonic_wall');
        pr.spinAngle = Math.atan2(moveY, moveX); // 벽 이동 방향 기억 (렌더 방향용)
      }

    } else {
      // C. Crystal Barrage — 3 mini Planet이 V 형태로 전방 확산 (궤도 X, 직진).
      //    구조적 차별: A는 1 tangent 궤도, B는 2 wall 수렴, C는 3 V spread.
      const spd = 3.0;
      for (let k = -1; k <= 1; k++) {
        const ang = base + k * 0.15;
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        this.initProjectile(pr, e.x, e.y,
          Math.cos(ang) * spd, Math.sin(ang) * spd,
          13, 16 * diff, 165, 0xb45309, 'earth_orbital_meteor');
      }
    }
  }

  // ── Tesla Nucleus (전기 보스) ──
  // A. Chain Strike Cascade : 보스에서 **랜덤 방향**으로 5 node 연쇄 (조준 X, 피할 수 있음)
  // B. Arc Rail             : 보스에서 **랜덤 카디널 방향** 정지 선 (조준 X)
  // C. Dual Terminal        : player 양옆 pole + arcing (close-combat punish, 긴 preview)
  private bossAttackElectric(e: EnemyState, player: PlayerState, diff: number) {
    const roll = Math.random();
    const dx = player.x - e.x;
    const dy = player.y - e.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const dirX = dx / dist, dirY = dy / dist;

    if (roll < 0.40) {
      // A. Chain Strike Cascade — 보스→player 경로 5 node. 시작점/끝점 모두 plate로 먼저 표시,
      //    delay 끝나면 prev→current 사이로 전기 흘려서 hit. 피하려면 경로 밖으로 이동.
      const CHAIN_N = 5;
      let prevX = e.x, prevY = e.y;
      for (let k = 0; k < CHAIN_N; k++) {
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        const frac = (k + 1) / CHAIN_N;
        const nx = e.x + dx * frac;
        const ny = e.y + dy * frac;
        const delayK = 30 + k * 12;             // 30, 42, 54, 66, 78 (peak 1.3s)
        this.initProjectile(pr, nx, ny, 0, 0,
          16, 16 * diff, delayK + 24, 0x6d28d9, 'electric_chain_strike');
        pr.delay = delayK;
        pr.originX = prevX;
        pr.originY = prevY;
        prevX = nx; prevY = ny;
      }

    } else if (roll < 0.75) {
      // B. Arc Rail — 보스→player 너머 경로. 시작점(보스) + 끝점(player 너머) plate로 먼저 표시.
      //    delay 끝나면 두 점 사이로 전기 흘려서 라인 전체 hit. 피하려면 라인 밖으로 이동.
      const RAIL_LEN = dist + 220;
      const endX = e.x + dirX * RAIL_LEN;
      const endY = e.y + dirY * RAIL_LEN;
      const fracs = [0.30, 0.55, 0.85];
      for (let k = 0; k < fracs.length; k++) {
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        const px = e.x + dirX * RAIL_LEN * fracs[k];
        const py = e.y + dirY * RAIL_LEN * fracs[k];
        this.initProjectile(pr, px, py, 0, 0,
          16, 20 * diff, 84, 0x6d28d9, 'electric_arc_rail');
        pr.delay = 60;
        pr.originX = e.x;
        pr.originY = e.y;
        pr.targetX = endX;
        pr.targetY = endY;
      }

    } else {
      // C. Dual Terminal — player 조준 (근접 전투 punish). preview 75f (1.25s).
      const perpX = -dirY, perpY = dirX;
      const POLE_OFFSET = 130;
      const poleAx = player.x + perpX * POLE_OFFSET;
      const poleAy = player.y + perpY * POLE_OFFSET;
      const poleBx = player.x - perpX * POLE_OFFSET;
      const poleBy = player.y - perpY * POLE_OFFSET;
      // Pole A (arcing 선 담당)
      const prA = this.acquireEnemyProjectile(); if (!prA) return;
      this.initProjectile(prA, poleAx, poleAy, 0, 0,
        18, 16 * diff, 99, 0x6d28d9, 'electric_dual_terminal');
      prA.delay = 75;
      prA.targetX = poleBx;
      prA.targetY = poleBy;
      // Pole B (hit zone만)
      const prB = this.acquireEnemyProjectile(); if (!prB) return;
      this.initProjectile(prB, poleBx, poleBy, 0, 0,
        18, 16 * diff, 99, 0x6d28d9, 'electric_dual_terminal');
      prB.delay = 75;
      // 가운데 hit zone (player 조준 위치)
      const prMid = this.acquireEnemyProjectile(); if (!prMid) return;
      this.initProjectile(prMid, player.x, player.y, 0, 0,
        20, 22 * diff, 99, 0x6d28d9, 'electric_dual_terminal');
      prMid.delay = 75;
      prMid.originX = undefined;
      prMid.targetX = undefined;
    }
  }

  // ── Photon Core (빛 보스) ──
  // A. Stellar Convergence : 24 photon mote가 보스로 나선 수렴 → 단일 고출력 레이저
  // B. Prism Cascade       : 보스 양옆에 3 emitter → 동시 평행 레이저 발사
  // C. Stellar Collapse    : 플레이어 잠금점 주위 링 모트 → 중심으로 돌진
  private bossAttackLight(e: EnemyState, player: PlayerState, diff: number) {
    const roll = Math.random();
    const dx = player.x - e.x;
    const dy = player.y - e.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const dirX = dx / dist, dirY = dy / dist;

    if (roll < 0.40) {
      // A. Stellar Convergence
      //    Telegraph: 40 photon mote가 반경 150~290 링에서 보스로 나선 수렴.
      //      shrinkRate / 초기 반경 / spinSpeed 전부 mote별 무작위 → 연속 스트림 감각.
      //      rotating prism anchor가 보스 위치에서 코어 형성.
      //    Strike: 보스→player 방향 단일 laser, 축 위 4 hit point (첫 projectile이 빔 렌더).
      const CHARGE = 90;
      const BEAM_LEN = dist + 640;                 // player 너머까지 관통
      const endX = e.x + dirX * BEAM_LEN;
      const endY = e.y + dirY * BEAM_LEN;

      // boss 위치 anchor (rotating prism core, visual only)
      const prA = this.acquireEnemyProjectile(); if (prA) {
        this.initProjectile(prA, e.x, e.y, 0, 0,
          26, 0, CHARGE, 0xca8a04, 'light_convergence_anchor');
        prA.delay = CHARGE;
      }

      // photon mote 스트림 — 40개, 각자 초기 반경/감쇠율/자전속도 무작위
      const MOTES = 40;
      for (let k = 0; k < MOTES; k++) {
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        const ang = Math.random() * Math.PI * 2;
        const r0 = 150 + Math.random() * 140;       // 150~290 — 넓은 초기 범위
        const sx = e.x + Math.cos(ang) * r0;
        const sy = e.y + Math.sin(ang) * r0;
        this.initProjectile(pr, sx, sy, 0, 0,
          5, 0, CHARGE, 0xca8a04, 'light_convergence_mote');  // damage 0
        pr.delay = CHARGE;
        pr.originX = e.x;
        pr.originY = e.y;
        pr.spinAngle = ang;
        pr.spinSpeed = 0.035 + Math.random() * 0.060;  // 자전 — mote별 다름
        pr.orbitRadius = r0;
        // shrinkRate 0.948~0.976 — 낮을수록 빠르게 수렴(조기 도착), 높을수록 느리게(늦게 도착)
        pr.shrinkRate = 0.948 + Math.random() * 0.028;
      }

      // 4 hit point along beam line (frac 0.25~0.81)
      const HIT_POINTS = 4;
      for (let k = 0; k < HIT_POINTS; k++) {
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        const frac = 0.25 + (k / HIT_POINTS) * 0.72;
        const hx = e.x + dirX * BEAM_LEN * frac;
        const hy = e.y + dirY * BEAM_LEN * frac;
        this.initProjectile(pr, hx, hy, 0, 0,
          30, 22 * diff, CHARGE + 22, 0xca8a04, 'light_convergence_beam');
        pr.delay = CHARGE;
        pr.originX = e.x;
        pr.originY = e.y;
        pr.targetX = endX;
        pr.targetY = endY;
      }

    } else if (roll < 0.75) {
      // B. Prism Cascade
      //    Telegraph: 3 emitter mote가 보스→player 축에 수직 offset (-94, 0, +94)로 떠 있음.
      //    Strike: 3개가 동시에 player 방향으로 평행 laser 발사.
      const CHARGE = 55;
      const BEAM_LEN = dist + 520;
      const perpX = -dirY, perpY = dirX;
      const OFFSETS = [-94, 0, 94];
      const beamAng = Math.atan2(dirY, dirX);

      for (const off of OFFSETS) {
        const ox = e.x + perpX * off;
        const oy = e.y + perpY * off;
        const ex = ox + dirX * BEAM_LEN;
        const ey = oy + dirY * BEAM_LEN;

        // emitter mote (damage 0 — strike 중 beam 렌더링 담당)
        const pm = this.acquireEnemyProjectile(); if (!pm) break;
        this.initProjectile(pm, ox, oy, 0, 0,
          10, 0, CHARGE + 22, 0xca8a04, 'light_prism_mote');
        pm.delay = CHARGE;
        pm.originX = e.x;                            // 보스 side (thin 뼈대 선)
        pm.originY = e.y;
        pm.targetX = ex;                             // beam 끝 (strike 시 렌더)
        pm.targetY = ey;
        pm.spinAngle = beamAng;                      // beam 방향

        // 3 hit point per beam (beam 축 위)
        for (let k = 0; k < 3; k++) {
          const pr = this.acquireEnemyProjectile(); if (!pr) break;
          const frac = 0.30 + k * 0.26;              // 0.30, 0.56, 0.82
          const hx = ox + dirX * BEAM_LEN * frac;
          const hy = oy + dirY * BEAM_LEN * frac;
          this.initProjectile(pr, hx, hy, 0, 0,
            22, 16 * diff, CHARGE + 22, 0xca8a04, 'light_prism_beam');
          pr.delay = CHARGE;
          pr.originX = ox;
          pr.originY = oy;
        }
      }

    } else {
      // C. Stellar Collapse
      //    Telegraph: 플레이어 위치 잠금. 반경 240 링에 10 photon mote 배치 (회전 대기).
      //    Strike: 모트 전부 동시에 중심으로 돌진 (각자 hit 투사체 + 꼬리).
      const CHARGE = 80;
      const RING_R = 240;
      const NODES = 10;
      const rotJit = Math.random() * Math.PI * 2;
      const lockX = player.x;
      const lockY = player.y;
      const STRIKE_FRAMES = 20;                      // 표준 cap
      const vspd = RING_R / STRIKE_FRAMES;           // 20f에 중심 도달

      // anchor (ring outline + lockpoint crosshair, visual only)
      const pa = this.acquireEnemyProjectile(); if (pa) {
        this.initProjectile(pa, lockX, lockY, 0, 0,
          RING_R, 0, CHARGE, 0xca8a04, 'light_collapse_anchor');
        pa.delay = CHARGE;
      }

      for (let k = 0; k < NODES; k++) {
        const ang = rotJit + (k / NODES) * Math.PI * 2;
        const sx = lockX + Math.cos(ang) * RING_R;
        const sy = lockY + Math.sin(ang) * RING_R;
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        // strike 시 적용될 velocity — 중심 방향
        this.initProjectile(pr, sx, sy,
          -Math.cos(ang) * vspd, -Math.sin(ang) * vspd,
          18, 16 * diff, CHARGE + STRIKE_FRAMES + 4, 0xca8a04, 'light_collapse_mote');
        pr.delay = CHARGE;
        pr.originX = lockX;                          // lockpoint 참조
        pr.originY = lockY;
        pr.spinAngle = ang;                          // radial 방향 저장 (render용)
      }
    }
  }

  // ── Event Horizon (암흑 보스) ──
  // A. Accretion Jet     : 짧은 wind-up 후 12발 log-spiral로 바깥 분출 (coil 모티프 역전)
  // B. Spacetime Rift    : 보스→플레이어 너머 직선 rift, 찢어진 seam + mesh fragment
  // C. Event Horizon Pulse: 보스 중심 expanding mesh ring shockwave
  private bossAttackDark(e: EnemyState, player: PlayerState, diff: number) {
    const roll = Math.random();
    const dx = player.x - e.x;
    const dy = player.y - e.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const dirX = dx / dist, dirY = dy / dist;

    if (roll < 0.40) {
      // A. Accretion Jet — 40f wind-up → 12 projectile이 log-spiral로 바깥 분출.
      //    per-frame: orbitRadius *= 1.022 (확장), spinAngle += spinSpeed.
      //    coil 방향(좌/우)은 spawn마다 랜덤.
      const TELEGRAPH = 40;
      const JET_LIFE = 140;
      const JET_COUNT = 12;
      const rotJit = Math.random() * Math.PI * 2;
      const spinDir = Math.random() < 0.5 ? 1 : -1;

      // wind-up anchor (visual only)
      const pa = this.acquireEnemyProjectile(); if (pa) {
        this.initProjectile(pa, e.x, e.y, 0, 0,
          28, 0, TELEGRAPH, 0x0f172a, 'dark_accretion_anchor');
        pa.delay = TELEGRAPH;
      }

      // 12 jet 투사체 — 각자 다른 launch angle, 같은 spin 방향
      for (let k = 0; k < JET_COUNT; k++) {
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        const ang = rotJit + (k / JET_COUNT) * Math.PI * 2;
        this.initProjectile(pr, e.x, e.y, 0, 0,
          10, 14 * diff, TELEGRAPH + JET_LIFE, 0x0f172a, 'dark_accretion_jet');
        pr.delay = TELEGRAPH;
        pr.originX = e.x;
        pr.originY = e.y;
        pr.spinAngle = ang;
        pr.spinSpeed = spinDir * (0.040 + Math.random() * 0.016);  // 각 jet별 살짝 다름
        pr.orbitRadius = 16 + Math.random() * 10;                   // 초기 반경 16~26
      }

    } else if (roll < 0.70) {
      // B. Spacetime Rift — 보스→플레이어 너머 직선 rift.
      //    4 hit point (첫 projectile = 전체 seam 렌더).
      const RIFT_LEN = dist + 320;
      const endX = e.x + dirX * RIFT_LEN;
      const endY = e.y + dirY * RIFT_LEN;
      const HIT = 4;
      for (let k = 0; k < HIT; k++) {
        const pr = this.acquireEnemyProjectile(); if (!pr) break;
        const frac = 0.22 + (k / HIT) * 0.68;   // 0.22, 0.39, 0.56, 0.73
        const hx = e.x + dirX * RIFT_LEN * frac;
        const hy = e.y + dirY * RIFT_LEN * frac;
        this.initProjectile(pr, hx, hy, 0, 0,
          28, 20 * diff, 55 + 22, 0x0f172a, 'dark_rift_beam');
        pr.delay = 55;
        pr.originX = e.x;
        pr.originY = e.y;
        pr.targetX = endX;
        pr.targetY = endY;
      }

    } else {
      // C. Mesh Pull — 보스의 시공간 mesh가 바깥으로 펼쳐졌다가 다시 수축하며 플레이어를 끌어당김.
      //    phase = expand(45f) + hold(18f) + contract(55f).
      //    expand/hold 동안 피해 없음 (시각만). contract 동안 pull + 이벤트 호라이즌 범위 hit.
      //    총 life = 118, delay = 63 (expand+hold), contract는 delay 끝나고 life=55 유지.
      const EXPAND = 45;
      const HOLD = 18;
      const CONTRACT = 55;
      const pr = this.acquireEnemyProjectile(); if (!pr) return;
      this.initProjectile(pr, e.x, e.y, 0, 0,
        58, 22 * diff, EXPAND + HOLD + CONTRACT, 0x0f172a, 'dark_mesh_pull');
      pr.delay = EXPAND + HOLD;
      pr.originX = e.x;
      pr.originY = e.y;
    }
  }

  // ── 적 투사체 이동 + 플레이어 충돌 + variant 특수 거동 ──
  private updateEnemyProjectiles() {
    const { enemyProjectiles, player } = this.state;
    const HIT_R = (PLAYER_WIDTH + PLAYER_HEIGHT) / 4 + 10;
    const HIT_R2 = HIT_R * HIT_R;
    for (const pr of enemyProjectiles) {
      if (!pr.active) continue;

      // ── 지연 예고 투사체: delay 동안은 정지, delay=0 되면 폭발 판정 1회 후 소멸 ──
      // (travelFramesLeft가 있으면 delay 중 이동 — traveling preview 패턴) ──
      if (pr.delay !== undefined && pr.delay > 0) {
        pr.delay--;
        pr.life--;
        if (pr.travelFramesLeft !== undefined && pr.travelFramesLeft > 0) {
          pr.x += pr.vx;
          pr.y += pr.vy;
          pr.travelFramesLeft--;
          if (pr.travelFramesLeft === 0) {
            pr.vx = 0; pr.vy = 0;
            pr.travelFramesLeft = undefined;
          }
        }
        // light_convergence_mote: telegraph 동안 origin(보스)으로 나선 수렴 (per-mote shrinkRate)
        if (pr.variant === 'light_convergence_mote' && pr.orbitRadius !== undefined) {
          pr.orbitRadius *= (pr.shrinkRate ?? 0.962);
          pr.spinAngle = (pr.spinAngle ?? 0) + (pr.spinSpeed ?? 0.05);
          pr.x = (pr.originX ?? pr.x) + Math.cos(pr.spinAngle) * pr.orbitRadius;
          pr.y = (pr.originY ?? pr.y) + Math.sin(pr.spinAngle) * pr.orbitRadius;
        }
        if (pr.life <= 0) { pr.active = false; continue; }
        continue;
      }
      if (pr.delay === 0) {
        pr.delay = undefined;
        // 비행-계속형: telegraph 후 자체 궤적으로 장시간 비행. delay-end damage/life cap 스킵,
        //              다음 프레임부터 일반 update 경로가 per-frame hit check 담당.
        if (pr.variant === 'dark_accretion_jet' || pr.variant === 'dark_mesh_pull') {
          continue;
        }
        // 폭발 순간 — 플레이어 범위 내면 피해
        if (player.invincibleFrames <= 0) {
          const ddx = player.x - pr.x;
          const ddy = player.y - pr.y;
          if (ddx * ddx + ddy * ddy < (pr.radius + HIT_R) * (pr.radius + HIT_R)) {
            player.hp -= pr.damage;
            player.invincibleFrames = INVINCIBLE_FRAMES;
          }
        }
        // 폭발 시각 지속 잠시 유지 (life로 컨트롤), 이후 자연 소멸
        pr.life = Math.min(pr.life, 20);
        continue;
      }

      // ── dark_mesh_pull: contract 단계 — 플레이어 끌어당김 + 이벤트 호라이즌 범위 연속 hit ──
      //    projectile 위치(보스)는 고정, life만 55→0 수축 진행도로 해석됨 (렌더는 life 참조).
      //    Pull: quadratic ramp (초반 gentle → 후반 escape velocity 초과) + 1/r 근접 가중.
      if (pr.variant === 'dark_mesh_pull') {
        const ox = pr.originX ?? pr.x;
        const oy = pr.originY ?? pr.y;
        const pdx = ox - player.x;
        const pdy = oy - player.y;
        const pdist = Math.sqrt(pdx * pdx + pdy * pdy) || 1;
        const contractProg = Math.max(0, Math.min(1, 1 - pr.life / 55));
        // 기본 ramp: 1.4 → 4.8 (player speed=2 초과하는 escape-velocity)
        const base = 1.4 + Math.pow(contractProg, 1.6) * 3.4;
        // 근접 가중 (<=180px): 가까울수록 중력 강화 (최대 1.8x)
        const proxMult = 1 + Math.max(0, (180 - pdist) / 180) * 0.8;
        const pullStrength = base * proxMult;
        player.x += (pdx / pdist) * pullStrength;
        player.y += (pdy / pdist) * pullStrength;
        player.x = Math.max(PLAYER_WIDTH, Math.min(WORLD_W - PLAYER_WIDTH, player.x));
        player.y = Math.max(PLAYER_HEIGHT, Math.min(WORLD_H - PLAYER_HEIGHT, player.y));
        // 연속 hit — 이벤트 호라이즌 범위 내면 피해 (invincibleFrames가 도배 방지)
        if (pdist < pr.radius + HIT_R && player.invincibleFrames <= 0) {
          player.hp -= pr.damage;
          player.invincibleFrames = INVINCIBLE_FRAMES;
        }
        pr.life--;
        if (pr.life <= 0) pr.active = false;
        continue;
      }

      // ── 추적(homing) — electric_orb ──
      if (pr.homing) {
        const dx = player.x - pr.x;
        const dy = player.y - pr.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const targetVx = (dx / d) * 2.6;
        const targetVy = (dy / d) * 2.6;
        pr.vx = pr.vx * 0.92 + targetVx * 0.08;
        pr.vy = pr.vy * 0.92 + targetVy * 0.08;
      }

      // ── 회전 궤적 — dark_tendril ──
      // ── orbit-then-escape: orbitalReleaseAt 만료 시 spinSpeed=0 (earth A) ──
      if (pr.orbitalReleaseAt !== undefined) {
        pr.orbitalReleaseAt--;
        if (pr.orbitalReleaseAt <= 0) {
          pr.spinSpeed = 0;
          pr.orbitalReleaseAt = undefined;
        }
      }
      // 자체 회전 (vx/vy 방향 curve) — orbitRadius 세팅되면 orbital path만 따라가므로 skip
      if (pr.orbitRadius === undefined && pr.spinAngle !== undefined && pr.spinSpeed !== undefined) {
        pr.spinAngle += pr.spinSpeed;
        const speed = Math.sqrt(pr.vx * pr.vx + pr.vy * pr.vy) || 1;
        pr.vx = Math.cos(pr.spinAngle) * speed;
        pr.vy = Math.sin(pr.spinAngle) * speed;
      }

      // ── 사인파 이동 — water_wavefront ──
      // 직진 baseV 유지 + 수직 perp 방향으로 sin 오실레이션 위치 가산
      if (pr.wavePhase !== undefined && pr.waveBaseVx !== undefined) {
        const prevPerp = Math.sin(pr.wavePhase) * (pr.waveAmp ?? 0);
        pr.wavePhase += pr.wavePhaseSpeed ?? 0;
        const curPerp  = Math.sin(pr.wavePhase) * (pr.waveAmp ?? 0);
        const dPerp = curPerp - prevPerp;
        // 직진 성분은 baseV로 강제 (vx/vy가 다른 이유로 수정되는 걸 방지)
        pr.vx = pr.waveBaseVx;
        pr.vy = pr.waveBaseVy ?? 0;
        pr.x += (pr.wavePerpX ?? 0) * dPerp;
        pr.y += (pr.wavePerpY ?? 0) * dPerp;
      }

      // dark_accretion_jet: log-spiral outward (orbitRadius 매 프레임 확장)
      if (pr.variant === 'dark_accretion_jet' && pr.orbitRadius !== undefined) {
        pr.orbitRadius *= 1.022;
      }

      // 위치 업데이트 — orbital (origin 중심 원궤도) OR linear.
      if (pr.orbitRadius !== undefined && pr.originX !== undefined && pr.originY !== undefined) {
        pr.spinAngle = (pr.spinAngle ?? 0) + (pr.spinSpeed ?? 0);
        pr.x = pr.originX + pr.orbitRadius * Math.cos(pr.spinAngle);
        pr.y = pr.originY + pr.orbitRadius * Math.sin(pr.spinAngle);
      } else {
        pr.x += pr.vx;
        pr.y += pr.vy;
      }
      pr.life--;
      if (pr.life <= 0) {
        // 소멸 시 radial 서브-투사체 방출 (resonance lock 등)
        if (pr.onExpireSpawnCount && pr.onExpireSpawnCount > 0) {
          const n = pr.onExpireSpawnCount;
          const spd = pr.onExpireSpawnSpeed ?? 3.2;
          const life = pr.onExpireSpawnLife ?? 110;
          const rad = pr.onExpireSpawnRadius ?? 8;
          const dmg = pr.onExpireSpawnDamage ?? 10;
          const col = pr.onExpireSpawnColor ?? pr.color;
          const variant = pr.onExpireSpawnVariant;
          const rot = Math.random() * Math.PI * 2;
          for (let k = 0; k < n; k++) {
            const sub = this.acquireEnemyProjectile();
            if (!sub) break;
            const a = rot + (k / n) * Math.PI * 2;
            this.initProjectile(sub, pr.x, pr.y,
              Math.cos(a) * spd, Math.sin(a) * spd,
              rad, dmg, life, col, variant);
          }
        }
        pr.active = false;
        continue;
      }
      // 플레이어 충돌
      if (player.invincibleFrames <= 0) {
        const dx = player.x - pr.x;
        const dy = player.y - pr.y;
        if (dx * dx + dy * dy < HIT_R2) {
          player.hp -= pr.damage;
          player.invincibleFrames = INVINCIBLE_FRAMES;
          pr.active = false;
        }
      }
    }
  }

  private updatePlayer() {
    const { player } = this.state;
    let dx = 0, dy = 0;

    // Keyboard
    if (this.keys.has('w') || this.keys.has('arrowup')) dy -= 1;
    if (this.keys.has('s') || this.keys.has('arrowdown')) dy += 1;
    if (this.keys.has('a') || this.keys.has('arrowleft')) dx -= 1;
    if (this.keys.has('d') || this.keys.has('arrowright')) dx += 1;

    // Mobile joystick
    if (this.joystickActive) {
      dx += this.joystickDX;
      dy += this.joystickDY;
    }

    if (dx !== 0 || dy !== 0) {
      const len = Math.sqrt(dx * dx + dy * dy);
      dx /= len;
      dy /= len;
      player.x += dx * player.speed;
      player.y += dy * player.speed;
      this.facingX = dx;
      this.facingY = dy;
    }

    // Clamp to world
    player.x = Math.max(PLAYER_WIDTH, Math.min(WORLD_W - PLAYER_WIDTH, player.x));
    player.y = Math.max(PLAYER_HEIGHT, Math.min(WORLD_H - PLAYER_HEIGHT, player.y));

    if (player.invincibleFrames > 0) player.invincibleFrames--;
    if (player.comboTimer > 0) {
      player.comboTimer--;
      if (player.comboTimer <= 0) player.comboCount = 0;
    }
  }

  /** 매 프레임: 슬롯에 있는 원소에 따라 이펙트 활성/위치 갱신 */
  private updateElementEffects() {
    const { player } = this.state;
    const px = player.x;
    const py = player.y;

    // ── 슬롯별 이펙트 ID 계산 (슬롯 변경 시에만 재계산) ──
    if (this._activeEffectsDirty || this._activeEffectsCache === null) {
      const cache = new Set<string>();
      this._weaponIds.clear();
      for (const slot of player.weaponSlots) {
        const filled: ElementType[] = [];
        for (const el of slot.elements) {
          if (el !== null) filled.push(el);
        }
        if (filled.length === 0) continue;
        const uniq = new Set(filled);
        let id: string;
        if (filled.length === 3 && uniq.size === 1) {
          id = `ult:${filled[0]}`;
        } else if (filled.length === 3 && uniq.size === 3) {
          id = `c3:${[...uniq].sort().join(',')}`;
        } else if (uniq.size === 2) {
          id = `c2:${[...uniq].sort().join(',')}`;
        } else {
          id = `s1:${[...uniq][0]}`;
        }
        cache.add(id);
        this._weaponIds.add(id);
      }
      // 전장에 깔린 설치물도 각자 자기 조합 효과를 켠다 (위치는 설치물 자리)
      for (const ins of this.installs) if (!ins.restart) cache.add(ins.id);
      this._activeEffectsCache = cache;
      this._activeEffectsDirty = false;
    }
    const activeEffects = this._activeEffectsCache;

    // 무기 강화(속도·탄수) → 이펙트 안쪽 충전/발사 타이머로 쏘는 발사 조합에 전달
    for (const [id, fx] of FIRE_BUFF_FX) {
      if (activeEffects.has(id)) this.effectManager.setFireBuff(fx, this.rateMul(id), this.extraShots(id));
    }
    // 크기 강화 → 범위를 이펙트 안에서 정하는 장판 조합에 전달
    for (const [id, fx] of FIELD_SIZE_FX) {
      if (activeEffects.has(id)) this.effectManager.setSizeMul(fx, this.sizeMul(id));
    }

    // ── 후방호환 플래그 (본체 로직이 has* 이름으로 참조) ──
    // 단일 원소 플래그는 "어느 슬롯이 그 원소만 담았을 때" true.
    // 해당 원소가 조합에 포함된 슬롯은 조합 ID로 분류되므로 single 플래그는 false가 됨.
    const hasWater = activeEffects.has('s1:물');
    const hasEarth = activeEffects.has('s1:흙');
    const hasFire = activeEffects.has('s1:불');
    const hasLight = activeEffects.has('s1:빛');
    const hasElectric = activeEffects.has('s1:전기');
    const hasDark = activeEffects.has('s1:암흑');

    const hasWaterUltimate = activeEffects.has('ult:물');
    const hasEarthUltimate = activeEffects.has('ult:흙');
    const hasFireUltimate = activeEffects.has('ult:불');
    const hasLightUltimate = activeEffects.has('ult:빛');
    const hasElectricUltimate = activeEffects.has('ult:전기');
    const hasDarkUltimate = activeEffects.has('ult:암흑');

    // 2원소 조합 (sort 순서: 물 < 불 < 빛 < 암흑 < 전기 < 흙)
    const hasWaterFireCombo = activeEffects.has('c2:물,불');
    const hasWaterLightCombo = activeEffects.has('c2:물,빛');
    const hasWaterDarkCombo = activeEffects.has('c2:물,암흑');
    const hasWaterElectricCombo = activeEffects.has('c2:물,전기');
    const hasWaterEarthCombo = activeEffects.has('c2:물,흙');
    const hasFireLightCombo = activeEffects.has('c2:불,빛');
    const hasFireDarkCombo = activeEffects.has('c2:불,암흑');
    const hasFireElectricCombo = activeEffects.has('c2:불,전기');
    const hasEarthFireCombo = activeEffects.has('c2:불,흙');
    const hasLightDarkCombo = activeEffects.has('c2:빛,암흑');
    const hasLightElectricCombo = activeEffects.has('c2:빛,전기');
    const hasEarthLightCombo = activeEffects.has('c2:빛,흙');
    const hasElectricDarkCombo = activeEffects.has('c2:암흑,전기');
    const hasEarthDarkCombo = activeEffects.has('c2:암흑,흙');
    const hasEarthElectricCombo = activeEffects.has('c2:전기,흙');

    // 3원소 조합
    const hasWaterFireLightCombo = activeEffects.has('c3:물,불,빛');
    const hasWaterFireDarkCombo = activeEffects.has('c3:물,불,암흑');
    const hasWaterFireElectricCombo = activeEffects.has('c3:물,불,전기');
    const hasWaterEarthFireCombo = activeEffects.has('c3:물,불,흙');
    const hasWaterLightDarkCombo = activeEffects.has('c3:물,빛,암흑');
    const hasWaterLightElectricCombo = activeEffects.has('c3:물,빛,전기');
    const hasWaterEarthLightCombo = activeEffects.has('c3:물,빛,흙');
    const hasWaterElectricDarkCombo = activeEffects.has('c3:물,암흑,전기');
    const hasWaterEarthDarkCombo = activeEffects.has('c3:물,암흑,흙');
    const hasWaterEarthElectricCombo = activeEffects.has('c3:물,전기,흙');
    const hasFireLightDarkCombo = activeEffects.has('c3:불,빛,암흑');
    const hasFireLightElectricCombo = activeEffects.has('c3:불,빛,전기');
    const hasEarthFireLightCombo = activeEffects.has('c3:불,빛,흙');
    const hasFireElectricDarkCombo = activeEffects.has('c3:불,암흑,전기');
    const hasEarthFireDarkCombo = activeEffects.has('c3:불,암흑,흙');
    const hasEarthFireElectricCombo = activeEffects.has('c3:불,전기,흙');
    const hasLightElectricDarkCombo = activeEffects.has('c3:빛,암흑,전기');
    const hasEarthLightDarkCombo = activeEffects.has('c3:빛,암흑,흙');
    const hasEarthLightElectricCombo = activeEffects.has('c3:빛,전기,흙');
    const hasEarthElectricDarkCombo = activeEffects.has('c3:암흑,전기,흙');

    // deepHum loop — c2 지속형 4종 + c3 사이클 gathering 페이즈 4종 (effectManager query는 ?? false fallback 안전)
    setDeepHumActive(
      hasWaterDarkCombo || hasWaterEarthCombo || hasElectricDarkCombo || hasEarthElectricCombo
      || (hasWaterLightDarkCombo && this.effectManager.waterLightDarkIsConverging())
      || (hasFireLightDarkCombo && this.effectManager.fireLightDarkConverging())
      || (hasWaterFireElectricCombo && this.effectManager.waterFireElectricIsPressuring())
      || (hasEarthLightDarkCombo && this.effectManager.earthLightDarkIsConverging())
    );

    // 종말의 먹구름 — 콤보 활성 동안 abyss-shimmer loop 계속
    setAbyssShimmerActive(hasWaterFireDarkCombo);

    // 흑뢰 토네이도 — 콤보 활성 동안 tornado-howl loop 계속
    setTornadoHowlActive(hasWaterElectricDarkCombo);

    // 은하 소용돌이 — 콤보 활성 동안 gravity-well loop 계속
    setGravityWellActive(hasWaterEarthDarkCombo);

    // 감전 퀵샌드 — 콤보 활성 동안 mire-swamp loop 계속 (DoT zap은 콤보 블록 내에서)
    setMireSwampActive(hasWaterEarthElectricCombo);

    const { enemies, particles } = this.state;

    if (hasWaterFireCombo) {
      const px = (this._installById.get('c2:물,불') ?? player).x, py = (this._installById.get('c2:물,불') ?? player).y;
      // ── 물+불 조합: 스팀 폭발 ──
      // 응축→임계→폭발→잔류 사이클. 폭발 순간에 광역 데미지 + 넉백 + 화상 DoT.
      this.effectManager.startWaterFire(px, py);
      this.effectManager.updateWaterFirePosition(px, py);

      // 폭발 발동 순간: 광역 처리
      if (this.effectManager.waterFireBurstFired()) {
        playImpact();
        const center = this.effectManager.waterFireBurstCenter();
        const burstR = this.effectManager.waterFireBurstRadius();
        const burstR2 = burstR * burstR;
        const BURST_DAMAGE = 35;
        const KNOCKBACK = 38;
        const BURN_FRAMES = 60;

        const candidates = this.spatialHash.query(center.x, center.y, burstR * 2, burstR * 2, enemies.length);
        for (let ci = 0; ci < candidates.length; ci++) {
          const i = candidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - center.x;
          const dy = e.y - center.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > burstR2) continue;
          const dist = Math.sqrt(d2) || 1;
          // 메인 데미지
          e.hp -= BURST_DAMAGE;
          // 넉백 (충격파 방향 = 중심에서 바깥)
          const knock = KNOCKBACK * (1 - dist / burstR); // 가까울수록 강함
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
          }
          // 백열 + 슬레이트 히트 파티클
          spawnHitParticles(particles, e.x, e.y, 0xfff7ed);
          spawnHitParticles(particles, e.x, e.y, 0xfb923c);
          // 화상 DoT 등록
          this._steamBurnTargets.set(i, BURN_FRAMES);
          if (e.hp <= 0) {
            this._steamBurnTargets.delete(i);
            this.killEnemy(i);
          }
        }
      }

      // 매 프레임: 화상 DoT 진행 (15f마다 8뎀, 60f → 4틱)
      if (this._steamBurnTargets.size > 0) {
        for (const [ei, framesLeft] of this._steamBurnTargets) {
          const e = enemies[ei];
          if (!e || !e.active) {
            this._steamBurnTargets.delete(ei);
            continue;
          }
          const next = framesLeft - 1;
          const elapsed = 60 - next;
          // 15f, 30f, 45f, 60f 시점에 4틱
          if (elapsed > 0 && elapsed % 15 === 0) {
            e.hp -= 8;
            spawnHitParticles(particles, e.x, e.y, 0xfb923c);
            if (e.hp <= 0) {
              this._steamBurnTargets.delete(ei);
              this.killEnemy(ei);
              continue;
            }
          }
          if (next <= 0) {
            this._steamBurnTargets.delete(ei);
          } else {
            this._steamBurnTargets.set(ei, next);
          }
        }
      }

      // 개별 물/불/물전기/물빛 정지
      // 물+암흑 정지
    } else {
      this.effectManager.stopWaterFire();
      this._steamBurnTargets.clear();
    }
    if (hasWaterLightCombo) {
      const px = (this._installById.get('c2:물,빛') ?? player).x, py = (this._installById.get('c2:물,빛') ?? player).y;
      // ── 물+빛 조합: 프리즘 차징 빔 ──
      // 무지개 광점이 캐릭터 앞 삼각형에 모임 → 꼭짓점에서 6겹 무지개 빔 발사
      this.effectManager.startWaterLight(px, py);
      this.effectManager.updateWaterLightPosition(px, py);

      // 가장 가까운 적 방향 자동 추적
      const SEARCH_RANGE = 1800;
      let beamAngle = Math.atan2(this.facingY, this.facingX);
      let nearestDist = Infinity;
      for (let i = 0; i < enemies.length; i++) {
        if (!enemies[i].active) continue;
        const dx = enemies[i].x - px;
        const dy = enemies[i].y - py;
        const d = dx * dx + dy * dy;
        if (d < nearestDist && d <= SEARCH_RANGE * SEARCH_RANGE) {
          nearestDist = d;
          beamAngle = Math.atan2(dy, dx);
        }
      }
      beamAngle = this.aim('c2:물,빛', beamAngle);
      this.effectManager.updateWaterLightDirection(beamAngle);

      // 발사 순간: 캐릭터에서 적 방향 직선 위 적에게 데미지 (빛 1단계 패턴)
      if (this.effectManager.waterLightBeamFired()) {
        playAtomicDecay();
        const fireAngle = this.effectManager.waterLightBeamAngle();
        const cosA = Math.cos(fireAngle);
        const sinA = Math.sin(fireAngle);
        const perpX = -sinA;
        const perpY = cosA;
        const beamRange = 1800;
        const halfWidth = 18; // 빔 본체 11px + 외곽 글로우 28px 사이

        for (let i = 0; i < enemies.length; i++) {
          const e = enemies[i];
          if (!e.active) continue;
          const ex = e.x - px;
          const ey = e.y - py;
          const along = ex * cosA + ey * sinA;
          if (along < 0 || along > beamRange) continue;
          const perp = ex * perpX + ey * perpY;
          if (Math.abs(perp) > halfWidth) continue;
          // 빔 위 — 30뎀 (관통)
          e.hp -= 30;
          spawnHitParticles(particles, e.x, e.y, 0xef4444);
          spawnHitParticles(particles, e.x, e.y, 0xfacc15);
          spawnHitParticles(particles, e.x, e.y, 0x3b82f6);
          if (e.hp <= 0) this.killEnemy(i);
        }
      }

      // 개별 물/빛/물전기 정지
      // 물+암흑 정지
    } else {
      this.effectManager.stopWaterLight();
    }
    if (hasWaterDarkCombo) {
      const px = (this._installById.get('c2:물,암흑') ?? player).x, py = (this._installById.get('c2:물,암흑') ?? player).y;
      // ── 물+암흑 조합: 메일스트롬 (설치형 소용돌이) ──
      // 1단계 암흑(블랙홀)과 동일한 설치형 패턴. 한 번 펼치면 그 자리에 고정.
      // 강한 흡인 + 회전 휘말림 + 지속 데미지.
      const maelstromRadius = 180 * this.sizeMul('c2:물,암흑');

      if (!this._waterDarkPlaced) {
        this._waterDarkPlaced = true;
        this._waterDarkPosX = px;
        this._waterDarkPosY = py;
        this.effectManager.startWaterDark(px, py, maelstromRadius);
      }

      // 1단계 암흑이 켜져 있으면 끔 (충돌 방지)

      const mhx = this._waterDarkPosX;
      const mhy = this._waterDarkPosY;
      const r2 = maelstromRadius * maelstromRadius;
      const maelstromCandidates = this.spatialHash.query(mhx, mhy, maelstromRadius * 2, maelstromRadius * 2, enemies.length);
      for (let ci = 0; ci < maelstromCandidates.length; ci++) {
        const i = maelstromCandidates[ci];
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - mhx;
        const dy = e.y - mhy;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r2) continue;
        const dist = Math.sqrt(d2) || 1;
        const t = dist / maelstromRadius; // 0(중심) ~ 1(가장자리)

        // ── 흡인 (블랙홀보다 강함, 가까울수록 강함) ──
        const pullStrength = 4.2 * (1 - t);
        if (!isBossType(e.type)) {
          e.x -= (dx / dist) * pullStrength;
          e.y -= (dy / dist) * pullStrength;
        }

        // ── 와류 회전: 적이 소용돌이에 휘말림 (각도 변화) ──
        // 안쪽일수록 회전이 강함 (케플러 가속 흉내)
        const swirlStrength = 0.06 * (1 - t) * (1 - t) + 0.015;
        const cs = Math.cos(swirlStrength);
        const sn = Math.sin(swirlStrength);
        const ndx = dx * cs - dy * sn;
        const ndy = dx * sn + dy * cs;
        e.x = mhx + ndx;
        e.y = mhy + ndy;

        // ── 지속 데미지 (30프레임마다 12뎀, 1단계 암흑보다 약간 강함) ──
        if (this.state.frameCount % 30 === 0) {
          e.hp -= 12;
          spawnHitParticles(particles, e.x, e.y, 0x3b82f6);
          spawnHitParticles(particles, e.x, e.y, 0xbae6fd);
          if (e.hp <= 0) this.killEnemy(i);
        }
      }

      // 개별 물/암흑 이펙트 중지
    } else {
      if (this._waterDarkPlaced) {
        this._waterDarkPlaced = false;
        this.effectManager.stopWaterDark();
      }
    }
    if (hasWaterElectricCombo) {
      const px = (this._installById.get('c2:물,전기') ?? player).x, py = (this._installById.get('c2:물,전기') ?? player).y;
      // 물+암흑 정지
      // ── 물+전기 조합: 감전 파도 ──
      // 느리지만 훨씬 강력. 넉백+슬로우+감전.
      const stormRadius = 160 * this.sizeMul('c2:물,전기');

      this.effectManager.startWaterElectric(px, py, stormRadius);
      this.effectManager.updateWaterElectricPosition(px, py);

      const stormCandidates = this.spatialHash.query(px, py, stormRadius * 2, stormRadius * 2, enemies.length);
      const isWaterElectricPulse = this.state.frameCount % 45 === 0;
      let waterElectricHitCount = 0;
      for (let ci = 0; ci < stormCandidates.length; ci++) {
        const i = stormCandidates[ci];
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - px;
        const dy = e.y - py;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < stormRadius && dist > 1) {
          // 슬로우 65%: 감전으로 강하게 둔화 — 보스 면역
          const toPlayerX = (px - e.x) / dist;
          const toPlayerY = (py - e.y) / dist;
          const slowStrength = 0.65;
          if (!isBossType(e.type)) {
            e.slow = Math.max(e.slow ?? 0, slowStrength);
          }

          // 감전 데미지 (45프레임마다 = ~0.75초, 느리지만 강한 한방)
          if (isWaterElectricPulse) {
            e.hp -= 18;
            // 전기 히트 파티클 (노랑 여러 개)
            spawnHitParticles(particles, e.x, e.y, 0xfde047);
            spawnHitParticles(particles, e.x + (Math.random() - 0.5) * 10, e.y + (Math.random() - 0.5) * 10, 0xeab308);
            waterElectricHitCount++;
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }
      if (isWaterElectricPulse) playFieldDrop(waterElectricHitCount);

      // 개별 물/전기 이펙트 중지
    } else {
      this.effectManager.stopWaterElectric();
    } // end hasWaterElectricCombo else — 물 single은 함수 끝 독립 블록으로 이동

    // ── 물+흙 조합 vs 흙 개별 ──
    if (hasWaterEarthCombo) {
      const px = (this._installById.get('c2:물,흙') ?? player).x, py = (this._installById.get('c2:물,흙') ?? player).y;
      // ── 물+흙 조합: 퀵샌드 ──
      const quicksandRadius = 170 * this.sizeMul('c2:물,흙'); // 흙 1단계(120)보다 확대

      this.effectManager.startWaterEarth(px, py, quicksandRadius);
      this.effectManager.updateWaterEarthPosition(px, py);

      const quicksandCandidates = this.spatialHash.query(px, py, quicksandRadius * 2, quicksandRadius * 2, enemies.length);
      for (let ci = 0; ci < quicksandCandidates.length; ci++) {
        const i = quicksandCandidates[ci];
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - px;
        const dy = e.y - py;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < quicksandRadius && dist > 1) {
          // 극강 슬로우 88%: 퀵샌드에 깊이 빠짐 — 보스 면역
          const tpx3 = (px - e.x) / dist;
          const tpy3 = (py - e.y) / dist;
          if (!isBossType(e.type)) {
            e.slow = Math.max(e.slow ?? 0, 0.88);
          }

          // 지속 데미지 (30프레임마다)
          if (this.state.frameCount % 30 === 0) {
            e.hp -= 10;
            spawnHitParticles(particles, e.x, e.y, 0x8b7348);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }

      // 개별 물/흙 이펙트 중지
    } else {
      this.effectManager.stopWaterEarth();

      // 흙 single은 함수 끝 독립 블록으로 이동
    }

    // ── 물+흙+전기 3단계: 감전 퀵샌드 (Phase 3 첫 조합) ──
    if (hasWaterEarthElectricCombo) {
      const px = (this._installById.get('c3:물,전기,흙') ?? player).x, py = (this._installById.get('c3:물,전기,흙') ?? player).y;
      const cqRadius = 170 * this.sizeMul('c3:물,전기,흙'); // 퀵샌드와 동일 반경
      this.effectManager.startWaterEarthElectric(px, py, cqRadius);
      this.effectManager.updateWaterEarthElectricPosition(px, py);

      // 영역 내 모든 적: 강한 슬로우(퀵샌드 65%) + 강한 DoT(20뎀/24f)
      const teslaTargets3: Array<{ lx: number; ly: number }> = [];
      const r2 = cqRadius * cqRadius;
      const cqCandidates = this.spatialHash.query(px, py, cqRadius * 2, cqRadius * 2, enemies.length);
      for (let ci = 0; ci < cqCandidates.length; ci++) {
        const i = cqCandidates[ci];
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - px;
        const dy = e.y - py;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r2) continue;
        const dist = Math.sqrt(d2) || 1;

        // 강한 슬로우 88% (퀵샌드와 동일) — 보스 면역
        const tpx = (px - e.x) / dist;
        const tpy = (py - e.y) / dist;
        if (!isBossType(e.type)) {
          e.slow = Math.max(e.slow ?? 0, 0.88);
        }

        // 전기 DoT (24f마다 20뎀)
        if (this.state.frameCount % 24 === 0) {
          e.hp -= 20;
          spawnHitParticles(particles, e.x, e.y, 0xfde047);
          spawnHitParticles(particles, e.x, e.y, 0xeab308);
          spawnHitParticles(particles, e.x, e.y, 0x8b7348);
          if (e.hp <= 0) {
            this.killEnemy(i);
            continue;
          }
        }

        // 모든 적에 테슬라 아크
        teslaTargets3.push({ lx: dx, ly: dy });
      }
      this.effectManager.updateWaterEarthElectricTeslaTargets(teslaTargets3);

      // DoT 펄스 zap — 24f 주기, 적이 존재할 때만
      if (this.state.frameCount % 24 === 0 && teslaTargets3.length > 0) {
        playMireZap();
      }

      // 1단계 물/흙/전기 + 다른 2단계 조합 정지
      // ※ 다른 슬롯에서 같은 2원소 조합이 활성 중이면 끄지 않음
      if (!hasWaterEarthCombo) this.effectManager.stopWaterEarth();
      if (!hasWaterElectricCombo) this.effectManager.stopWaterElectric();
      if (!hasEarthElectricCombo) this.effectManager.stopEarthElectric();
    } else {
      this.effectManager.stopWaterEarthElectric();
    }

    // ── 흙+전기+암흑 3단계: 자철 다이나모 (Magnetite Dynamo) ──
    // 쌍극자 코어 + 자기력선 + 철가루. 페이즈 사이클로 CHARGE 마킹/타격, SUSTAIN DoT,
    // RECONNECT 페이즈에 자화 적 전원에 동시 검은 번개 + 쇼크웨이브.
    if (hasEarthElectricDarkCombo) {
      const px = (this._installById.get('c3:암흑,전기,흙') ?? player).x, py = (this._installById.get('c3:암흑,전기,흙') ?? player).y;
      const dynamoRadius = 260 * this.sizeMul('c3:암흑,전기,흙');
      this.effectManager.startEarthElectricDark(px, py, dynamoRadius);
      this.effectManager.updateEarthElectricDarkPosition(px, py);

      // 영역 내 적 수집 (인덱스 X, 좌표만 — 풀 재사용 무관)
      const dynamoTargets: Array<{ lx: number; ly: number }> = [];
      const dynamoTargetIdx: number[] = []; // RECONNECT 데미지 배포용 (즉시 사용, 영구 저장 X)
      const r2 = dynamoRadius * dynamoRadius;
      const MAX_TARGETS = 20;
      // 거리순 정렬 위해 1차로 후보 수집
      const candidates: Array<{ idx: number; dx: number; dy: number; d2: number }> = [];
      const dynamoCandidates = this.spatialHash.query(px, py, dynamoRadius * 2, dynamoRadius * 2, enemies.length);
      for (let ci = 0; ci < dynamoCandidates.length; ci++) {
        const i = dynamoCandidates[ci];
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - px;
        const dy = e.y - py;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r2) continue;
        candidates.push({ idx: i, dx, dy, d2 });
      }
      candidates.sort((a, b) => a.d2 - b.d2);
      const useCount = Math.min(MAX_TARGETS, candidates.length);
      for (let k = 0; k < useCount; k++) {
        const c = candidates[k];
        dynamoTargets.push({ lx: c.dx, ly: c.dy });
        dynamoTargetIdx.push(c.idx);
      }
      this.effectManager.updateEarthElectricDarkTargets(dynamoTargets);

      // CHARGE 진입 — 자화 마킹 + 초기 타격 (10뎀)
      if (this.effectManager.earthElectricDarkChargeStarted()) {
        for (const idx of dynamoTargetIdx) {
          const e = enemies[idx];
          if (!e || !e.active) continue;
          e.hp -= 10;
          spawnHitParticles(particles, e.x, e.y, 0xa78bfa);
          spawnHitParticles(particles, e.x, e.y, 0x7c3aed);
          if (e.hp <= 0) {
            this.killEnemy(idx);
          }
        }
      }

      // SUSTAIN DoT — 24f마다 자화 적 전원 15뎀
      if (this.effectManager.earthElectricDarkIsSustain() && this.state.frameCount % 24 === 0) {
        for (const idx of dynamoTargetIdx) {
          const e = enemies[idx];
          if (!e || !e.active) continue;
          e.hp -= 15;
          spawnHitParticles(particles, e.x, e.y, 0xa78bfa);
          spawnHitParticles(particles, e.x, e.y, 0xd4a53c);
          if (e.hp <= 0) {
            this.killEnemy(idx);
          }
        }
      }

      // RECONNECT 발화 — 자화 적 전원에 검은 번개 (40뎀) + 반경 내 전원 파열 (25뎀)
      if (this.effectManager.earthElectricDarkReconnectFired()) {
        playDynamoClap();
        // 자화 적 직격 (40뎀)
        const struck = new Set<number>();
        for (const idx of dynamoTargetIdx) {
          const e = enemies[idx];
          if (!e || !e.active) continue;
          e.hp -= 40;
          struck.add(idx);
          spawnHitParticles(particles, e.x, e.y, 0xc4b5fd);
          spawnHitParticles(particles, e.x, e.y, 0x7c3aed);
          spawnHitParticles(particles, e.x, e.y, 0x4c1d95);
          if (e.hp <= 0) {
            this.killEnemy(idx);
          }
        }
        // 반경 내 전원 파열 (25뎀, 자화 안 된 적도 포함, 자화 적은 추가 25뎀)
        const reconnectCandidates = this.spatialHash.query(px, py, dynamoRadius * 2, dynamoRadius * 2, enemies.length);
        for (let ci = 0; ci < reconnectCandidates.length; ci++) {
          const i = reconnectCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - px;
          const dy = e.y - py;
          const d2 = dx * dx + dy * dy;
          if (d2 >= r2) continue;
          e.hp -= 25;
          spawnHitParticles(particles, e.x, e.y, 0x8b5cf6);
          if (e.hp <= 0) {
            this.killEnemy(i);
          }
        }
      }

      // 1단계 흙/전기/암흑 + 하위 2단계 정지
    } else {
      this.effectManager.stopEarthElectricDark();
    }

    // ── 흙+전기 2단계: 테슬라 늪 (1단계 흙 베이스) ──
    if (hasEarthElectricCombo) {
      const px = (this._installById.get('c2:전기,흙') ?? player).x, py = (this._installById.get('c2:전기,흙') ?? player).y;
      const mireRadius = 150 * this.sizeMul('c2:전기,흙');
      this.effectManager.startEarthElectric(px, py, mireRadius);
      this.effectManager.updateEarthElectricPosition(px, py);

      // 영역 내 모든 적 — 슬로우 + DoT + 테슬라 아크
      const teslaTargets2: Array<{ lx: number; ly: number }> = [];
      const r2 = mireRadius * mireRadius;
      const mireCandidates = this.spatialHash.query(px, py, mireRadius * 2, mireRadius * 2, enemies.length);
      for (let ci = 0; ci < mireCandidates.length; ci++) {
        const i = mireCandidates[ci];
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - px;
        const dy = e.y - py;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r2) continue;
        const dist = Math.sqrt(d2) || 1;

        // 슬로우 70% — 보스 면역
        const toPlayerX = (px - e.x) / dist;
        const toPlayerY = (py - e.y) / dist;
        if (!isBossType(e.type)) {
          e.slow = Math.max(e.slow ?? 0, 0.70);
        }

        // 전기 DoT (24f마다 14뎀, 0.4초)
        if (this.state.frameCount % 24 === 0) {
          e.hp -= 14;
          spawnHitParticles(particles, e.x, e.y, 0xfde047);
          spawnHitParticles(particles, e.x, e.y, 0xeab308);
          if (e.hp <= 0) {
            this.killEnemy(i);
            continue;
          }
        }

        // 모든 적에 테슬라 아크 (인덱스 X, 좌표만 — 풀 재사용 무관)
        teslaTargets2.push({ lx: dx, ly: dy });
      }
      this.effectManager.updateEarthElectricTeslaTargets(teslaTargets2);

      // 1단계 흙/전기 정지 (조합이 둘 다 흡수)
    } else {
      this.effectManager.stopEarthElectric();
    }

    // ── 흙+불 조합: 마그마 균열 (캐릭터 중심 동심원 3링 순차 폭발) ──
    if (hasEarthFireCombo) {
      const px = (this._installById.get('c2:불,흙') ?? player).x, py = (this._installById.get('c2:불,흙') ?? player).y;
      this.effectManager.startEarthFire(px, py);
      this.effectManager.updateEarthFirePosition(px, py);

      // 폭발 발동 처리: 이번 프레임에 폭발한 링들 (도넛 영역)
      const bursts = this.effectManager.earthFireBurstFires();
      for (const b of bursts) {
        playGravitonThud();
        const inner = b.radius - b.ringWidth / 2;
        const outer = b.radius + b.ringWidth / 2;
        const inner2 = inner * inner;
        const outer2 = outer * outer;
        // 바깥 링일수록 데미지 약간 더 (14/18/22)
        const ringR = b.radius / this.sizeMul('c2:불,흙'); // 크기 강화 전 반경으로 링 단계 판별
        const dmg = ringR < 67 ? 14 : ringR < 105 ? 18 : 22;
        const burstCandidates = this.spatialHash.query(px, py, outer * 2, outer * 2, enemies.length);
        for (let ci = 0; ci < burstCandidates.length; ci++) {
          const i = burstCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - px;
          const dy = e.y - py;
          const d2 = dx * dx + dy * dy;
          if (d2 < inner2 || d2 > outer2) continue;
          const dist = Math.sqrt(d2) || 1;
          // 도넛 데미지
          e.hp -= dmg;
          // 외측 넉백 (캐릭터 중심에서 바깥으로)
          const knock = 14;
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
          }
          spawnHitParticles(particles, e.x, e.y, 0xfb923c);
          spawnHitParticles(particles, e.x, e.y, 0xfff7ed);
          if (e.hp <= 0) this.killEnemy(i);
        }
      }

      // 풀 DoT (15f마다, 활성 도넛 풀 안의 적에게)
      if (this.state.frameCount % 15 === 0) {
        const pools = this.effectManager.earthFireActivePools();
        for (const pool of pools) {
          const inner = pool.radius - pool.ringWidth / 2;
          const outer = pool.radius + pool.ringWidth / 2;
          const inner2 = inner * inner;
          const outer2 = outer * outer;
          const poolCandidates = this.spatialHash.query(px, py, outer * 2, outer * 2, enemies.length);
          for (let ci = 0; ci < poolCandidates.length; ci++) {
            const i = poolCandidates[ci];
            const e = enemies[i];
            if (!e.active) continue;
            const dx = e.x - px;
            const dy = e.y - py;
            const d2 = dx * dx + dy * dy;
            if (d2 < inner2 || d2 > outer2) continue;
            e.hp -= 6;
            spawnHitParticles(particles, e.x, e.y, 0xea580c);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }

      // 개별 흙/불 정지
    } else {
      this.effectManager.stopEarthFire();
    }

    // ── 불+빛 조합: 헬파이어 빔 (차징→발사 사이클, 빛 1단계 패턴 + 진한 빨강) ──
    if (hasFireLightCombo) {
      const px = (this._installById.get('c2:불,빛') ?? player).x, py = (this._installById.get('c2:불,빛') ?? player).y;
      this.effectManager.startFireLight(px, py);
      this.effectManager.updateFireLightPosition(px, py);

      // 가장 가까운 적 방향 자동 추적
      const SEARCH_RANGE = 2000;
      let beamAngle = Math.atan2(this.facingY, this.facingX);
      let nearestDist = Infinity;
      for (let i = 0; i < enemies.length; i++) {
        if (!enemies[i].active) continue;
        const dx = enemies[i].x - px;
        const dy = enemies[i].y - py;
        const d = dx * dx + dy * dy;
        if (d < nearestDist && d <= SEARCH_RANGE * SEARCH_RANGE) {
          nearestDist = d;
          beamAngle = Math.atan2(dy, dx);
        }
      }
      beamAngle = this.aim('c2:불,빛', beamAngle);
      this.effectManager.updateFireLightDirection(beamAngle);

      // 발사 순간: 캐릭터에서 빔 방향 직선 위 적에게 데미지 (관통)
      if (this.effectManager.fireLightBeamFired()) {
        playAtomicDecay();
        const fireAngle = this.effectManager.fireLightBeamAngle();
        const cosA = Math.cos(fireAngle);
        const sinA = Math.sin(fireAngle);
        const perpX = -sinA;
        const perpY = cosA;
        const beamRange = 2000;
        const halfWidth = 16; // 빔 두께에 맞춤 (1단계 빛 18보다 살짝 좁음)
        const HELLFIRE_DAMAGE = 30; // 1단계 빛 25보다 강함

        for (let i = 0; i < enemies.length; i++) {
          const e = enemies[i];
          if (!e.active) continue;
          const ex = e.x - px;
          const ey = e.y - py;
          const along = ex * cosA + ey * sinA;
          if (along < 0 || along > beamRange) continue;
          const perp = ex * perpX + ey * perpY;
          if (Math.abs(perp) > halfWidth) continue;
          // 빔 위 — 30뎀 (관통)
          e.hp -= HELLFIRE_DAMAGE;
          spawnHitParticles(particles, e.x, e.y, 0xdc2626);
          spawnHitParticles(particles, e.x, e.y, 0x7f1d1d);
          // 적 위치에 작은 화염 폭발
          this.effectManager.spawnFireLightHitFlame(e.x, e.y);
          if (e.hp <= 0) this.killEnemy(i);
        }
      }

      // 1단계 불/빛 정지 (조합이 둘 다 흡수)
    } else {
      this.effectManager.stopFireLight();
    }

    // ── 흙+빛 조합: 풀구라이트 (결정화→균열→파쇄 발사 사이클, 다발 빔 7발) ──
    if (hasEarthLightCombo) {
      const px = (this._installById.get('c2:빛,흙') ?? player).x, py = (this._installById.get('c2:빛,흙') ?? player).y;
      this.effectManager.startEarthLight(px, py);
      this.effectManager.updateEarthLightPosition(px, py);

      // 가장 가까운 적 방향 자동 추적 (결정화 동안만, 발사 시점에 잠금)
      const SEARCH_RANGE = 1800;
      let beamAngle = Math.atan2(this.facingY, this.facingX);
      let nearestDist = Infinity;
      for (let i = 0; i < enemies.length; i++) {
        if (!enemies[i].active) continue;
        const dx = enemies[i].x - px;
        const dy = enemies[i].y - py;
        const d = dx * dx + dy * dy;
        if (d < nearestDist && d <= SEARCH_RANGE * SEARCH_RANGE) {
          nearestDist = d;
          beamAngle = Math.atan2(dy, dx);
        }
      }
      beamAngle = this.aim('c2:빛,흙', beamAngle);
      this.effectManager.updateEarthLightDirection(beamAngle);

      // 발사 순간: 7발 동시 데미지 (메인 1 + 분산 6)
      if (this.effectManager.earthLightBeamFired()) {
        playAtomicDecay();
        const mainAngle = this.effectManager.earthLightBeamMainAngle();
        const spreadOffsets = this.effectManager.earthLightSpreadOffsets();
        const MAIN_RANGE = 1800;
        const SPREAD_RANGE = 1500;
        const MAIN_HALF_WIDTH = 16;
        const SPREAD_HALF_WIDTH = 11; // 분산 빔은 약간 좁음
        const MAIN_DAMAGE = 25;
        const SPREAD_DAMAGE = 12;

        // 적 1마리당 한 빔에만 데미지 (7개 빔에 모두 맞으면 OP)
        // → 가장 가까운 빔 1개에만 처리
        // 단, 메인 빔은 가장 가까운 적이 우선이라 메인이 닿으면 메인 데미지 우선
        const hitOnce = new Set<number>();

        // 메인 빔 먼저 (가장 강력)
        const mainCos = Math.cos(mainAngle);
        const mainSin = Math.sin(mainAngle);
        const mainPerpX = -mainSin;
        const mainPerpY = mainCos;

        for (let i = 0; i < enemies.length; i++) {
          const e = enemies[i];
          if (!e.active) continue;
          const ex = e.x - px;
          const ey = e.y - py;
          const along = ex * mainCos + ey * mainSin;
          if (along < 0 || along > MAIN_RANGE) continue;
          const perp = ex * mainPerpX + ey * mainPerpY;
          if (Math.abs(perp) > MAIN_HALF_WIDTH) continue;

          e.hp -= MAIN_DAMAGE;
          spawnHitParticles(particles, e.x, e.y, 0xfde047); // 황금
          spawnHitParticles(particles, e.x, e.y, 0xfef9c3); // 크림
          hitOnce.add(i);
          if (e.hp <= 0) this.killEnemy(i);
        }

        // 분산 빔 6발 (각 ±15°/±30°/±45°)
        for (const offset of spreadOffsets) {
          const angle = mainAngle + offset;
          const cosA = Math.cos(angle);
          const sinA = Math.sin(angle);
          const perpX = -sinA;
          const perpY = cosA;

          for (let i = 0; i < enemies.length; i++) {
            if (hitOnce.has(i)) continue; // 이미 다른 빔에 맞음
            const e = enemies[i];
            if (!e.active) continue;
            const ex = e.x - px;
            const ey = e.y - py;
            const along = ex * cosA + ey * sinA;
            if (along < 0 || along > SPREAD_RANGE) continue;
            const perp = ex * perpX + ey * perpY;
            if (Math.abs(perp) > SPREAD_HALF_WIDTH) continue;

            e.hp -= SPREAD_DAMAGE;
            spawnHitParticles(particles, e.x, e.y, 0xeab308); // 황금 진
            spawnHitParticles(particles, e.x, e.y, 0xfde047); // 황금 라이트
            hitOnce.add(i);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }

      // 1단계 흙/빛 정지 (조합이 둘 다 흡수)
    } else {
      this.effectManager.stopEarthLight();
    }

    // ── 빛+암흑 조합: 초신성 (Supernova — 두 원 충돌 → 거대 폭발 + 사방 빔 16발) ──
    if (hasLightDarkCombo) {
      const px = (this._installById.get('c2:빛,암흑') ?? player).x, py = (this._installById.get('c2:빛,암흑') ?? player).y;
      this.effectManager.startLightDark(px, py);
      this.effectManager.updateLightDarkPosition(px, py);

      // SUPERNOVA 폭발 발동 순간: 광역 데미지 + 넉백 + 사방 빔 16발 데미지
      if (this.effectManager.lightDarkSupernovaFired()) {
        playImpact();
        const center = this.effectManager.lightDarkSupernovaCenter();
        const burstR = this.effectManager.lightDarkSupernovaRadius();
        const burstR2 = burstR * burstR;
        const beamRange = this.effectManager.lightDarkBeamRange();
        const beamAngles = this.effectManager.lightDarkBeamAngles();

        const SUPERNOVA_DAMAGE = 60; // 다른 폭발 조합 중 최강
        const SUPERNOVA_KNOCKBACK = 50;
        const BEAM_DAMAGE = 15;
        const BEAM_HALF_WIDTH = 14;

        // ── 1. 광역 폭발 데미지 + 넉백 (반경 350px) ──
        // 폭발 데미지 받은 적은 hitOnce에 등록 (사방 빔 데미지 중복 방지)
        const hitOnce = new Set<number>();
        const supernovaCandidates = this.spatialHash.query(center.x, center.y, burstR * 2, burstR * 2, enemies.length);
        for (let ci = 0; ci < supernovaCandidates.length; ci++) {
          const i = supernovaCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - center.x;
          const dy = e.y - center.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > burstR2) continue;
          const dist = Math.sqrt(d2) || 1;

          e.hp -= SUPERNOVA_DAMAGE;
          // 강한 넉백 (가까울수록 강함)
          const knock = SUPERNOVA_KNOCKBACK * (1 - dist / burstR);
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
          }
          // 백/황금/검 히트 파티클
          spawnHitParticles(particles, e.x, e.y, 0xfffef5);
          spawnHitParticles(particles, e.x, e.y, 0xfde047);
          spawnHitParticles(particles, e.x, e.y, 0x44168b);
          hitOnce.add(i);
          if (e.hp <= 0) this.killEnemy(i);
        }

        // ── 2. 사방 빔 16발 (각 직선 위 적에 데미지, 한 적당 한 빔만, 폭발 데미지와 중복 X) ──
        for (const angle of beamAngles) {
          const cosA = Math.cos(angle);
          const sinA = Math.sin(angle);
          const perpX = -sinA;
          const perpY = cosA;

          for (let i = 0; i < enemies.length; i++) {
            if (hitOnce.has(i)) continue; // 폭발에 이미 맞음 또는 다른 빔에 이미 맞음
            const e = enemies[i];
            if (!e.active) continue;
            // 폭발 중심 기준 좌표 (잠긴 위치)
            const ex = e.x - center.x;
            const ey = e.y - center.y;
            const along = ex * cosA + ey * sinA;
            if (along < 0 || along > beamRange) continue;
            const perp = ex * perpX + ey * perpY;
            if (Math.abs(perp) > BEAM_HALF_WIDTH) continue;

            e.hp -= BEAM_DAMAGE;
            spawnHitParticles(particles, e.x, e.y, 0xfde047);
            spawnHitParticles(particles, e.x, e.y, 0xfef9c3);
            hitOnce.add(i);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }

      // 1단계 빛/암흑 정지 (조합이 둘 다 흡수)
    } else {
      this.effectManager.stopLightDark();
    }

    // ── 흙+암흑 조합: 유성우 (Meteor Shower — 지속형 다중 운석 낙하) ──
    if (hasEarthDarkCombo) {
      const px = (this._installById.get('c2:암흑,흙') ?? player).x, py = (this._installById.get('c2:암흑,흙') ?? player).y;
      this.effectManager.startEarthDark(px, py);
      this.effectManager.updateEarthDarkPosition(px, py);

      // 이번 프레임에 착탄한 운석들 처리
      const impacts = this.effectManager.earthDarkImpactsThisFrame();
      if (impacts.length > 0) {
        // 운석마다 짧은 임팩트음 — 35ms throttle이 동일 프레임 다발 착탄을 1회로 합치므로 호출은 1회면 충분.
        playMeteorImpact();
        const impactR = this.effectManager.earthDarkImpactRadius();
        const impactR2 = impactR * impactR;
        const METEOR_DAMAGE = 12;
        const KNOCKBACK_MAX = 6;
        const METEOR_STUN_FRAMES = 120; // 2초 (60fps 가정)

        for (const impact of impacts) {
          // spatialHash 재활용: impact 근처 후보만 순회 (O(N)→O(후보))
          const candidates = this.spatialHash.query(impact.x, impact.y, impactR * 2, impactR * 2, enemies.length);
          for (let ci = 0; ci < candidates.length; ci++) {
            const i = candidates[ci];
            const e = enemies[i];
            if (!e.active) continue;
            const dx = e.x - impact.x;
            const dy = e.y - impact.y;
            const d2 = dx * dx + dy * dy;
            if (d2 > impactR2) continue;
            const dist = Math.sqrt(d2) || 1;

            e.hp -= METEOR_DAMAGE;
            // 약한 넉백 (외측)
            const knock = KNOCKBACK_MAX * (1 - dist / impactR);
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
            // ★ 스턴 2초 (이미 더 긴 스턴이 있으면 유지, 아니면 갱신)
            if (!e.stunFrames || e.stunFrames < METEOR_STUN_FRAMES) {
              e.stunFrames = METEOR_STUN_FRAMES;
            }
            // 어둠/모래 히트 파티클
            spawnHitParticles(particles, e.x, e.y, 0x44168b);
            spawnHitParticles(particles, e.x, e.y, 0xa16207);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }

      // 1단계 흙/암흑 정지 (조합이 둘 다 흡수)
    } else {
      this.effectManager.stopEarthDark();
    }

    // ── 불+암흑 조합: 항성 붕괴 (응축→임계→폭발→잔류 사이클) ──
    if (hasFireDarkCombo) {
      const px = (this._installById.get('c2:불,암흑') ?? player).x, py = (this._installById.get('c2:불,암흑') ?? player).y;
      this.effectManager.startFireDark(px, py);
      this.effectManager.updateFireDarkPosition(px, py);

      // 폭발 발동 순간: 광역 처리
      if (this.effectManager.fireDarkBurstFired()) {
        playImpact();
        const center = this.effectManager.fireDarkCenter();
        const burstR = this.effectManager.fireDarkBurstRadius();
        const burstR2 = burstR * burstR;
        const STELLAR_BURST_DAMAGE = 32;
        const STELLAR_KNOCKBACK = 36;
        const STELLAR_BURN_FRAMES = 60;

        const stellarCandidates = this.spatialHash.query(center.x, center.y, burstR * 2, burstR * 2, enemies.length);
        for (let ci = 0; ci < stellarCandidates.length; ci++) {
          const i = stellarCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - center.x;
          const dy = e.y - center.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > burstR2) continue;
          const dist = Math.sqrt(d2) || 1;
          // 메인 데미지
          e.hp -= STELLAR_BURST_DAMAGE;
          // 넉백 (충격파 방향 = 중심에서 바깥, 가까울수록 강함)
          const knock = STELLAR_KNOCKBACK * (1 - dist / burstR);
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
          }
          // 백열 + 진주홍 히트 파티클
          spawnHitParticles(particles, e.x, e.y, 0xffffff);
          spawnHitParticles(particles, e.x, e.y, 0xfb923c);
          spawnHitParticles(particles, e.x, e.y, 0xc2410c);
          // 화상 DoT 등록
          this._stellarBurnTargets.set(i, STELLAR_BURN_FRAMES);
          if (e.hp <= 0) {
            this._stellarBurnTargets.delete(i);
            this.killEnemy(i);
          }
        }
      }

      // ── 블랙홀 페이즈: 강한 흡인 + DoT (사이클의 절반) ── spatialHash 재활용
      if (this.effectManager.fireDarkBlackholeActive()) {
        const center = this.effectManager.fireDarkCenter();
        const bhR = this.effectManager.fireDarkBlackholeRadius();
        const bhR2 = bhR * bhR;
        const bhCandidates = this.spatialHash.query(center.x, center.y, bhR * 2, bhR * 2, enemies.length);
        for (let ci = 0; ci < bhCandidates.length; ci++) {
          const i = bhCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - center.x;
          const dy = e.y - center.y;
          const d2 = dx * dx + dy * dy;
          if (d2 >= bhR2) continue;
          const dist = Math.sqrt(d2) || 1;
          const t = dist / bhR; // 0(중심) ~ 1(가장자리)

          // 흡인 (메일스트롬 4.2보다 약간 약함)
          const pull = 3.5 * (1 - t);
          if (!isBossType(e.type)) {
            e.x -= (dx / dist) * pull;
            e.y -= (dy / dist) * pull;
          }

          // 지속 데미지 (20프레임마다 8뎀)
          if (this.state.frameCount % 20 === 0) {
            e.hp -= 8;
            spawnHitParticles(particles, e.x, e.y, 0xea580c);
            spawnHitParticles(particles, e.x, e.y, 0x44181a);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }

      // 매 프레임: 화상 DoT 진행 (15f마다 6뎀, 60f → 4틱)
      if (this._stellarBurnTargets.size > 0) {
        for (const [ei, framesLeft] of this._stellarBurnTargets) {
          const e = enemies[ei];
          if (!e || !e.active) {
            this._stellarBurnTargets.delete(ei);
            continue;
          }
          const next = framesLeft - 1;
          const elapsed = 60 - next;
          if (elapsed > 0 && elapsed % 15 === 0) {
            e.hp -= 6;
            spawnHitParticles(particles, e.x, e.y, 0xea580c);
            if (e.hp <= 0) {
              this._stellarBurnTargets.delete(ei);
              this.killEnemy(ei);
              continue;
            }
          }
          if (next <= 0) {
            this._stellarBurnTargets.delete(ei);
          } else {
            this._stellarBurnTargets.set(ei, next);
          }
        }
      }

      // 개별 불/암흑 정지 (조합이 둘 다 흡수)
      // 폭발 위치 잠금 중에는 1단계 암흑 잠금도 풀어둠 (다음 사이클이 새 위치에서 시작)
    } else {
      this.effectManager.stopFireDark();
      this._stellarBurnTargets.clear();
    }

    // ── 물+빛+암흑 3단계: 개기일식 (Total Eclipse) ──
    // 5페이즈 사이클: COVERING → TOTALITY → CORONA_BURST → AFTERGLOW → COOLDOWN
    // COVERING 후반~TOTALITY 동안 적 스턴 + 조석 흡인
    // CORONA_BURST 1프레임에 120뎀 광역 + 넉백
    if (hasWaterLightDarkCombo) {
      const px = (this._installById.get('c3:물,빛,암흑') ?? player).x, py = (this._installById.get('c3:물,빛,암흑') ?? player).y;
      this.effectManager.startWaterLightDark(px, py);
      this.effectManager.updateWaterLightDarkPosition(px, py);

      // ── 수렴 페이즈: 조석 흡인 + 스턴 ──
      if (this.effectManager.waterLightDarkShouldFreezeEnemies()) {
        const center = this.effectManager.waterLightDarkConvergeCenter();
        const lerpVal = this.effectManager.waterLightDarkConvergeLerp();
        const isConverging = this.effectManager.waterLightDarkIsConverging();
        const doTick = isConverging && (this.state.frameCount % 20 === 0);
        const RANGE = this.effectManager.waterLightDarkConvergeRange();
        const RANGE2 = RANGE * RANGE;

        for (let i = 0; i < enemies.length; i++) {
          const e = enemies[i];
          if (!e.active) continue;
          e.stunFrames = 2;
          const dx = e.x - center.x;
          const dy = e.y - center.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > RANGE2) continue;
          // 조석 흡인 (수렴 페이즈만)
          if (isConverging) {
            if (!isBossType(e.type)) {
              e.x += (center.x - e.x) * lerpVal;
              e.y += (center.y - e.y) * lerpVal;
            }
          }
          // DoT
          if (doTick) {
            e.hp -= 5;
            spawnHitParticles(particles, e.x, e.y, 0x3b82f6);
            if (e.hp <= 0) {
              this.killEnemy(i);
            }
          }
        }
      }

      // ── CORONA_BURST 발동 1프레임: 광역 120뎀 + 넉백 ──
      if (this.effectManager.waterLightDarkBurstFired()) {
        playDeepBoom();
        const center = this.effectManager.waterLightDarkConvergeCenter();
        const burstR = this.effectManager.waterLightDarkBurstRadius();
        const burstR2 = burstR * burstR;
        const ECLIPSE_DAMAGE = 120;
        const ECLIPSE_KNOCKBACK = 55;

        const eclipseCandidates = this.spatialHash.query(center.x, center.y, burstR * 2, burstR * 2, enemies.length);
        for (let ci = 0; ci < eclipseCandidates.length; ci++) {
          const i = eclipseCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - center.x;
          const dy = e.y - center.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > burstR2) continue;
          const dist = Math.sqrt(d2) || 1;

          e.hp -= ECLIPSE_DAMAGE;
          // 중심에 가까울수록 더 강한 넉백 (최소 30%)
          const knock = ECLIPSE_KNOCKBACK * (0.3 + 0.7 * (1 - dist / burstR));
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
          }
          // 금/보라/청 히트 파티클
          spawnHitParticles(particles, e.x, e.y, 0xfde047); // 금
          spawnHitParticles(particles, e.x, e.y, 0xa78bfa); // 보라
          spawnHitParticles(particles, e.x, e.y, 0x3b82f6); // 청
          if (e.hp <= 0) {
            this.killEnemy(i);
          }
        }
      }

      // 하위 이펙트 정지 — 개기일식이 물/빛/암흑 모두 흡수
    } else {
      this.effectManager.stopWaterLightDark();
    }

    // ── 불+빛+암흑 3단계: 빅뱅 (Big Bang) — 우주 탄생 ──
    // 6페이즈 사이클: CONVERGE → SILENCE → FLASH → EXPLODE → EXPAND → LINGER
    // CONVERGE/SILENCE/FLASH 동안 모든 적 stunFrames + 특이점 lerp
    // EXPLODE 1프레임에 200뎀 광역 + 넉백
    if (hasFireLightDarkCombo) {
      const px = (this._installById.get('c3:불,빛,암흑') ?? player).x, py = (this._installById.get('c3:불,빛,암흑') ?? player).y;
      this.effectManager.startFireLightDark(px, py);
      // ★ 매 프레임 특이점을 캐릭터 위치로 갱신 — 비대칭 수렴 방지 (하단/오른쪽 치우침 해결)
      this.effectManager.updateFireLightDarkPosition(px, py);

      // ── 수렴 페이즈: 모든 적 스턴 + 범위 내 적만 특이점 lerp ──
      if (this.effectManager.fireLightDarkShouldFreezeEnemies()) {
        const center = this.effectManager.fireLightDarkConvergeCenter();
        const lerp = this.effectManager.fireLightDarkConvergeLerp();
        const isConverging = this.effectManager.fireLightDarkConverging();
        const doTick = isConverging && (this.state.frameCount % 20 === 0);
        // 수렴 범위 — 화면 안 적만 수렴시켜 "화면 끝까지 딸려오는" 현상 방지
        const CONVERGE_RANGE = this.effectManager.fireLightDarkExplosionRadius();
        const CONVERGE_RANGE2 = CONVERGE_RANGE * CONVERGE_RANGE;
        for (let i = 0; i < enemies.length; i++) {
          const e = enemies[i];
          if (!e.active) continue;
          // 스턴 — 모든 적 (화면 전체 시간 정지 느낌)
          e.stunFrames = 2;
          // 범위 밖이면 lerp/DoT skip
          const dx = e.x - center.x;
          const dy = e.y - center.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > CONVERGE_RANGE2) continue;
          // 특이점으로 lerp
          if (!isBossType(e.type)) {
            e.x += (center.x - e.x) * lerp;
            e.y += (center.y - e.y) * lerp;
          }
          // CONVERGE 동안 20f마다 5뎀 DoT
          if (doTick) {
            e.hp -= 5;
            spawnHitParticles(particles, e.x, e.y, 0x8b5cf6);
            if (e.hp <= 0) {
              this.killEnemy(i);
            }
          }
        }
      }

      // ── EXPLODE 발동 1프레임: 광역 200뎀 + 넉백 ──
      if (this.effectManager.fireLightDarkExplosionFired()) {
        playDeepBoom();
        const center = this.effectManager.fireLightDarkConvergeCenter();
        const burstR = this.effectManager.fireLightDarkExplosionRadius();
        const burstR2 = burstR * burstR;
        const BIGBANG_DAMAGE = 200;
        const BIGBANG_KNOCKBACK = 35;

        const bigbangCandidates = this.spatialHash.query(center.x, center.y, burstR * 2, burstR * 2, enemies.length);
        for (let ci = 0; ci < bigbangCandidates.length; ci++) {
          const i = bigbangCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - center.x;
          const dy = e.y - center.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > burstR2) continue;
          const dist = Math.sqrt(d2) || 1;

          e.hp -= BIGBANG_DAMAGE;
          // 외측 넉백
          const knock = BIGBANG_KNOCKBACK * (1 - dist / burstR);
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
          }
          // 보라/금/마그마 히트 파티클
          spawnHitParticles(particles, e.x, e.y, 0x8b5cf6);
          spawnHitParticles(particles, e.x, e.y, 0xfacc15);
          spawnHitParticles(particles, e.x, e.y, 0xf97316);
          if (e.hp <= 0) {
            this.killEnemy(i);
          }
        }
      }

      // 하위 이펙트 전부 정지 — 빅뱅이 불/빛/암흑 모두 흡수
    } else {
      this.effectManager.stopFireLightDark();
    }

    // ── 빛+전기+암흑 3단계: 심연 진동 (Voidpulse Cascade) ──
    // 물+빛+전기(Prism Cascade) 구조 미러링. 팔레트만 다크 퍼플, 임팩트는 5초 지속 작은 중력장.
    //   상시 수렴 → chargeT 완료 → 최대 20마리 유도 암흑 레이저 → 명중 시 체인 + 중력장 스폰
    if (hasLightElectricDarkCombo) {
      const px = (this._installById.get('c3:빛,암흑,전기') ?? player).x, py = (this._installById.get('c3:빛,암흑,전기') ?? player).y;
      this.effectManager.startLightElectricDark(px, py);
      this.effectManager.updateLightElectricDarkPosition(px, py);

      // ── 상수 ──
      const SJ_BURST_RANGE = 460;             // 수렴점 기준 타겟 수집 반경
      const SJ_BEAM_DMG = 42;                 // 유도 레이저 명중 피해
      const SJ_CHAIN_RANGE = 160;
      const SJ_CHAIN_COUNT = 3;
      const SJ_CHAIN_DMG = 20;
      const SJ_CHAIN_STUN = 12;
      const SJ_GRAVITY_LERP = 0.04;           // 중력장 흡인 (프레임당 lerp)
      const SJ_GRAVITY_TICK_INTERVAL = 15;    // 중력장 내 15f마다 tick dmg
      const SJ_GRAVITY_TICK_DMG = 2;

      // 유도 레이저 추적 (규칙 5 — 매 프레임)
      this.effectManager.updateLightElectricDarkHoming(1, enemies);

      // 충전 완료 시 타겟 수집 → 이펙트에 전달 (최대 N마리)
      if (this.effectManager.lightElectricDarkChargeReady()) {
        const center = this.effectManager.lightElectricDarkGatherPoint() ?? { x: px, y: py };
        const maxN = this.effectManager.lightElectricDarkMaxStrikeTargets() + this.extraShots('c3:빛,암흑,전기') * 2; // 탄수 1개당 +2
        const cands = this.findClosestEnemies(center.x, center.y, SJ_BURST_RANGE, maxN);
        const targets = cands.map(c => ({
          worldX: enemies[c.idx].x,
          worldY: enemies[c.idx].y,
          enemyIdx: c.idx,
        }));
        this.effectManager.setLightElectricDarkStrikeTargets(targets);
      }

      // 이번 프레임 명중 처리
      const hits = this.effectManager.lightElectricDarkHits();
      if (hits.length > 0) {
        playIsotopeWarp();
        const chainLinesBatch: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
        for (const h of hits) {
          const e = enemies[h.targetIdx];
          if (!e || !e.active) continue;

          // 주 피해
          e.hp -= SJ_BEAM_DMG;
          if (!isBossType(e.type)) {
            e.stunFrames = Math.max(e.stunFrames ?? 0, 8);
          }
          spawnHitParticles(particles, e.x, e.y, 0x8b5cf6);
          spawnHitParticles(particles, e.x, e.y, 0xc4b5fd);
          const hx = e.x;
          const hy = e.y;
          const killed = e.hp <= 0;
          if (killed) this.killEnemy(h.targetIdx);

          // 명중점에 5초 지속 중력장 스폰
          this.effectManager.spawnLightElectricDarkGravity(h.hitX, h.hitY);

          // 체인 전기 — 주변 3마리
          const chainCands = this.spatialHash.query(hx, hy, SJ_CHAIN_RANGE * 2, SJ_CHAIN_RANGE * 2, enemies.length);
          const chainR2 = SJ_CHAIN_RANGE * SJ_CHAIN_RANGE;
          const picks: Array<{ idx: number; d2: number }> = [];
          for (let ci = 0; ci < chainCands.length; ci++) {
            const i = chainCands[ci];
            if (i === h.targetIdx) continue;
            const en = enemies[i];
            if (!en.active) continue;
            const ddx = en.x - hx;
            const ddy = en.y - hy;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 > chainR2) continue;
            picks.push({ idx: i, d2 });
          }
          picks.sort((a, b) => a.d2 - b.d2);
          const top = picks.slice(0, SJ_CHAIN_COUNT);
          let prevX = hx, prevY = hy;
          for (const p of top) {
            const ce = enemies[p.idx];
            chainLinesBatch.push({ x0: prevX, y0: prevY, x1: ce.x, y1: ce.y });
            ce.hp -= SJ_CHAIN_DMG;
            if (!isBossType(ce.type)) {
              ce.stunFrames = Math.max(ce.stunFrames ?? 0, SJ_CHAIN_STUN);
            }
            spawnHitParticles(particles, ce.x, ce.y, 0x8b5cf6);
            spawnHitParticles(particles, ce.x, ce.y, 0xc4b5fd);
            prevX = ce.x;
            prevY = ce.y;
            if (ce.hp <= 0) this.killEnemy(p.idx);
          }
        }
        if (chainLinesBatch.length > 0) {
          this.effectManager.addLightElectricDarkChainLines(chainLinesBatch);
        }
      }

      // 활성 중력장 → 내부 적 흡인 + 주기적 DoT
      const gravities = this.effectManager.lightElectricDarkGravities();
      if (gravities.length > 0) {
        const gR = this.effectManager.lightElectricDarkGravityRadius();
        const gR2 = gR * gR;
        const doTick = this.state.frameCount % SJ_GRAVITY_TICK_INTERVAL === 0;
        for (const g of gravities) {
          const cands = this.spatialHash.query(g.x, g.y, gR * 2, gR * 2, enemies.length);
          for (let ci = 0; ci < cands.length; ci++) {
            const i = cands[ci];
            const en = enemies[i];
            if (!en.active) continue;
            const ddx = g.x - en.x;
            const ddy = g.y - en.y;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 > gR2) continue;
            if (!isBossType(en.type)) {
              en.x += ddx * SJ_GRAVITY_LERP;
              en.y += ddy * SJ_GRAVITY_LERP;
            }
            if (doTick) {
              en.hp -= SJ_GRAVITY_TICK_DMG;
              if (en.hp <= 0) this.killEnemy(i);
            }
          }
        }
      }

      // 하위 이펙트 전부 정지 — 별자리 재단이 빛/전기/암흑 모두 흡수
    } else {
      this.effectManager.stopLightElectricDark();
    }

    // ── 흙+불+암흑 3단계: 심연균열 (Abyssal Rift) ──
    // X자 2대각선 바닥 균열 (45°/135°) — 배경/장판/게이트 없음, 크랙만.
    // 매 프레임: 가까운 크랙 라인으로 약한 끌어당김 (lerp 0.028)
    // 주기적 버스트 (~2.17초): X 전체 펑 + 크랙 근접 적 광역 피해 + 외측 넉백
    if (hasEarthFireDarkCombo) {
      const px = (this._installById.get('c3:불,암흑,흙') ?? player).x, py = (this._installById.get('c3:불,암흑,흙') ?? player).y;
      this.effectManager.startEarthFireDark(px, py);
      this.effectManager.updateEarthFireDarkPosition(px, py);

      const segments = this.effectManager.earthFireDarkCrackSegments();
      const pullRange = this.effectManager.earthFireDarkPullRange();
      const pullRange2 = pullRange * pullRange;
      const pullLerp = this.effectManager.earthFireDarkPullLerp();

      // ── 매 프레임: 가까운 크랙 라인으로 끌어당김 ──
      if (segments.length > 0) {
        for (let i = 0; i < enemies.length; i++) {
          const e = enemies[i];
          if (!e.active) continue;
          if (isBossType(e.type)) continue; // pull 대상 아님

          // 가장 가까운 세그먼트 상 점 찾기
          let minD2 = Infinity;
          let nearestX = e.x;
          let nearestY = e.y;
          const ex = e.x;
          const ey = e.y;
          for (let k = 0; k < segments.length; k++) {
            const seg = segments[k];
            const invSegLen2 = seg.invSegLen2;
            if (invSegLen2 === 0) continue;
            let t = ((ex - seg.x0) * seg.sx + (ey - seg.y0) * seg.sy) * invSegLen2;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
            const cx = seg.x0 + seg.sx * t;
            const cy = seg.y0 + seg.sy * t;
            const ddx = ex - cx;
            const ddy = ey - cy;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 < minD2) {
              minD2 = d2;
              nearestX = cx;
              nearestY = cy;
            }
          }
          if (minD2 < pullRange2) {
            e.x += (nearestX - e.x) * pullLerp;
            e.y += (nearestY - e.y) * pullLerp;
          }
        }
      }

      // ── 버스트 발동: 설치 크랙의 세그먼트 기준 광역 피해 + 대규모 3색 폭발 파티클 ──
      if (this.effectManager.earthFireDarkBurstFired() && segments.length > 0) {
        playRiftBurst();
        const hitThresh = this.effectManager.earthFireDarkBurstHitThreshold();
        const hitThresh2 = hitThresh * hitThresh;
        const dmg = this.effectManager.earthFireDarkBurstDamage();
        const knock = this.effectManager.earthFireDarkBurstKnockback();

        // ── 1) 중앙 + 4 tip 지점에 엔진 폭발 파티클 (흙/불/암흑 3색) ──
        const installedCen = this.effectManager.earthFireDarkInstalledCenter();
        const installedTips = this.effectManager.earthFireDarkInstalledTips();

        // 중앙: 큰 폭발
        spawnExplosionParticles(particles, installedCen.x, installedCen.y, 0x1c1917, 30); // stone-900 (흙)
        spawnExplosionParticles(particles, installedCen.x, installedCen.y, 0xea580c, 30); // orange-600 (불)
        spawnExplosionParticles(particles, installedCen.x, installedCen.y, 0x4c1d95, 30); // violet-900 (암흑)

        // 4 tip: 작은 폭발
        for (const tip of installedTips) {
          spawnExplosionParticles(particles, tip.x, tip.y, 0x44403c, 14); // stone-700 (흙)
          spawnExplosionParticles(particles, tip.x, tip.y, 0xf97316, 14); // orange-500 (불)
          spawnExplosionParticles(particles, tip.x, tip.y, 0x6d28d9, 14); // violet-700 (암흑)
        }

        // ── 2) 크랙 라인 근접 적에 광역 피해 + 넉백 ──
        for (let i = 0; i < enemies.length; i++) {
          const e = enemies[i];
          if (!e.active) continue;

          let hit = false;
          let hitCx = 0;
          let hitCy = 0;
          const ex = e.x;
          const ey = e.y;
          for (let k = 0; k < segments.length; k++) {
            const seg = segments[k];
            const invSegLen2 = seg.invSegLen2;
            if (invSegLen2 === 0) continue;
            let t = ((ex - seg.x0) * seg.sx + (ey - seg.y0) * seg.sy) * invSegLen2;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
            const cx = seg.x0 + seg.sx * t;
            const cy = seg.y0 + seg.sy * t;
            const ddx = ex - cx;
            const ddy = ey - cy;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 < hitThresh2) {
              hit = true;
              hitCx = cx;
              hitCy = cy;
              break;
            }
          }

          if (hit) {
            e.hp -= dmg;
            spawnHitParticles(particles, e.x, e.y, 0x44403c); // stone-700 (흙)
            spawnHitParticles(particles, e.x, e.y, 0xf97316); // orange-500 (불)
            spawnHitParticles(particles, e.x, e.y, 0x6d28d9); // violet-700 (암흑)
            // 외측 넉백 — 크랙에서 수직 방향
            const kdx = e.x - hitCx;
            const kdy = e.y - hitCy;
            const kd = Math.sqrt(kdx * kdx + kdy * kdy) || 1;
            if (!isBossType(e.type)) {
              e.x += (kdx / kd) * knock;
              e.y += (kdy / kd) * knock;
            }
            if (e.hp <= 0) {
              this.killEnemy(i);
            }
          }
        }
      }

      // 하위 이펙트 전부 정지 — 심연균열이 흙/불/암흑 모두 흡수
    } else {
      this.effectManager.stopEarthFireDark();
    }

    // ── 불+전기+암흑 3단계: 연쇄 폭뢰 (Chain Detonation) ──
    // 핵분열 연쇄반응: 1→3→9→... 다분기 동시 폭발.
    // 암흑 마킹 → 화염 폭발 → 전기 아크 3갈래 전이 → 각각 마킹 → 폭발 → ...
    if (hasFireElectricDarkCombo) {
      const px = (this._installById.get('c3:불,암흑,전기') ?? player).x, py = (this._installById.get('c3:불,암흑,전기') ?? player).y;
      this.effectManager.startFireElectricDark();

      const FED_MARK_FIRST = 40;   // 첫 마크 대기 (프레임) — 암흑 마크 충분히 보임
      const FED_MARK_BRANCH = 18;  // 분기 마크 대기 — 연쇄 과정이 눈에 보이는 속도
      const FED_BRANCHES = 3 + this.extraShots('c3:불,암흑,전기');      // 폭발당 분기 수 (+탄수)
      const FED_COOLDOWN = 110 / this.rateMul('c3:불,암흑,전기');
      const FED_RANGE = 450;       // 첫 타겟 탐색 범위
      const FED_HOP_RANGE = 250;   // 분기 탐색 범위
      const FED_BURST_R = 90;      // 폭발 광역 반경
      const FED_BURST_DMG = 60;    // 폭발 직격 뎀
      const FED_SPLASH_DMG = 30;   // 폭발 주변 뎀
      const FED_CHAIN_DMG = 20;    // 전기 전이 뎀
      const FED_KNOCKBACK = 22;    // 폭발 넉백
      // 몹이 빽빽하면 1→3→9→27→81→… 끝없이 번져 화면 전체가 한꺼번에 터진다 (렉).
      // 동시에 대기하는 폭발(연쇄 앞줄)과 연쇄 한 번의 총 폭발 수를 묶어 둔다.
      const FED_MAX_FRONT = 27;    // 1→3→9→27 까지는 그대로, 그 뒤로는 27개씩 번진다
      const FED_MAX_TOTAL = 150;   // 연쇄 한 번에 최대 폭발 수 → 이후 쿨다운

      // ── 새 체인 시작 ──
      if (this._fedPending.length === 0) {
        this._fedCooldown += 1;
        if (this._fedCooldown >= FED_COOLDOWN) {
          const R2 = FED_RANGE * FED_RANGE;
          let bestIdx = -1, bestD2 = R2;
          const initialCandidates = this.spatialHash.query(px, py, FED_RANGE * 2, FED_RANGE * 2, enemies.length);
          for (let ci = 0; ci < initialCandidates.length; ci++) {
            const i = initialCandidates[ci];
            const e = enemies[i];
            if (!e.active) continue;
            const dx = e.x - px, dy = e.y - py;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
          }
          if (bestIdx >= 0) {
            const e = enemies[bestIdx];
            this._fedPending = [{ idx: bestIdx, x: e.x, y: e.y, timer: FED_MARK_FIRST }];
            this._fedUsed.clear();
            this._fedUsed.add(bestIdx);
            this._fedCooldown = 0;
            this._fedTotal = 0;
            this.effectManager.addFEDMark(e.x, e.y, FED_MARK_FIRST);
          }
        }
      }

      // ── 활성 체인: 모든 pending 동시 처리 ──
      if (this._fedPending.length > 0) {
        const newPending: typeof this._fedPending = [];
        let explosionsThisFrame = 0;

        for (let pi = this._fedPending.length - 1; pi >= 0; pi--) {
          const p = this._fedPending[pi];
          p.timer -= 1;
          if (p.timer > 0) {
            newPending.push(p);
            continue;
          }

          // ── 타이머 만료 → 폭발! ──
          explosionsThisFrame++;
          this._fedTotal++;
          const te = enemies[p.idx];
          const detX = (te && te.active) ? te.x : p.x;
          const detY = (te && te.active) ? te.y : p.y;

          // 화염 폭발 비주얼
          this.effectManager.addFEDExplosion(detX, detY);

          // 직격 뎀
          if (te && te.active) {
            te.hp -= FED_BURST_DMG;
            spawnHitParticles(particles, te.x, te.y, 0xef4444);
            spawnHitParticles(particles, te.x, te.y, 0xf97316);
            if (te.hp <= 0) this.killEnemy(p.idx);
          }

          // 광역 스플래시 + 넉백 (spatialHash로 근처 후보만 순회)
          const BR2 = FED_BURST_R * FED_BURST_R;
          const splashCandidates = this.spatialHash.query(detX, detY, FED_BURST_R * 2, FED_BURST_R * 2, enemies.length);
          for (let ci = 0; ci < splashCandidates.length; ci++) {
            const i = splashCandidates[ci];
            const e = enemies[i];
            if (!e.active || i === p.idx) continue;
            const dx = e.x - detX, dy = e.y - detY;
            const d2 = dx * dx + dy * dy;
            if (d2 > BR2) continue;
            const dist = Math.sqrt(d2) || 1;
            e.hp -= FED_SPLASH_DMG;
            const knock = FED_KNOCKBACK * (1 - dist / FED_BURST_R);
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
            spawnHitParticles(particles, e.x, e.y, 0xf97316);
            if (e.hp <= 0) this.killEnemy(i);
          }

          // ── 전기 분기: 가까운 적 최대 3마리에게 전이 (spatialHash로 후보 수집) ──
          const HR2 = FED_HOP_RANGE * FED_HOP_RANGE;
          const candidates: { idx: number; d2: number }[] = [];
          const branchCandidates = this.spatialHash.query(detX, detY, FED_HOP_RANGE * 2, FED_HOP_RANGE * 2, enemies.length);
          for (let ci = 0; ci < branchCandidates.length; ci++) {
            const i = branchCandidates[ci];
            const e = enemies[i];
            if (!e.active || this._fedUsed.has(i)) continue;
            const dx = e.x - detX, dy = e.y - detY;
            const d2 = dx * dx + dy * dy;
            if (d2 < HR2) candidates.push({ idx: i, d2 });
          }
          // 가까운 순 정렬, 최대 BRANCHES개
          candidates.sort((a, b) => a.d2 - b.d2);
          // 앞줄이 꽉 찼거나 총 폭발 수에 닿으면 더 번지지 않는다 (남은 대기 폭발만 마저 터짐)
          const room = Math.min(
            FED_MAX_FRONT - newPending.length - pi,
            FED_MAX_TOTAL - this._fedTotal - newPending.length - pi,
          );
          const branchCount = Math.max(0, Math.min(FED_BRANCHES, candidates.length, room));

          for (let bi = 0; bi < branchCount; bi++) {
            const ne = enemies[candidates[bi].idx];
            const nIdx = candidates[bi].idx;
            this._fedUsed.add(nIdx);

            // 전기 아크 비주얼
            this.effectManager.addFEDArc(detX, detY, ne.x, ne.y);
            // 전기 전이 뎀
            ne.hp -= FED_CHAIN_DMG;
            spawnHitParticles(particles, ne.x, ne.y, 0x22d3ee);
            if (ne.hp <= 0) this.killEnemy(nIdx);

            // 다음 웨이브에 추가 (암흑 마크)
            this.effectManager.addFEDMark(ne.x, ne.y, FED_MARK_BRANCH);
            newPending.push({ idx: nIdx, x: ne.x, y: ne.y, timer: FED_MARK_BRANCH });
          }
        }

        // 핵분열 cascade: 한 프레임에 여러 폭발 가능 (1→3→9), cap 2로 음향 폭주 회피
        if (explosionsThisFrame > 0) {
          const n = Math.min(explosionsThisFrame, 2);
          for (let s = 0; s < n; s++) playImpact();
        }

        this._fedPending = newPending;
      }

      // 하위 이펙트 정지 — 연쇄 폭뢰가 불/전기/암흑 모두 흡수
    } else {
      this.effectManager.stopFireElectricDark();
      this._fedPending = [];
      this._fedUsed.clear();
      this._fedCooldown = 0;
      this._fedTotal = 0;
    }

    // ── 흙+빛+암흑 3단계: 천지섬광 (Earth Flash) ──
    // 시전 위치 고정. 흙 퍼짐 → 블랙홀 흡인 → 섬광 폭발.
    // SPREAD: 흙 퍼짐 + 광자 수렴 시작
    // CONVERGE: 블랙홀이 흙+몬스터 흡인, 광자 급격 수렴
    // FLASH: 섬광 90뎀 + 넉백 35
    if (hasEarthLightDarkCombo) {
      const px = (this._installById.get('c3:빛,암흑,흙') ?? player).x, py = (this._installById.get('c3:빛,암흑,흙') ?? player).y;
      // 시전 위치에서 시작 (따라다니지 않음)
      this.effectManager.startEarthLightDark(px, py);

      // ── CONVERGE: 블랙홀 몬스터 흡인 ──
      if (this.effectManager.earthLightDarkIsConverging()) {
        const anchor = this.effectManager.earthLightDarkAnchor();
        const pullLerp = this.effectManager.earthLightDarkConvergeLerp();
        const range = this.effectManager.earthLightDarkConvergeRange();
        const range2 = range * range;

        const convergeCandidates = this.spatialHash.query(anchor.x, anchor.y, range * 2, range * 2, enemies.length);
        for (let ci = 0; ci < convergeCandidates.length; ci++) {
          const i = convergeCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - anchor.x;
          const dy = e.y - anchor.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > range2) continue;
          if (!isBossType(e.type)) {
            e.x += (anchor.x - e.x) * pullLerp;
            e.y += (anchor.y - e.y) * pullLerp;
          }
        }
      }

      // ── FLASH: 섬광 데미지 + 넉백 ──
      if (this.effectManager.earthLightDarkFlashFired()) {
        playDeepBoom();
        playRollingBoom();
        const anchor = this.effectManager.earthLightDarkAnchor();
        const flashR = this.effectManager.earthLightDarkFlashRadius();
        const flashR2 = flashR * flashR;

        const flashCandidates = this.spatialHash.query(anchor.x, anchor.y, flashR * 2, flashR * 2, enemies.length);
        for (let ci = 0; ci < flashCandidates.length; ci++) {
          const i = flashCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - anchor.x;
          const dy = e.y - anchor.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > flashR2) continue;
          const dist = Math.sqrt(d2) || 1;

          e.hp -= 90;
          const knock = 35 * (0.3 + 0.7 * (1 - dist / flashR));
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
          }
          spawnHitParticles(particles, e.x, e.y, 0xfde047);
          spawnHitParticles(particles, e.x, e.y, 0xfef08a);
          spawnHitParticles(particles, e.x, e.y, 0x8b5cf6);
          if (e.hp <= 0) this.killEnemy(i);
        }
      }

      // 하위 이펙트 정지
    } else {
      this.effectManager.stopEarthLightDark();
    }

    // ── 물+불+전기 3단계: 증기폭뢰 (Steam Thunderbolt) ──
    // 증기 압력 축적(PRESSURE) → 임계 압축(CRITICAL) → 전기 방전 대폭발(RELEASE)
    if (hasWaterFireElectricCombo) {
      const px = (this._installById.get('c3:물,불,전기') ?? player).x, py = (this._installById.get('c3:물,불,전기') ?? player).y;
      this.effectManager.startWaterFireElectric(px, py);
      this.effectManager.updateWaterFireElectricPosition(px, py);

      // ── PRESSURE: 열 틱 데미지 ──
      if (this.effectManager.waterFireElectricIsPressuring()) {
        if (this.state.frameCount % 12 === 0) {
          const heatR = this.effectManager.waterFireElectricHeatRange();
          const heatR2 = heatR * heatR;
          const heatCandidates = this.spatialHash.query(px, py, heatR * 2, heatR * 2, enemies.length);
          for (let ci = 0; ci < heatCandidates.length; ci++) {
            const i = heatCandidates[ci];
            const e = enemies[i];
            if (!e.active) continue;
            const dx = e.x - px, dy = e.y - py;
            if (dx * dx + dy * dy < heatR2) {
              e.hp -= 5;
              spawnHitParticles(particles, e.x, e.y, 0xfb923c);
              if (e.hp <= 0) this.killEnemy(i);
            }
          }
        }
      }

      // ── RELEASE: 대폭발 + 넉백 + 전기 체인 전이 ──
      if (this.effectManager.waterFireElectricReleaseFired()) {
        playDeepBoom();
        const burstR = this.effectManager.waterFireElectricBurstRadius();
        const burstR2 = burstR * burstR;

        // 1) 폭발 데미지 + 넉백
        const hitIndices: number[] = [];
        const releaseCandidates = this.spatialHash.query(px, py, burstR * 2, burstR * 2, enemies.length);
        for (let ci = 0; ci < releaseCandidates.length; ci++) {
          const i = releaseCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - px, dy = e.y - py;
          const d2 = dx * dx + dy * dy;
          if (d2 > burstR2) continue;
          const dist = Math.sqrt(d2) || 1;

          e.hp -= 85;
          const knock = 30 * (0.3 + 0.7 * (1 - dist / burstR));
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
          }
          spawnHitParticles(particles, e.x, e.y, 0xfb923c);
          spawnHitParticles(particles, e.x, e.y, 0xfde047);
          hitIndices.push(i);
          if (e.hp <= 0) this.killEnemy(i);
        }

        // 2) 전기 체인 — 맞은 적 전원에서 동시 확산 (거미줄)
        //    각 피격 적이 시작점, 가장 가까운 미피격 적으로 체인 → 그 적도 시작점 추가 → 반복
        if (hitIndices.length > 0) {
          const chainUsed = new Set<number>(hitIndices);
          const HOP_R2 = 250 * 250;
          const CHAIN_DMG = 20;
          // 현재 웨이브 = 폭발에 맞은 적들
          let wave = hitIndices.filter(idx => enemies[idx].active);

          const HOP_R = 250;
          for (let depth = 0; depth < 4 && wave.length > 0; depth++) {
            const nextWave: number[] = [];
            for (const srcIdx of wave) {
              const src = enemies[srcIdx];
              if (!src.active) continue;
              // 각 시작점에서 가장 가까운 미피격 적 1~2마리로 체인
              const branches = depth === 0 ? 2 : 1;
              // SpatialHash 후보 → 먼저 후보 복사 (다음 query 전에 소비 필수)
              const cand = this.spatialHash.query(src.x, src.y, HOP_R * 2, HOP_R * 2, enemies.length);
              const candidateCopy = cand.slice(); // branch 처리 중 killEnemy가 다시 query 호출할 수 있어 복사
              const found: { idx: number; d2: number }[] = [];
              for (let ci = 0; ci < candidateCopy.length; ci++) {
                const ei = candidateCopy[ci];
                if (chainUsed.has(ei) || !enemies[ei].active) continue;
                const cdx = enemies[ei].x - src.x;
                const cdy = enemies[ei].y - src.y;
                const cd2 = cdx * cdx + cdy * cdy;
                if (cd2 < HOP_R2) found.push({ idx: ei, d2: cd2 });
              }
              found.sort((a, b) => a.d2 - b.d2);
              const branchCount = Math.min(branches, found.length);
              for (let bi = 0; bi < branchCount; bi++) {
                const tgtIdx = found[bi].idx;
                const tgt = enemies[tgtIdx];
                chainUsed.add(tgtIdx);
                // 체인 데미지
                tgt.hp -= CHAIN_DMG;
                spawnHitParticles(particles, tgt.x, tgt.y, 0x22d3ee);
                if (tgt.hp <= 0) this.killEnemy(tgtIdx);
                // 체인 비주얼 (src → tgt)
                this.effectManager.fireWaterFireElectricChain([
                  { x: src.x, y: src.y },
                  { x: tgt.x, y: tgt.y },
                ]);
                nextWave.push(tgtIdx);
              }
            }
            wave = nextWave;
          }
        }
      }

      // 하위 이펙트 정지
    } else {
      this.effectManager.stopWaterFireElectric();
    }

    // ── 물+흙+불 3단계: 원소 유성우 (Elemental Meteor Storm) ──
    // 불 유성 → 마그마 장판 DoT, 물 유성 → 파동 넉백
    if (hasWaterEarthFireCombo) {
      const px = (this._installById.get('c3:물,불,흙') ?? player).x, py = (this._installById.get('c3:물,불,흙') ?? player).y;
      this.effectManager.startWaterEarthFire(px, py);
      this.effectManager.updateWaterEarthFirePosition(px, py);

      const impR = this.effectManager.waterEarthFireImpactRadius();
      const impR2 = impR * impR;

      // 착탄 — 전 유성 직격 뎀 + 타입별 추가 효과
      const imps = this.effectManager.waterEarthFireImpacts();
      if (imps.length > 0) {
        playMeteorImpact();
      }
      for (const imp of imps) {
        const impCandidates = this.spatialHash.query(imp.x, imp.y, impR * 2, impR * 2, enemies.length);
        for (let ci = 0; ci < impCandidates.length; ci++) {
          const i = impCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - imp.x, dy = e.y - imp.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > impR2) continue;
          const dist = Math.sqrt(d2) || 1;
          e.hp -= 14;
          // 물 유성: 추가 넉백
          if (imp.type === 2) {
            const knock = 16 * (1 - dist / impR);
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
          }
          const hitColor = imp.type === 0 ? 0xf97316 : imp.type === 1 ? 0xd4a53c : 0x3b82f6;
          spawnHitParticles(particles, e.x, e.y, hitColor);
          if (e.hp <= 0) this.killEnemy(i);
        }
      }

      // 장판 효과 (매 12f): 마그마=DoT, 정지=스턴, 소용돌이=흡인
      if (this.state.frameCount % 12 === 0) {
        const puddles = this.effectManager.waterEarthFirePuddles();
        for (const p of puddles) {
          const pr2 = p.radius * p.radius;
          const puddleCandidates = this.spatialHash.query(p.x, p.y, p.radius * 2, p.radius * 2, enemies.length);
          for (let ci = 0; ci < puddleCandidates.length; ci++) {
            const i = puddleCandidates[ci];
            const e = enemies[i];
            if (!e.active) continue;
            const dx = e.x - p.x, dy = e.y - p.y;
            const d2 = dx * dx + dy * dy;
            if (d2 > pr2) continue;
            if (p.type === 0) {
              // 마그마: DoT
              e.hp -= 4;
              spawnHitParticles(particles, e.x, e.y, 0xef4444);
            } else if (p.type === 1) {
              // 정지: 스턴
              e.stunFrames = Math.max(e.stunFrames ?? 0, 15);
            } else {
              // 소용돌이: 흡인 (보스 면제)
              const dist = Math.sqrt(d2) || 1;
              if (!isBossType(e.type)) {
                e.x += (p.x - e.x) * 0.04;
                e.y += (p.y - e.y) * 0.04;
              }
            }
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }

      // 하위 이펙트 정지 — 다른 슬롯에서 같은 2원소 조합이 활성 중이면 유지
      if (!hasWaterEarthCombo) this.effectManager.stopWaterEarth();
      if (!hasWaterFireCombo) this.effectManager.stopWaterFire();
      if (!hasEarthFireCombo) this.effectManager.stopEarthFire();
    } else {
      this.effectManager.stopWaterEarthFire();
    }

    // ── 흙+불+전기 3단계: 화산뇌 (Volcanic Thunder) ──
    // 유성우 패턴 (연속 운석 낙하) + 불색 + 착탄 시 전기 체인 확산
    if (hasEarthFireElectricCombo) {
      const px = (this._installById.get('c3:불,전기,흙') ?? player).x, py = (this._installById.get('c3:불,전기,흙') ?? player).y;
      this.effectManager.startEarthFireElectric(px, py);
      this.effectManager.updateEarthFireElectricPosition(px, py);

      const impacts = this.effectManager.earthFireElectricImpactsThisFrame();
      if (impacts.length > 0) {
        // 운석 착탄음 (throttle이 동일 프레임 dedup 처리)
        playMeteorImpact();

        const impR = this.effectManager.earthFireElectricImpactRadius();
        const impR2 = impR * impR;
        const METEOR_DMG = 18;
        const METEOR_KNOCK = 8;
        const CHAIN_DMG = 12;
        const CHAIN_HOP_R2 = 180 * 180;
        let chainHitTotal = 0;

        for (const impact of impacts) {
          // 1) 착탄 데미지 + 넉백
          const hitIndices: number[] = [];
          const impactCandidates = this.spatialHash.query(impact.x, impact.y, impR * 2, impR * 2, enemies.length);
          for (let ci = 0; ci < impactCandidates.length; ci++) {
            const i = impactCandidates[ci];
            const e = enemies[i];
            if (!e.active) continue;
            const dx = e.x - impact.x, dy = e.y - impact.y;
            const d2 = dx * dx + dy * dy;
            if (d2 > impR2) continue;
            const dist = Math.sqrt(d2) || 1;
            e.hp -= METEOR_DMG;
            const knock = METEOR_KNOCK * (1 - dist / impR);
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
            spawnHitParticles(particles, e.x, e.y, 0xf97316);
            hitIndices.push(i);
            if (e.hp <= 0) this.killEnemy(i);
          }

          // 2) 전기 체인 — 피격 적에서 주변으로 확산
          const chainUsed = new Set<number>(hitIndices);
          let wave = hitIndices.filter(idx => enemies[idx].active);
          const CHAIN_HOP_R = 180;
          for (let depth = 0; depth < 3 && wave.length > 0; depth++) {
            const nextWave: number[] = [];
            for (const srcIdx of wave) {
              const src = enemies[srcIdx];
              if (!src.active) continue;
              const cand = this.spatialHash.query(src.x, src.y, CHAIN_HOP_R * 2, CHAIN_HOP_R * 2, enemies.length);
              const candCopy = cand.slice();
              let bestIdx = -1, bestD2 = CHAIN_HOP_R2;
              for (let ci = 0; ci < candCopy.length; ci++) {
                const ei = candCopy[ci];
                if (chainUsed.has(ei) || !enemies[ei].active) continue;
                const cdx = enemies[ei].x - src.x;
                const cdy = enemies[ei].y - src.y;
                const cd2 = cdx * cdx + cdy * cdy;
                if (cd2 < bestD2) { bestD2 = cd2; bestIdx = ei; }
              }
              if (bestIdx < 0) continue;
              chainUsed.add(bestIdx);
              chainHitTotal++;
              enemies[bestIdx].hp -= CHAIN_DMG;
              spawnHitParticles(particles, enemies[bestIdx].x, enemies[bestIdx].y, 0x22d3ee);
              this.effectManager.addEarthFireElectricChain(src.x, src.y, enemies[bestIdx].x, enemies[bestIdx].y);
              if (enemies[bestIdx].hp <= 0) this.killEnemy(bestIdx);
              nextWave.push(bestIdx);
            }
            wave = nextWave;
          }
        }
        if (chainHitTotal > 0) playHitChain(chainHitTotal);
      }

      // 하위 이펙트 정지
    } else {
      this.effectManager.stopEarthFireElectric();
    }

    // ── 흙+불+빛 3단계: 천붕 운석 (Empyrean Meteor) ──
    // 5초 사이클: WARNING(25f) → FALLING(55f) → EMBEDDED(80f, 진동 전조) → DETONATION(70f) → RESTING(70f)
    // DETONATION 진입 1프레임에만 광역 데미지/스턴/넉백 발동.
    if (hasEarthFireLightCombo) {
      const px = (this._installById.get('c3:불,빛,흙') ?? player).x, py = (this._installById.get('c3:불,빛,흙') ?? player).y;
      this.effectManager.startEarthFireLight(px, py);
      this.effectManager.updateEarthFireLightPosition(px, py);

      const impacts = this.effectManager.earthFireLightImpactsThisFrame();
      if (impacts.length > 0) {
        // 천붕 운석 — 5초 cycle 1회 거대 detonation (유성우 패턴 X). 묵직한 boom 유지.
        playImpact();
        const impR = this.effectManager.earthFireLightImpactRadius();
        const impR2 = impR * impR;
        const METEOR_DMG = 280;
        const KNOCKBACK = 40;
        const STUN_FRAMES = 120;
        for (const impact of impacts) {
          const empyreanCandidates = this.spatialHash.query(impact.x, impact.y, impR * 2, impR * 2, enemies.length);
          for (let ci = 0; ci < empyreanCandidates.length; ci++) {
            const i = empyreanCandidates[ci];
            const e = enemies[i];
            if (!e.active) continue;
            const dx = e.x - impact.x, dy = e.y - impact.y;
            const d2 = dx * dx + dy * dy;
            if (d2 > impR2) continue;
            const dist = Math.sqrt(d2) || 1;
            // 거리 감쇠: 중심 1.0 → 외곽 0.5
            const distFactor = 1 - (dist / impR) * 0.5;
            e.hp -= METEOR_DMG * distFactor;
            const knock = KNOCKBACK * (1 - dist / impR);
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
            e.stunFrames = Math.max(e.stunFrames ?? 0, STUN_FRAMES);
            spawnHitParticles(particles, e.x, e.y, 0xf97316);
            spawnHitParticles(particles, e.x, e.y, 0xfef08a);
            spawnHitParticles(particles, e.x, e.y, 0x44403c);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }

      // 하위 이펙트 정지
    } else {
      this.effectManager.stopEarthFireLight();
    }

    // ── 물+흙+암흑 3단계: 은하 소용돌이 (Galactic Vortex) ──
    // 설치형 — 영역 내 적은 중심 lerp + swirl 회전, 코어 닿으면 즉사
    if (hasWaterEarthDarkCombo) {
      const px = (this._installById.get('c3:물,암흑,흙') ?? player).x, py = (this._installById.get('c3:물,암흑,흙') ?? player).y;
      this.effectManager.startWaterEarthDark(px, py);
      this.effectManager.updateWaterEarthDarkPosition(px, py);

      if (this.effectManager.waterEarthDarkIsAbsorbing()) {
        const center = this.effectManager.waterEarthDarkCenter();
        const killR = this.effectManager.waterEarthDarkKillRadius();
        const gravityR = this.effectManager.waterEarthDarkGravityRadius();
        const gravityR2 = gravityR * gravityR;
        const strength = this.effectManager.waterEarthDarkAbsorbStrength();
        const absorbCandidates = this.spatialHash.query(center.x, center.y, gravityR * 2, gravityR * 2, enemies.length);
        for (let ci = 0; ci < absorbCandidates.length; ci++) {
          const i = absorbCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - center.x;
          const dy = e.y - center.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > gravityR2) continue; // 매우 먼 적은 skip (효율)
          const dist = Math.sqrt(d2);
          // 즉사 판정
          if (dist <= killR) {
            this.effectManager.waterEarthDarkSpawnAbsorb(e.x, e.y);
            spawnHitParticles(particles, e.x, e.y, 0xfde68a);
            spawnHitParticles(particles, e.x, e.y, 0x7e22ce);
            this.killEnemy(i);
            continue;
          }
          // radial lerp + swirl 회전 — 보스는 면역
          if (isBossType(e.type)) continue;
          const lerp = this.effectManager.waterEarthDarkPullLerpAt(dist) * strength;
          if (lerp <= 0) continue;
          const swirl = this.effectManager.waterEarthDarkSwirlRateAt(dist) * strength;
          if (swirl > 0.0001 && dist > 0.5) {
            const cosS = Math.cos(swirl);
            const sinS = Math.sin(swirl);
            const rx = dx * cosS - dy * sinS;
            const ry = dx * sinS + dy * cosS;
            e.x = center.x + rx;
            e.y = center.y + ry;
          }
          e.x += (center.x - e.x) * lerp;
          e.y += (center.y - e.y) * lerp;
        }
      }

      // 하위 이펙트 정지 — 다른 슬롯에서 같은 2원소 조합이 활성 중이면 유지
      if (!hasWaterEarthCombo) this.effectManager.stopWaterEarth();
      if (!hasWaterDarkCombo) this.effectManager.stopWaterDark();
      if (!hasEarthDarkCombo) this.effectManager.stopEarthDark();
    } else {
      this.effectManager.stopWaterEarthDark();
    }

    // ── 물+빛+전기 3단계: 프리즘 캐스케이드 (Prism Cascade) ──
    // 반원 돔이 플레이어 머리 위 상시 존재 → 기 모음 (chargeT 0→1) → 20마리로 곡선 유도 레이저 발사
    // → 각 레이저 유도 비행 → 명중 → 3원소 임팩트 + 몬스터간 전기 체인 확산
    // → 반복 (돔 유지)
    if (hasWaterLightElectricCombo) {
      const px = (this._installById.get('c3:물,빛,전기') ?? player).x, py = (this._installById.get('c3:물,빛,전기') ?? player).y;
      this.effectManager.startWaterLightElectric(px, py);
      this.effectManager.updateWaterLightElectricPosition(px, py);

      // ── 충전 완료 감지 → 타겟 수집 → 유도 레이저 spawn ──
      if (this.effectManager.waterLightElectricChargeReady()) {
        const MAX_RANGE = 700;
        const MAX_RANGE2 = MAX_RANGE * MAX_RANGE;
        const maxN = this.effectManager.waterLightElectricMaxStrikeTargets() + this.extraShots('c3:물,빛,전기') * 2; // 탄수 1개당 +2

        const candidates: Array<{ idx: number; d2: number }> = [];
        const rangeCandidates = this.spatialHash.query(px, py, MAX_RANGE * 2, MAX_RANGE * 2, enemies.length);
        for (let ci = 0; ci < rangeCandidates.length; ci++) {
          const i = rangeCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - px;
          const dy = e.y - py;
          const d2 = dx * dx + dy * dy;
          if (d2 <= MAX_RANGE2) {
            candidates.push({ idx: i, d2 });
          }
        }
        candidates.sort((a, b) => a.d2 - b.d2);
        const top = candidates.slice(0, maxN);
        const targets: Array<{ worldX: number; worldY: number; enemyIdx: number }> = [];
        for (const c of top) {
          const e = enemies[c.idx];
          targets.push({ worldX: e.x, worldY: e.y, enemyIdx: c.idx });
        }
        this.effectManager.setWaterLightElectricStrikeTargets(targets);
      }

      // ── 유도 레이저 업데이트 (rule 5 풀 재사용 방어 내장) ──
      this.effectManager.updateWaterLightElectricHoming(1, enemies);

      // ── 이번 프레임 명중 이벤트 처리: 주 피해 + 3원소 임팩트 + 체인 확산 ──
      const hits = this.effectManager.waterLightElectricHitsThisFrame();
      if (hits.length > 0) {
        playIsotopeWarp();
        const PRIMARY_DAMAGE = 220;
        const CHAIN_DAMAGES = [150, 110, 80, 60, 50];
        const CHAIN_COUNT = 5;
        const CHAIN_RANGE = 180;
        const CHAIN_RANGE2 = CHAIN_RANGE * CHAIN_RANGE;

        const chainLinesBatch: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];

        for (const hit of hits) {
          const main = enemies[hit.targetIdx];
          if (!main || !main.active) continue;

          main.hp -= PRIMARY_DAMAGE;
          spawnHitParticles(particles, main.x, main.y, 0xf472b6); // pink
          spawnHitParticles(particles, main.x, main.y, 0x67e8f9); // cyan
          spawnHitParticles(particles, main.x, main.y, 0xa78bfa); // violet

          // 이펙트 임팩트 입자 (링 펄스 + 파편 + 물방울 + 스파크)
          this.effectManager.spawnWaterLightElectricImpact(main.x, main.y);

          // 체인 확산 — 인접 3마리
          const used = new Set<number>();
          used.add(hit.targetIdx);
          let curX = main.x, curY = main.y;
          for (let c = 0; c < CHAIN_COUNT; c++) {
            let bestIdx = -1;
            let bestD2 = Infinity;
            for (let i = 0; i < enemies.length; i++) {
              if (!enemies[i].active || used.has(i)) continue;
              const dx = enemies[i].x - curX;
              const dy = enemies[i].y - curY;
              const d2 = dx * dx + dy * dy;
              if (d2 < bestD2 && d2 <= CHAIN_RANGE2) {
                bestD2 = d2;
                bestIdx = i;
              }
            }
            if (bestIdx < 0) break;
            used.add(bestIdx);
            const ce = enemies[bestIdx];
            chainLinesBatch.push({ x0: curX, y0: curY, x1: ce.x, y1: ce.y });
            ce.hp -= CHAIN_DAMAGES[c];
            spawnHitParticles(particles, ce.x, ce.y, 0x67e8f9);
            spawnHitParticles(particles, ce.x, ce.y, 0xa78bfa);
            curX = ce.x;
            curY = ce.y;
            if (ce.hp <= 0) this.killEnemy(bestIdx);
          }

          if (main.hp <= 0) this.killEnemy(hit.targetIdx);
        }

        if (chainLinesBatch.length > 0) {
          this.effectManager.addWaterLightElectricChainLines(chainLinesBatch);
        }
      }

      // 하위 이펙트 전부 정지
    } else {
      this.effectManager.stopWaterLightElectric();
    }

    // ── 불+빛+전기 3단계: 솔라 폭주 (Solar Ascension) ──
    // 프리즘 캐스케이드 패턴 미러링 — 미니 태양 + 코로나 링 + 플라즈마 웜 (사인 곡선 유도) + 체인 확산
    if (hasFireLightElectricCombo) {
      const px = (this._installById.get('c3:불,빛,전기') ?? player).x, py = (this._installById.get('c3:불,빛,전기') ?? player).y;
      this.effectManager.startFireLightElectric(px, py);
      this.effectManager.updateFireLightElectricPosition(px, py);

      // ── 충전 완료 감지 → 타겟 수집 → 플라즈마 웜 spawn ──
      if (this.effectManager.fireLightElectricChargeReady()) {
        const MAX_RANGE = 700;
        const MAX_RANGE2 = MAX_RANGE * MAX_RANGE;
        const maxN = this.effectManager.fireLightElectricMaxStrikeTargets() + this.extraShots('c3:불,빛,전기') * 2; // 탄수 1개당 +2

        const candidates: Array<{ idx: number; d2: number }> = [];
        const rangeCandidates = this.spatialHash.query(px, py, MAX_RANGE * 2, MAX_RANGE * 2, enemies.length);
        for (let ci = 0; ci < rangeCandidates.length; ci++) {
          const i = rangeCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - px;
          const dy = e.y - py;
          const d2 = dx * dx + dy * dy;
          if (d2 <= MAX_RANGE2) {
            candidates.push({ idx: i, d2 });
          }
        }
        candidates.sort((a, b) => a.d2 - b.d2);
        const top = candidates.slice(0, maxN);
        const targets: Array<{ worldX: number; worldY: number; enemyIdx: number }> = [];
        for (const c of top) {
          const e = enemies[c.idx];
          targets.push({ worldX: e.x, worldY: e.y, enemyIdx: c.idx });
        }
        this.effectManager.setFireLightElectricStrikeTargets(targets);
      }

      // ── 플라즈마 웜 호밍 업데이트 (rule 5 내장) ──
      this.effectManager.updateFireLightElectricHoming(1, enemies);

      // ── 이번 프레임 명중 처리 ──
      const hits = this.effectManager.fireLightElectricHitsThisFrame();
      if (hits.length > 0) {
        playIsotopeWarp();
        const PRIMARY_DAMAGE = 240;
        const CHAIN_DAMAGES = [160, 115, 80, 60, 50];
        const CHAIN_COUNT = 5;
        const CHAIN_RANGE = 180;
        const CHAIN_RANGE2 = CHAIN_RANGE * CHAIN_RANGE;

        const chainLinesBatch: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];

        for (const hit of hits) {
          const main = enemies[hit.targetIdx];
          if (!main || !main.active) continue;

          main.hp -= PRIMARY_DAMAGE;
          spawnHitParticles(particles, main.x, main.y, 0xfde047); // yellow-300
          spawnHitParticles(particles, main.x, main.y, 0xf97316); // orange-500
          spawnHitParticles(particles, main.x, main.y, 0xef4444); // red-500

          // 이펙트 임팩트 입자
          this.effectManager.spawnFireLightElectricImpact(main.x, main.y);

          // 체인 확산 3마리
          const used = new Set<number>();
          used.add(hit.targetIdx);
          let curX = main.x, curY = main.y;
          for (let c = 0; c < CHAIN_COUNT; c++) {
            let bestIdx = -1;
            let bestD2 = Infinity;
            for (let i = 0; i < enemies.length; i++) {
              if (!enemies[i].active || used.has(i)) continue;
              const dx = enemies[i].x - curX;
              const dy = enemies[i].y - curY;
              const d2 = dx * dx + dy * dy;
              if (d2 < bestD2 && d2 <= CHAIN_RANGE2) {
                bestD2 = d2;
                bestIdx = i;
              }
            }
            if (bestIdx < 0) break;
            used.add(bestIdx);
            const ce = enemies[bestIdx];
            chainLinesBatch.push({ x0: curX, y0: curY, x1: ce.x, y1: ce.y });
            ce.hp -= CHAIN_DAMAGES[c];
            spawnHitParticles(particles, ce.x, ce.y, 0xfacc15); // yellow-400
            spawnHitParticles(particles, ce.x, ce.y, 0x7dd3fc); // sky-300 (전기)
            curX = ce.x;
            curY = ce.y;
            if (ce.hp <= 0) this.killEnemy(bestIdx);
          }

          if (main.hp <= 0) this.killEnemy(hit.targetIdx);
        }

        if (chainLinesBatch.length > 0) {
          this.effectManager.addFireLightElectricChainLines(chainLinesBatch);
        }
      }

      // 하위 이펙트 전부 정지
    } else {
      this.effectManager.stopFireLightElectric();
    }

    // ── 물+불+빛 3단계: 무지개 장마 포격 (Rainbow Deluge) ──
    // 캐릭터 머리 위 상시 무지개 증기 구름. 구름 하단 5개 outlet에서 끓는 빗방울이 쏟아짐.
    // 각 빗방울은 가까운 적 방향으로 미세 호밍 (rule 5 내장), 낙하 중 빨→주→노→초→파→남→보 색 순환.
    // 적 히트 시 수평 방사 폭발 (파편 + 무지개 스파크 + 물방울 + 링), 기둥 X.
    if (hasWaterFireLightCombo) {
      const px = (this._installById.get('c3:물,불,빛') ?? player).x, py = (this._installById.get('c3:물,불,빛') ?? player).y;
      this.effectManager.startWaterFireLight(px, py);
      this.effectManager.updateWaterFireLightPosition(px, py);
      this.effectManager.updateWaterFireLightHoming(1, enemies);

      // 이번 프레임 빗방울 히트 → 데미지 처리
      const hits = this.effectManager.waterFireLightHitsThisFrame();
      if (hits.length > 0) {
        playIsotopeWarp();
        const IMPACT_DAMAGE = 55;
        for (const h of hits) {
          const e = enemies[h.enemyIdx];
          if (!e || !e.active) continue;
          e.hp -= IMPACT_DAMAGE;
          // 3원소 히트 파티클
          spawnHitParticles(particles, e.x, e.y, 0xdc2626); // red-600 (불/증기)
          spawnHitParticles(particles, e.x, e.y, 0xfacc15); // yellow-400 (빛)
          spawnHitParticles(particles, e.x, e.y, 0x7dd3fc); // sky-300 (물)
          if (e.hp <= 0) this.killEnemy(h.enemyIdx);
        }
      }

      // 하위 이펙트 전부 정지
    } else {
      this.effectManager.stopWaterFireLight();
    }

    // ── 물+불+암흑 3단계: 종말의 먹구름 (Doomcloud) ──
    // 상시 검은 뇌운 + 사슬 흡인 + 박동 GLSL.
    // 사슬이 범위 내 적에게 연결 (최대 8개, 랜덤 선택) → 구름(=플레이어) 방향으로 끌어당김
    // 연결 중 DoT 7/14f. 플레이어 너무 가까워지면(44px) 구름이 삼킴 + 보너스 40 피해.
    if (hasWaterFireDarkCombo) {
      const px = (this._installById.get('c3:물,불,암흑') ?? player).x, py = (this._installById.get('c3:물,불,암흑') ?? player).y;
      this.effectManager.startWaterFireDark(px, py);
      this.effectManager.updateWaterFireDarkPosition(px, py);
      this.effectManager.updateWaterFireDarkPull(1, enemies);

      // ── 연결된 적 슬로우 (자기이동 55% 감속 — 퀵샌드/폭풍 슬로우와 유사 패턴) ──
      // 적은 AI로 플레이어 방향 이동 → 반대 방향으로 speed*0.55 counter-push
      // = 자신 속도 55% 감소 (사슬 흡인력은 그대로 유지)
      const tethered = this.effectManager.waterFireDarkTetheredIds();
      for (const ei of tethered) {
        const e = enemies[ei];
        if (!e || !e.active) continue;
        const dxp = px - e.x;
        const dyp = py - e.y;
        const dist = Math.sqrt(dxp * dxp + dyp * dyp) || 1;
        const slowStrength = 0.55;
        if (!isBossType(e.type)) {
          e.slow = Math.max(e.slow ?? 0, slowStrength);
        }
      }

      const hits = this.effectManager.waterFireDarkHitsThisFrame();
      if (hits.length > 0) {
        for (const h of hits) {
          const e = enemies[h.enemyIdx];
          if (!e || !e.active) continue;
          e.hp -= h.damage;
          // 히트 파티클은 이펙트 내부 dotSparks가 처리 (불+암흑+크림슨+불씨 4톤 스플래시)
          if (e.hp <= 0) this.killEnemy(h.enemyIdx);
        }
      }

      // 하위 이펙트 전부 정지
    } else {
      this.effectManager.stopWaterFireDark();
    }

    // ── 물+전기+암흑 3단계: 흑뢰 토네이도 (Dark Thunder Tornado) ──
    // 설치형 — 첫 활성 시 플레이어 위치에 토네이도가 꽂혀서 고정.
    // 흡인(260px) + 중심강타(28) + DoT(6/14f) + 천천히 전이되는 체인 번개(45f주기, 4hop 10f딜레이).
    if (hasWaterElectricDarkCombo) {
      const px = (this._installById.get('c3:물,암흑,전기') ?? player).x, py = (this._installById.get('c3:물,암흑,전기') ?? player).y;
      if (!this._waterElectricDarkPlaced) {
        this._waterElectricDarkPlaced = true;
        this._waterElectricDarkPosX = px;
        this._waterElectricDarkPosY = py;
        this.effectManager.startWaterElectricDark(px, py);
      }
      this.effectManager.updateWaterElectricDarkPull(1, enemies);

      const hits = this.effectManager.waterElectricDarkHitsThisFrame();
      if (hits.length > 0) {
        for (const h of hits) {
          const e = enemies[h.enemyIdx];
          if (!e || !e.active) continue;
          e.hp -= h.damage;
          if (e.hp <= 0) this.killEnemy(h.enemyIdx);
        }
      }

      // 하위 이펙트 정지
    } else {
      if (this._waterElectricDarkPlaced) {
        this._waterElectricDarkPlaced = false;
        this.effectManager.stopWaterElectricDark();
      }
    }

    // ── 물+흙+빛 3단계: 사구아로 선인장 (Saguaro Sentinel) ──
    // 설치형 — 첫 활성 시 플레이어 위치에 선인장이 솟아오름.
    // 가시 30+개에서 시안/금색 호밍 레이저 13발/초 빠르게 격발 (촥촥촥촥), 적당 22 데미지.
    if (hasWaterEarthLightCombo) {
      const px = (this._installById.get('c3:물,빛,흙') ?? player).x, py = (this._installById.get('c3:물,빛,흙') ?? player).y;
      if (!this._waterEarthLightPlaced) {
        this._waterEarthLightPlaced = true;
        this._waterEarthLightPosX = px;
        this._waterEarthLightPosY = py;
        this.effectManager.startWaterEarthLight(px, py);
      }
      this.effectManager.updateWaterEarthLightLasers(1, enemies);

      const hits = this.effectManager.waterEarthLightHitsThisFrame();
      if (hits.length > 0) {
        playIsotopeWarp();
        for (const h of hits) {
          const e = enemies[h.enemyIdx];
          if (!e || !e.active) continue;
          e.hp -= h.damage; // laser=32, needle=8 (효과 내부에서 결정)
          if (e.hp <= 0) this.killEnemy(h.enemyIdx);
        }
      }

      // 하위 이펙트 정지 — 다른 슬롯에서 같은 2원소 조합이 활성 중이면 유지
      if (!hasWaterEarthCombo) this.effectManager.stopWaterEarth();
      if (!hasWaterLightCombo) this.effectManager.stopWaterLight();
      if (!hasEarthLightCombo) this.effectManager.stopEarthLight();
    } else {
      if (this._waterEarthLightPlaced) {
        this._waterEarthLightPlaced = false;
        this.effectManager.stopWaterEarthLight();
      }
    }


    // ── 흙+빛+전기 3단계: 크리스탈 뇌격 (Crystal Thunder) ──
    // 8 크리스탈 tight follow + tangent 배치 + 전기 벽 연결
    // 각 크리스탈이 빠른 충전으로 유도 미사일 "푱푱푱푱" 발사
    // 전기 벽에 닿으면 강한 슬로우 + DoT + 체인 확산
    if (hasEarthLightElectricCombo) {
      const px = (this._installById.get('c3:빛,전기,흙') ?? player).x, py = (this._installById.get('c3:빛,전기,흙') ?? player).y;
      this.effectManager.startEarthLightElectric(px, py);
      this.effectManager.updateEarthLightElectricPosition(px, py);

      const RING_RADIUS = 130;

      // ── 준비 완료 크리스탈 → 타겟 수집 → 유도 미사일 발사 ──
      const readyList = this.effectManager.earthLightElectricReadyCrystals();
      if (readyList.length > 0) {
        const MAX_RANGE = 700;
        const MAX_RANGE2 = MAX_RANGE * MAX_RANGE;
        const fires: Array<{
          crystalIdx: number;
          targetX: number;
          targetY: number;
          enemyIdx: number;
        }> = [];
        const used = new Set<number>();

        const perCrystal = 1 + this.extraShots('c3:빛,전기,흙');
        for (const r of readyList) {
          for (let shot = 0; shot < perCrystal; shot++) {
            let bestIdx = -1;
            let bestD2 = Infinity;
            const crystalCandidates = this.spatialHash.query(r.worldX, r.worldY, MAX_RANGE * 2, MAX_RANGE * 2, enemies.length);
            for (let ci = 0; ci < crystalCandidates.length; ci++) {
              const i = crystalCandidates[ci];
              const e = enemies[i];
              if (!e.active || used.has(i)) continue;
              const dx = e.x - r.worldX;
              const dy = e.y - r.worldY;
              const d2 = dx * dx + dy * dy;
              if (d2 < bestD2 && d2 <= MAX_RANGE2) {
                bestD2 = d2;
                bestIdx = i;
              }
            }
            if (bestIdx >= 0) {
              used.add(bestIdx);
              const e = enemies[bestIdx];
              fires.push({
                crystalIdx: r.crystalIdx,
                targetX: e.x,
                targetY: e.y,
                enemyIdx: bestIdx,
              });
            } else break; // 더 쏠 적이 없음
          }
        }
        if (fires.length > 0) {
          this.effectManager.fireEarthLightElectricMissiles(fires);
        }
      }

      // ── 유도 미사일 호밍 업데이트 ──
      this.effectManager.updateEarthLightElectricHoming(1, enemies);

      // ── 미사일 명중 처리 ──
      const hits = this.effectManager.earthLightElectricHitsThisFrame();
      if (hits.length > 0) {
        playIsotopeWarp();
        const PRIMARY_DAMAGE = 180;
        const MISSILE_STUN = 25;
        const CHAIN_DAMAGES_HIT = [130, 95, 65, 50, 40];
        const CHAIN_COUNT_HIT = 5;
        const CHAIN_RANGE_HIT = 170;
        const CHAIN_RANGE_HIT2 = CHAIN_RANGE_HIT * CHAIN_RANGE_HIT;

        const hitChainBatch: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];

        for (const hit of hits) {
          const main = enemies[hit.targetIdx];
          if (!main || !main.active) continue;

          main.hp -= PRIMARY_DAMAGE;
          main.stunFrames = Math.max(main.stunFrames || 0, MISSILE_STUN);
          spawnHitParticles(particles, main.x, main.y, 0xfde047);
          spawnHitParticles(particles, main.x, main.y, 0xfbbf24);
          spawnHitParticles(particles, main.x, main.y, 0x7dd3fc);
          this.effectManager.spawnEarthLightElectricImpact(main.x, main.y);

          // 체인 확산 (명중 후)
          const usedHitChain = new Set<number>();
          usedHitChain.add(hit.targetIdx);
          let curX = main.x, curY = main.y;
          for (let c = 0; c < CHAIN_COUNT_HIT; c++) {
            let bestIdx = -1;
            let bestD2 = Infinity;
            for (let i = 0; i < enemies.length; i++) {
              if (!enemies[i].active || usedHitChain.has(i)) continue;
              const dx = enemies[i].x - curX;
              const dy = enemies[i].y - curY;
              const d2 = dx * dx + dy * dy;
              if (d2 < bestD2 && d2 <= CHAIN_RANGE_HIT2) {
                bestD2 = d2;
                bestIdx = i;
              }
            }
            if (bestIdx < 0) break;
            usedHitChain.add(bestIdx);
            const ce = enemies[bestIdx];
            hitChainBatch.push({ x0: curX, y0: curY, x1: ce.x, y1: ce.y });
            ce.hp -= CHAIN_DAMAGES_HIT[c];
            spawnHitParticles(particles, ce.x, ce.y, 0xfacc15);
            spawnHitParticles(particles, ce.x, ce.y, 0x7dd3fc);
            curX = ce.x;
            curY = ce.y;
            if (ce.hp <= 0) this.killEnemy(bestIdx);
          }

          if (main.hp <= 0) this.killEnemy(hit.targetIdx);
        }

        if (hitChainBatch.length > 0) {
          this.effectManager.addEarthLightElectricChainLines(hitChainBatch);
        }
      }

      // ── 벽(연결 라인) 터치 검사: 강한 슬로우 + DoT + 체인 ──
      const segments = this.effectManager.earthLightElectricConnectionSegments();
      if (segments.length > 0) {
        const TOUCH_THRESHOLD = 22;
        const TOUCH_THRESHOLD2 = TOUCH_THRESHOLD * TOUCH_THRESHOLD;
        const CHECK_RANGE = RING_RADIUS + TOUCH_THRESHOLD + 10;
        const CHECK_RANGE2 = CHECK_RANGE * CHECK_RANGE;
        const LINE_DOT = 18;
        const STUN_FRAMES = 10;
        const DOT_INTERVAL = 25;
        const doTick = this.state.frameCount % DOT_INTERVAL === 0;
        // 성능 캡: 밀집 시 렉 방지
        const MAX_IMPACTS_PER_TICK = 3;
        const MAX_CHAIN_SOURCES = 6;

        const chainLinesBatch: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
        const touchedEnemies: number[] = [];
        let impactCount = 0;

        const wallCandidates = this.spatialHash.query(px, py, CHECK_RANGE * 2, CHECK_RANGE * 2, enemies.length);
        for (let ci = 0; ci < wallCandidates.length; ci++) {
          const i = wallCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;

          // 원거리 컬링
          const edx = e.x - px;
          const edy = e.y - py;
          const ed2 = edx * edx + edy * edy;
          if (ed2 > CHECK_RANGE2) continue;

          // 라인 터치 체크
          let lineTouched = false;
          for (const seg of segments) {
            const sx = seg.x1 - seg.x0;
            const sy = seg.y1 - seg.y0;
            const segLen2 = sx * sx + sy * sy;
            if (segLen2 < 0.01) continue;
            let t = ((e.x - seg.x0) * sx + (e.y - seg.y0) * sy) / segLen2;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
            const cx = seg.x0 + sx * t;
            const cy = seg.y0 + sy * t;
            const ddx = e.x - cx;
            const ddy = e.y - cy;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 < TOUCH_THRESHOLD2) {
              lineTouched = true;
              break;
            }
          }

          if (lineTouched) {
            // ── 강한 슬로우 65% (매 프레임, 벽에 갇힌 느낌) — 보스는 면역 ──
            const WALL_SLOW = 0.65;
            const edist = Math.sqrt(ed2);
            if (edist > 0.1 && !isBossType(e.type)) {
              const toPlayerX = (px - e.x) / edist;
              const toPlayerY = (py - e.y) / edist;
              e.slow = Math.max(e.slow ?? 0, WALL_SLOW);
            }
          }

          if (lineTouched && doTick) {
            e.hp -= LINE_DOT;
            e.stunFrames = Math.max(e.stunFrames || 0, STUN_FRAMES);
            spawnHitParticles(particles, e.x, e.y, 0xfde047);
            spawnHitParticles(particles, e.x, e.y, 0x7dd3fc);
            // ★ 임팩트 풀 버스트는 틱당 최대 3개로 캡 (밀집 시 렉 방지)
            if (impactCount < MAX_IMPACTS_PER_TICK) {
              this.effectManager.spawnEarthLightElectricImpact(e.x, e.y);
              impactCount++;
            }
            touchedEnemies.push(i);
            if (e.hp <= 0) {
              this.killEnemy(i);
            }
          }
        }

        // ── 체인 확산 (소스 최대 6개로 캡) ──
        if (doTick && touchedEnemies.length > 0) {
          const CHAIN_RANGE = 160;
          const CHAIN_RANGE2 = CHAIN_RANGE * CHAIN_RANGE;
          const CHAIN_DAMAGES = [14, 10, 7, 6, 5];
          const CHAIN_COUNT = 5;
          const chainSourceLimit = Math.min(touchedEnemies.length, MAX_CHAIN_SOURCES);

          for (let si = 0; si < chainSourceLimit; si++) {
            const fromIdx = touchedEnemies[si];
            const fromE = enemies[fromIdx];
            if (!fromE.active) continue;
            let curX = fromE.x, curY = fromE.y;
            const localUsed = new Set<number>([fromIdx]);

            for (let c = 0; c < CHAIN_COUNT; c++) {
              let bestIdx = -1;
              let bestD2 = Infinity;
              for (let i = 0; i < enemies.length; i++) {
                if (!enemies[i].active || localUsed.has(i)) continue;
                const dx = enemies[i].x - curX;
                const dy = enemies[i].y - curY;
                const d2 = dx * dx + dy * dy;
                if (d2 < bestD2 && d2 <= CHAIN_RANGE2) {
                  bestD2 = d2;
                  bestIdx = i;
                }
              }
              if (bestIdx < 0) break;
              localUsed.add(bestIdx);
              const ce = enemies[bestIdx];
              chainLinesBatch.push({ x0: curX, y0: curY, x1: ce.x, y1: ce.y });
              ce.hp -= CHAIN_DAMAGES[c];
              spawnHitParticles(particles, ce.x, ce.y, 0xfacc15);
              spawnHitParticles(particles, ce.x, ce.y, 0x7dd3fc);
              curX = ce.x;
              curY = ce.y;
              if (ce.hp <= 0) this.killEnemy(bestIdx);
            }
          }

          // 체인 소스 캡에 걸려도 나머지 적은 이미 DoT+스턴 받음
          // 피해 차이 없음, 시각 체인만 제한

          if (chainLinesBatch.length > 0) {
            this.effectManager.addEarthLightElectricChainLines(chainLinesBatch);
          }
        }
      }

      // 하위 이펙트 전부 정지
    } else {
      this._crystalPulseTimer = 0;
      this.effectManager.stopEarthLightElectric();
    }

    // 불 single은 함수 끝 독립 블록으로 이동

    // ── 빛+전기 조합 vs 개별 (hasLightElectricCombo는 상단 플래그 섹션에서 선언) ──

    if (hasFireElectricCombo) {
      const px = (this._installById.get('c2:불,전기') ?? player).x, py = (this._installById.get('c2:불,전기') ?? player).y;
      // ── 불+전기 조합: 체인 봄버 ──
      // 푸른 전기 체인 → 적에 도달 후 10f 시차 → 적 위치마다 화염 폭발 다중
      // 1단계 빛/전기 정지

      const CHAIN_NODE_MAX_TRAVEL = 120; // 1프레임에 적이 이동할 수 있는 거리 임계 (이상이면 풀 재사용 의심)
      const CHAIN_RANGE = 400;
      const CHAIN_HOP = 200;
      const MAX_CHAIN = 8;
      const FIRE_ELECTRIC_COOLDOWN = 90 / this.rateMul('c2:불,전기'); // 1.5초마다 새 체인 (속도 강화로 단축)
      const EXPLOSION_DELAY = 10; // 적 도달 후 10f 지연 후 폭발
      const CHAIN_DELAY_PER_HOP = 5; // 1단계 전기와 동일 (체인 시차)
      const CHAIN_DAMAGE_MAX = 10;
      const EXPLOSION_DAMAGE = 22;

      this._fireElectricTimer++;
      if (this._fireElectricTimer >= FIRE_ELECTRIC_COOLDOWN) {
        this._fireElectricTimer = 0;

        // 3개 체인을 동시에 발사 (공용 used set으로 체인끼리 중복 타겟 방지)
        const NUM_CHAINS = 3 + this.extraShots('c2:불,전기'); // +탄수
        const globalUsed = new Set<number>();
        const allChainTargets: number[] = []; // 노드 추적용 (모든 체인 통합)

        for (let chainNum = 0; chainNum < NUM_CHAINS; chainNum++) {
          const chainTargets: number[] = [];
          let curX = px, curY = py;

          for (let chain = 0; chain < MAX_CHAIN; chain++) {
            const maxD = chain === 0 ? CHAIN_RANGE : CHAIN_HOP;
            const maxD2 = maxD * maxD;
            const candidates = this.spatialHash.query(curX, curY, maxD * 2, maxD * 2, enemies.length);
            let bestIdx = -1, bestDist = Infinity;
            for (let ci = 0; ci < candidates.length; ci++) {
              const ei = candidates[ci];
              if (!enemies[ei].active || globalUsed.has(ei)) continue;
              const dx = enemies[ei].x - curX;
              const dy = enemies[ei].y - curY;
              const d = dx * dx + dy * dy;
              if (d < bestDist && d <= maxD2) {
                bestDist = d; bestIdx = ei;
              }
            }
            if (bestIdx < 0) break;
            chainTargets.push(bestIdx);
            globalUsed.add(bestIdx);
            curX = enemies[bestIdx].x;
            curY = enemies[bestIdx].y;
          }

          if (chainTargets.length === 0) break; // 타겟 소진

          // 체인 즉발 데미지 (전기 본체)
          for (let ci = 0; ci < chainTargets.length; ci++) {
            const e = enemies[chainTargets[ci]];
            const dmg = Math.max(4, CHAIN_DAMAGE_MAX - ci);
            e.hp -= dmg;
            spawnHitParticles(particles, e.x, e.y, 0xdc2626);
            if (e.hp <= 0) {
              this.killEnemy(chainTargets[ci]);
            }
          }

          // 이 체인의 시각 볼트 발동 (fireChain은 bolts 배열에 append — 여러 번 호출 OK)
          const chainPoints: Array<{ x: number; y: number }> = [{ x: px, y: py }];
          for (const ci of chainTargets) {
            chainPoints.push({ x: enemies[ci].x, y: enemies[ci].y });
          }
          this.effectManager.fireFireElectricChain(chainPoints);

          // 각 체인 노드마다 폭발 예약
          for (let ci = 0; ci < chainTargets.length; ci++) {
            const e = enemies[chainTargets[ci]];
            if (!e || !e.active) continue;
            this._fireElectricPendingExplosions.push({
              lastX: e.x,
              lastY: e.y,
              timer: ci * CHAIN_DELAY_PER_HOP + EXPLOSION_DELAY,
            });
          }

          allChainTargets.push(...chainTargets);
        }

        if (allChainTargets.length > 0) playHitChain(allChainTargets.length);

        // 다중 체인: 볼트 수명이 짧아 적 추적 불필요 — 빈 배열로 두어 updateChainPositions 스킵
        this._fireElectricChainNodes = [];
      }

      // 매 프레임 체인 볼트 좌표 갱신 — enemies 풀 재사용 방어 (거리 체크)
      if (this._fireElectricChainNodes.length > 0) {
        const livePositions: Array<{ x: number; y: number }> = [{ x: px, y: py }];
        for (const node of this._fireElectricChainNodes) {
          const e = enemies[node.enemyIdx];
          if (e && e.active) {
            // 거리 체크: 직전 프레임 좌표와 너무 멀면 풀 재사용으로 간주 → 직전 좌표 유지
            const dxn = e.x - node.lastX;
            const dyn = e.y - node.lastY;
            if (dxn * dxn + dyn * dyn <= CHAIN_NODE_MAX_TRAVEL * CHAIN_NODE_MAX_TRAVEL) {
              node.lastX = e.x;
              node.lastY = e.y;
            }
          }
          // 적이 죽었거나 거리 초과면 lastX/Y 유지 (점프 방지)
          livePositions.push({ x: node.lastX, y: node.lastY });
        }
        this.effectManager.updateFireElectricChainPositions(livePositions);
      }

      // 폭발 예약 처리: 매 프레임 타이머 감소, 0 도달 시 고정 좌표에서 발동
      // (적 추적 안 함 — enemies 풀이 재사용되므로 인덱스 추적은 불안정)
      // 시차 10f 동안 적이 거의 못 움직이므로 처음 좌표로 충분
      for (let i = this._fireElectricPendingExplosions.length - 1; i >= 0; i--) {
        const pe = this._fireElectricPendingExplosions[i];
        pe.timer--;
        if (pe.timer <= 0) {
          // 폭발 발동 (생성 시점 고정 좌표)
          const ex = pe.lastX;
          const ey = pe.lastY;
          const explosionR = this.effectManager.fireElectricExplosionRadius();
          const explosionR2 = explosionR * explosionR;

          // 시각
          this.effectManager.spawnFireElectricExplosion(ex, ey);

          // 광역 데미지 (폭발 반경 내 적)
          const explCandidates = this.spatialHash.query(ex, ey, explosionR * 2, explosionR * 2, enemies.length);
          for (let eci = 0; eci < explCandidates.length; eci++) {
            const ej = explCandidates[eci];
            const target = enemies[ej];
            if (!target.active) continue;
            const dx = target.x - ex;
            const dy = target.y - ey;
            const d2 = dx * dx + dy * dy;
            if (d2 > explosionR2) continue;
            target.hp -= EXPLOSION_DAMAGE;
            // 화염 히트 파티클
            spawnHitParticles(particles, target.x, target.y, 0xfb923c);
            spawnHitParticles(particles, target.x, target.y, 0xfde047);
            // 가벼운 넉백
            const dist = Math.sqrt(d2) || 1;
            const knock = 8 * (1 - dist / explosionR);
            target.x += (dx / dist) * knock;
            target.y += (dy / dist) * knock;
            if (target.hp <= 0) this.killEnemy(ej);
          }

          this._fireElectricPendingExplosions.splice(i, 1);
        }
      }
    } else {
      this.effectManager.stopFireElectric();
      this._fireElectricTimer = 0;
      this._fireElectricChainNodes = [];
      this._fireElectricPendingExplosions = [];
    }

    if (hasLightElectricCombo) {
      const px = (this._installById.get('c2:빛,전기') ?? player).x, py = (this._installById.get('c2:빛,전기') ?? player).y;
      // ── 빛+전기 조합: 프리즘 방전 (금빛 체인 라이트닝) ──
      const chainRange = 500;     // 전기 1단계(400)보다 넓음
      const chainHopRange = 220;  // 전기 1단계(180)보다 넓음
      const maxChain = 12;        // 전기 1단계(10)보다 많음

      this.effectManager.startLightElectric(px, py);
      this.effectManager.updateLightElectricPosition(px, py);

      // 차징 완료 → 3개 체인 동시 발사
      if (this.effectManager.lightElectricChainFired()) {
        const NUM_CHAINS = 3 + this.extraShots('c2:빛,전기'); // +탄수
        const globalUsed = new Set<number>();

        for (let chainNum = 0; chainNum < NUM_CHAINS; chainNum++) {
          const chainTargets: number[] = [];
          let curX = px, curY = py;

          for (let chain = 0; chain < maxChain; chain++) {
            const maxD = chain === 0 ? chainRange : chainHopRange;
            const maxD2 = maxD * maxD;
            const candidates = this.spatialHash.query(curX, curY, maxD * 2, maxD * 2, enemies.length);
            let bestIdx = -1, bestDist = Infinity;
            for (let ci = 0; ci < candidates.length; ci++) {
              const ei = candidates[ci];
              if (!enemies[ei].active || globalUsed.has(ei)) continue;
              const dx = enemies[ei].x - curX;
              const dy = enemies[ei].y - curY;
              const d = dx * dx + dy * dy;
              if (d < bestDist && d <= maxD2) {
                bestDist = d; bestIdx = ei;
              }
            }
            if (bestIdx < 0) break;
            chainTargets.push(bestIdx);
            globalUsed.add(bestIdx);
            curX = enemies[bestIdx].x;
            curY = enemies[bestIdx].y;
          }

          if (chainTargets.length === 0) break;

          // 데미지 (순차 감소)
          for (let ci = 0; ci < chainTargets.length; ci++) {
            const e = enemies[chainTargets[ci]];
            const dmg = Math.max(8, 22 - ci * 2);
            e.hp -= dmg;
            spawnHitParticles(particles, e.x, e.y, 0xfde047);
            if (e.hp <= 0) this.killEnemy(chainTargets[ci]);
          }

          // 시각 볼트 발동 (append)
          const chainPoints: Array<{ x: number; y: number }> = [{ x: px, y: py }];
          for (const ci of chainTargets) {
            chainPoints.push({ x: enemies[ci].x, y: enemies[ci].y });
          }
          this.effectManager.fireLightElectricChain(chainPoints);
        }

        if (globalUsed.size > 0) playHitChain(globalUsed.size);

        // 다중 체인: 볼트 수명이 짧아 적 추적 불필요
        this._electricChainNodes = [];
      }

      // 매 프레임: 볼트 좌표를 적 현재 위치로 갱신 — 거리 체크로 풀 재사용 방어
      if (this._electricChainNodes.length > 0) {
        const NODE_MAX_TRAVEL = 120;
        const livePositions: Array<{ x: number; y: number }> = [{ x: px, y: py }];
        for (const node of this._electricChainNodes) {
          const e = enemies[node.enemyIdx];
          if (e && e.active) {
            const dxn = e.x - node.lastX;
            const dyn = e.y - node.lastY;
            if (dxn * dxn + dyn * dyn <= NODE_MAX_TRAVEL * NODE_MAX_TRAVEL) {
              node.lastX = e.x;
              node.lastY = e.y;
            }
          }
          livePositions.push({ x: node.lastX, y: node.lastY });
        }
        this.effectManager.updateLightElectricChainPositions(livePositions);
      }

      // 개별 빛/전기 이펙트 중지
      this._electricTimer = 0;
    } else {
      // 조합 아닐 때 조합 이펙트 중지
      this.effectManager.stopLightElectric();

      // 빛/전기 single은 함수 끝 독립 블록으로 이동
    }

    // ── 전기 × 3 (AAA) — 뇌신의 분노 (사방 체인 폭주) ──
    // 슬롯이 모두 전기일 때만 발동. 매 BURST_INTERVAL마다 캐릭터에서 가까운 N명 적에게
    // 동시 1단계 체인 발사 (각 5연쇄). 1단계 fireChain 패턴을 N개 그룹 동시 실행.
    if (hasElectricUltimate) {
      const px = (this._installById.get('ult:전기') ?? player).x, py = (this._installById.get('ult:전기') ?? player).y;
      const BURST_INTERVAL = 30 / this.rateMul('ult:전기');         // 0.5초 주기 (속도 강화로 단축)
      const CHAIN_GROUPS = 8 + this.extraShots('ult:전기');      // 사방 동시 체인 수 (+탄수)
      const CHAIN_HOPS = 5;             // 각 체인 5연쇄 (1단계와 동일)
      const FIRST_RANGE = 400;          // 첫 적까지 거리
      const HOP_RANGE = 180;            // 체인 hop 사거리

      if (!this._electricUltimateActive) {
        this.effectManager.startElectricUltimate();
        this._electricUltimateActive = true;
        this._electricUltimateBurstTimer = 0;
        this._electricUltimateChainGroups = [];
      }

      // ── 발사 주기 ──
      this._electricUltimateBurstTimer++;
      if (this._electricUltimateBurstTimer >= BURST_INTERVAL) {
        this._electricUltimateBurstTimer = 0;

        // 시작점: 캐릭터로부터 가까운 적 N명을 동시 발사 시작점으로
        const initialRanked: Array<{ i: number; d2: number }> = [];
        const initCandidates = this.spatialHash.query(px, py, FIRST_RANGE * 2, FIRST_RANGE * 2, enemies.length);
        for (let ci = 0; ci < initCandidates.length; ci++) {
          const i = initCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dxe = e.x - px;
          const dye = e.y - py;
          const d2 = dxe * dxe + dye * dye;
          if (d2 > FIRST_RANGE * FIRST_RANGE) continue;
          initialRanked.push({ i, d2 });
        }
        initialRanked.sort((a, b) => a.d2 - b.d2);
        const initialPicks = initialRanked.slice(0, CHAIN_GROUPS);

        // 각 그룹마다 1단계 체인 5연쇄 빌드
        const chains: Array<Array<{ x: number; y: number }>> = [];
        const chainGroups: Array<Array<{ enemyIdx: number; lastX: number; lastY: number }>> = [];
        const usedGlobal = new Set<number>(); // 그룹 간 중복 방지

        for (const init of initialPicks) {
          if (usedGlobal.has(init.i)) continue;
          const startE = enemies[init.i];
          if (!startE.active) continue;

          // 1단계 fireChain 패턴: [캐릭터, 적1, 적2, ..., 적N]
          const points: Array<{ x: number; y: number }> = [{ x: px, y: py }];
          const groupNodes: Array<{ enemyIdx: number; lastX: number; lastY: number }> = [
            { enemyIdx: -1, lastX: px, lastY: py }, // 캐릭터 (enemyIdx -1)
          ];

          let curX = px, curY = py;
          const localUsed = new Set<number>();
          for (let hop = 0; hop < CHAIN_HOPS; hop++) {
            let bestIdx = -1, bestDist = Infinity;
            const maxD = hop === 0 ? FIRST_RANGE : HOP_RANGE;
            const maxD2 = maxD * maxD;
            if (hop === 0) {
              // 첫 hop은 init만 고정
              const e = enemies[init.i];
              if (e && e.active) {
                const dxe = e.x - curX;
                const dye = e.y - curY;
                const d2 = dxe * dxe + dye * dye;
                if (d2 <= maxD2) { bestIdx = init.i; }
              }
            } else {
              const cand = this.spatialHash.query(curX, curY, maxD * 2, maxD * 2, enemies.length);
              const candCopy = cand.slice();
              for (let ci = 0; ci < candCopy.length; ci++) {
                const ei = candCopy[ci];
                if (!enemies[ei].active) continue;
                if (usedGlobal.has(ei) || localUsed.has(ei)) continue;
                const dxe = enemies[ei].x - curX;
                const dye = enemies[ei].y - curY;
                const d2 = dxe * dxe + dye * dye;
                if (d2 < bestDist && d2 <= maxD2) {
                  bestDist = d2; bestIdx = ei;
                }
              }
            }
            if (bestIdx < 0) break;
            const e = enemies[bestIdx];
            points.push({ x: e.x, y: e.y });
            groupNodes.push({ enemyIdx: bestIdx, lastX: e.x, lastY: e.y });
            localUsed.add(bestIdx);
            usedGlobal.add(bestIdx);
            curX = e.x;
            curY = e.y;

            // 데미지 (1단계 패턴 강화: 20→4)
            const dmg = Math.max(4, 20 - hop * 4);
            e.hp -= dmg;
            spawnHitParticles(particles, e.x, e.y, 0xa78bfa);
            if (e.hp <= 0) this.killEnemy(bestIdx);
          }

          if (points.length >= 2) {
            chains.push(points);
            chainGroups.push(groupNodes);
          }
        }

        if (chains.length > 0) {
          this._electricUltimateChainGroups = chainGroups;
          this.effectManager.fireElectricUltimateBurst(chains);
        }
      }

      // 매 프레임 chain 좌표 갱신 (풀 재사용 방어 — 거리 체크)
      if (this.effectManager.electricUltimateHasActiveBolts() && this._electricUltimateChainGroups.length > 0) {
        const NODE_MAX_TRAVEL = 120;
        const livePositions: Array<Array<{ x: number; y: number }>> = [];
        for (const group of this._electricUltimateChainGroups) {
          const groupLive: Array<{ x: number; y: number }> = [];
          for (const node of group) {
            if (node.enemyIdx === -1) {
              // 캐릭터 노드 — 항상 현재 위치
              node.lastX = px;
              node.lastY = py;
            } else {
              const e = enemies[node.enemyIdx];
              if (e && e.active) {
                const dxn = e.x - node.lastX;
                const dyn = e.y - node.lastY;
                if (dxn * dxn + dyn * dyn <= NODE_MAX_TRAVEL * NODE_MAX_TRAVEL) {
                  node.lastX = e.x;
                  node.lastY = e.y;
                }
              }
            }
            groupLive.push({ x: node.lastX, y: node.lastY });
          }
          livePositions.push(groupLive);
        }
        this.effectManager.updateElectricUltimateChainPositions(livePositions);
      }
    } else {
      if (this._electricUltimateActive) {
        this._electricUltimateActive = false;
        this._electricUltimateBurstTimer = 0;
        this._electricUltimateChainGroups = [];
        this.effectManager.stopElectricUltimate();
      }
    }

    // ── 불 × 3 (AAA) — 태양 (캐릭터 머리 위 구체 + 사방 화염 유성우) ──
    // 슬롯이 모두 불일 때만 발동. 캐릭터 따라다니는 태양 + 매 30f마다 사방 10발 발사체 분출.
    if (hasFireUltimate) {
      const px = (this._installById.get('ult:불') ?? player).x, py = (this._installById.get('ult:불') ?? player).y;
      if (!this._fireUltimateActive) {
        this.effectManager.startFireUltimate(px, py);
        this._fireUltimateActive = true;
      }
      // 매 프레임 캐릭터 위치 갱신 (태양이 머리 위 따라다님)
      this.effectManager.updateFireUltimatePosition(px, py);

      // ── 이번 프레임 폭발 처리 (메인 + 잔해 chunk 광역 데미지) ──
      const impacts = this.effectManager.fireUltimateImpactsThisFrame();
      // main이든 chunk든 떨어지면 임팩트음. 35ms throttle이 chunk burst를 자연스럽게 dedup.
      if (impacts.length > 0) playMeteorImpact();
      for (const imp of impacts) {
        const isMain = imp.type === 'main';
        const burstR = isMain ? 50 : 25;
        const burstR2 = burstR * burstR;
        const dmg = isMain ? 32 : 10;
        const knockMax = isMain ? 8 : 3;
        const fireUltCandidates = this.spatialHash.query(imp.x, imp.y, burstR * 2, burstR * 2, enemies.length);
        for (let ci = 0; ci < fireUltCandidates.length; ci++) {
          const i = fireUltCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dxe = e.x - imp.x;
          const dye = e.y - imp.y;
          const d2 = dxe * dxe + dye * dye;
          if (d2 >= burstR2) continue;
          const dist = Math.sqrt(d2) || 1;
          e.hp -= dmg;
          spawnHitParticles(particles, e.x, e.y, 0xea580c);
          const knock = knockMax * (1 - dist / burstR);
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dxe / dist) * knock;
              e.y += (dye / dist) * knock;
            }
          }
          if (e.hp <= 0) this.killEnemy(i);
        }
      }
    } else {
      if (this._fireUltimateActive) {
        this._fireUltimateActive = false;
        this.effectManager.stopFireUltimate();
      }
    }

    // ── 물 × 3 (AAA) — 대해일 (5페이즈 사이클 + GLSL) ──
    // 슬롯이 모두 물일 때만 발동. 캐릭터 위치 잠금. 파도가 0→350px 확장하면서
    // 적을 외측으로 강하게 밀어내고, 350px 도달 시 그 자리에서 광역 폭발.
    if (hasWaterUltimate) {
      const px = (this._installById.get('ult:물') ?? player).x, py = (this._installById.get('ult:물') ?? player).y;
      if (!this._waterUltimateActive) {
        this.effectManager.startWaterUltimate(px, py);
        this._waterUltimateActive = true;
      }

      // ── 확장 페이즈 — 파도 띠 안 적에 외측 강한 넉백 + DoT ──
      if (this.effectManager.waterUltimateExpanding()) {
        const center = this.effectManager.waterUltimateCenter();
        const r = this.effectManager.waterUltimateWaveRadius();
        const half = this.effectManager.waterUltimateBandHalf();
        const inner = Math.max(0, r - half);
        const outer = r + half;
        const inner2 = inner * inner;
        const outer2 = outer * outer;
        const waveCandidates = this.spatialHash.query(center.x, center.y, outer * 2, outer * 2, enemies.length);
        for (let ci = 0; ci < waveCandidates.length; ci++) {
          const i = waveCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dxe = e.x - center.x;
          const dye = e.y - center.y;
          const d2 = dxe * dxe + dye * dye;
          if (d2 < inner2 || d2 > outer2) continue;
          const dist = Math.sqrt(d2) || 1;
          // 외측 강한 넉백 — 띠 중심에 가까울수록 강함
          const bandT = 1 - Math.abs(dist - r) / half;
          const knock = 10 * bandT;
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dxe / dist) * knock;
              e.y += (dye / dist) * knock;
            }
          }
          // DoT (15f 간격)
          if (this.state.frameCount % 15 === 0) {
            e.hp -= 5;
            spawnHitParticles(particles, e.x, e.y, 0x60a5fa);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }

      // ── 폭발 시점 — 350px 안 모든 적에 광역 데미지 + 강한 외측 넉백 ──
      if (this.effectManager.waterUltimateBurstFired()) {
        const center = this.effectManager.waterUltimateCenter();
        const burstR = this.effectManager.waterUltimateBurstRadius();
        const burstR2 = burstR * burstR;
        const waterBurstCandidates = this.spatialHash.query(center.x, center.y, burstR * 2, burstR * 2, enemies.length);
        for (let ci = 0; ci < waterBurstCandidates.length; ci++) {
          const i = waterBurstCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dxe = e.x - center.x;
          const dye = e.y - center.y;
          const d2 = dxe * dxe + dye * dye;
          if (d2 >= burstR2) continue;
          const dist = Math.sqrt(d2) || 1;
          e.hp -= 50;
          spawnHitParticles(particles, e.x, e.y, 0x3b82f6);
          // 강한 외측 넉백
          const knock = 20 * (1 - dist / burstR);
          if (!isBossType(e.type)) {
            if (!isBossType(e.type)) {
              e.x += (dxe / dist) * knock;
              e.y += (dye / dist) * knock;
            }
          }
          if (e.hp <= 0) this.killEnemy(i);
        }
      }

      // 사이클 종료 감지 → 다음 프레임 새 사이클
      if (!this.effectManager.waterUltimateActive()) {
        this._waterUltimateActive = false;
      }
    } else {
      if (this._waterUltimateActive) {
        this._waterUltimateActive = false;
        this.effectManager.stopWaterUltimate();
      }
    }

    // ── 빛 × 3 (AAA) — 신광 폭격 (LightUltimateEffect, 머리 위 코어 + 호밍 발사체) ──
    // 슬롯이 모두 빛일 때만 발동. 캐릭터 머리 위 코어에서 매 볼리마다 가까운 N명 적을 잠그고
    // **1프레임에 1발씩** 우수수 캐스케이드 발사. 적중 시 단일 타겟 데미지.
    if (hasLightUltimate) {
      const px = (this._installById.get('ult:빛') ?? player).x, py = (this._installById.get('ult:빛') ?? player).y;
      const lightUltRate = this.rateMul('ult:빛');
      const BOLTS_PER_VOLLEY = 10 + this.extraShots('ult:빛') * 2;  // 한 볼리당 발사체 수 (가까운 N명, 탄수 1개당 +2)
      const VOLLEY_REST_FRAMES = Math.max(1, Math.round(4 / lightUltRate)); // 볼리 종료 후 다음 볼리까지 쉼
      const BOLTS_PER_FRAME = Math.max(1, Math.round(lightUltRate));       // 속도 강화: 한 프레임에 여러 발
      const TARGET_RANGE = 800;        // 적 탐색 범위
      const BOLT_DAMAGE = 16;          // 적중 데미지 (단일 타겟)
      const NODE_MAX_TRAVEL = 120;     // 풀 재사용 방어 거리 임계값

      if (!this._lightUltimateActive) {
        this.effectManager.startLightUltimate(px, py);
        this._lightUltimateActive = true;
        this._lightUltimateVolleyQueue = [];
        this._lightUltimateVolleyCooldown = 0;
        this._lightUltimateBoltMap = new Map();
      }

      // 매 프레임 캐릭터 위치 갱신 (코어가 머리 위 따라다님)
      this.effectManager.updateLightUltimatePosition(px, py);

      // ── 캐스케이드 발사: 큐가 비어있지 않으면 1발씩 우수수 ──
      if (this._lightUltimateVolleyQueue.length > 0) {
        for (let b = 0; b < BOLTS_PER_FRAME && this._lightUltimateVolleyQueue.length > 0; b++) {
          const next = this._lightUltimateVolleyQueue.shift()!;
          const e = enemies[next.enemyIdx];
          // 적이 살아있으면 발사. 죽었으면 그냥 스킵하고 다음 프레임 큐 처리
          if (e && e.active) {
            const id = this.effectManager.fireLightUltimateBolt(e.x, e.y);
            if (id > 0) {
              this._lightUltimateBoltMap.set(id, {
                enemyIdx: next.enemyIdx,
                lastX: e.x,
                lastY: e.y,
              });
            }
          }
        }
      } else {
        // ── 큐가 비었으면 쿨다운 카운트, 0 도달 시 새 볼리 빌드 ──
        this._lightUltimateVolleyCooldown--;
        if (this._lightUltimateVolleyCooldown <= 0) {
          // 가까운 적 N명 탐색 (거리순 정렬)
          const candidates: Array<{ i: number; d2: number }> = [];
          const maxD2 = TARGET_RANGE * TARGET_RANGE;
          const volleyCandidates = this.spatialHash.query(px, py, TARGET_RANGE * 2, TARGET_RANGE * 2, enemies.length);
          for (let ci = 0; ci < volleyCandidates.length; ci++) {
            const i = volleyCandidates[ci];
            const e = enemies[i];
            if (!e.active) continue;
            const dxe = e.x - px;
            const dye = e.y - py;
            const d2 = dxe * dxe + dye * dye;
            if (d2 <= maxD2) {
              candidates.push({ i, d2 });
            }
          }
          candidates.sort((a, b) => a.d2 - b.d2);
          const picks = candidates.slice(0, BOLTS_PER_VOLLEY);
          this._lightUltimateVolleyQueue = picks.map((p) => ({ enemyIdx: p.i }));
          this._lightUltimateVolleyCooldown = VOLLEY_REST_FRAMES;
        }
      }

      // ── 매 프레임 발사체 추적 좌표 갱신 (풀 재사용 방어 — 거리 체크) ──
      if (this.effectManager.lightUltimateHasActiveBolts() && this._lightUltimateBoltMap.size > 0) {
        for (const [id, node] of this._lightUltimateBoltMap) {
          const e = enemies[node.enemyIdx];
          let alive = false;
          if (e && e.active) {
            const dxn = e.x - node.lastX;
            const dyn = e.y - node.lastY;
            if (dxn * dxn + dyn * dyn <= NODE_MAX_TRAVEL * NODE_MAX_TRAVEL) {
              // 정상 이동 — 갱신
              node.lastX = e.x;
              node.lastY = e.y;
              alive = true;
            } else {
              // 풀 재사용 감지 — 적은 죽은 것으로 간주 (마지막 안전 좌표 유지)
              alive = false;
            }
          }
          this.effectManager.updateLightUltimateBoltTarget(id, node.lastX, node.lastY, alive);
        }
      }

      // ── 적중 처리 (engine이 데미지 적용 — 단일 타겟) ──
      const lightImpacts = this.effectManager.lightUltimateImpactsThisFrame();
      for (const imp of lightImpacts) {
        const node = this._lightUltimateBoltMap.get(imp.id);
        if (node && node.enemyIdx >= 0) {
          const e = enemies[node.enemyIdx];
          if (e && e.active) {
            e.hp -= BOLT_DAMAGE;
            spawnHitParticles(particles, e.x, e.y, 0xfde047);
            if (e.hp <= 0) this.killEnemy(node.enemyIdx);
          }
        }
      }

      // ── 사망한 발사체 매핑 정리 ──
      const deadIds = this.effectManager.lightUltimatePopDeadBoltIds();
      for (const id of deadIds) {
        this._lightUltimateBoltMap.delete(id);
      }
    } else {
      if (this._lightUltimateActive) {
        this._lightUltimateActive = false;
        this._lightUltimateVolleyQueue = [];
        this._lightUltimateVolleyCooldown = 0;
        this._lightUltimateBoltMap.clear();
        this.effectManager.stopLightUltimate();
      }
    }

    // ── 흙 × 3 (AAA) — 운석우 (EarthUltimateEffect, 다중 작은 운석 burst) ──
    // 슬롯이 모두 흙일 때만 발동. 사이클: 30f BURSTING (6발 spawn) → 100f REST → 반복.
    // 각 운석이 사선으로 떨어져 착탄 → 광역 데미지/스턴/넉백 + wavy ring 일렁거림.
    if (hasEarthUltimate) {
      const px = (this._installById.get('ult:흙') ?? player).x, py = (this._installById.get('ult:흙') ?? player).y;
      const METEOR_DAMAGE = 45;          // 운석 1발당 데미지 (중간 사이즈)
      const DAMAGE_RADIUS = 100 * this.sizeMul('ult:흙'); // 광역 데미지 (크기 강화)
      const KNOCKBACK_MAX = 18;
      const METEOR_STUN_FRAMES = 90;     // 1.5초/운석 (overlap으로 누적 스턴)

      // 사이클 비활성이면 새로 시작
      if (!this.effectManager.earthUltimateActive()) {
        this.effectManager.startEarthUltimate(px, py);
      }
      // 매 프레임 캐릭터 위치 갱신 (운석 spawn 중심)
      this.effectManager.updateEarthUltimatePosition(px, py);

      // 이번 프레임 착탄한 운석들 처리 (다중 가능)
      const impacts = this.effectManager.earthUltimateImpactsThisFrame();
      if (impacts.length > 0) {
        playMeteorImpact();
        const r2 = DAMAGE_RADIUS * DAMAGE_RADIUS;
        for (const imp of impacts) {
          const candidates = this.spatialHash.query(imp.x, imp.y, DAMAGE_RADIUS * 2, DAMAGE_RADIUS * 2, enemies.length);
          for (let ci = 0; ci < candidates.length; ci++) {
            const i = candidates[ci];
            const e = enemies[i];
            if (!e.active) continue;
            const dxe = e.x - imp.x;
            const dye = e.y - imp.y;
            const d2 = dxe * dxe + dye * dye;
            if (d2 > r2) continue;
            const dist = Math.sqrt(d2) || 1;

            e.hp -= METEOR_DAMAGE;
            // 외측 넉백
            const knock = KNOCKBACK_MAX * (1 - dist / DAMAGE_RADIUS);
            if (!isBossType(e.type)) {
              e.x += (dxe / dist) * knock;
              e.y += (dye / dist) * knock;
            }
            // 스턴 (이미 더 긴 스턴이 있으면 유지)
            if (!e.stunFrames || e.stunFrames < METEOR_STUN_FRAMES) {
              e.stunFrames = METEOR_STUN_FRAMES;
            }
            // 흙 + 화염 히트 파티클
            spawnHitParticles(particles, e.x, e.y, 0x44403c);
            spawnHitParticles(particles, e.x, e.y, 0xb45309);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }
    } else {
      if (this.effectManager.earthUltimateActive()) {
        this.effectManager.stopEarthUltimate();
      }
    }

    // 암흑 single은 함수 끝 독립 블록으로 이동

    // ── 암흑 × 3 (AAA) — 블랙홀 (DarkUltimateEffect, 설치형) ──
    // 1단계 극대화: 슬롯이 모두 암흑일 때만 발동되는 거대 블랙홀.
    // 시각: GLSL 중력 렌즈 + 강착원반 + 사건의 지평선 (DarkUltimateEffect 그대로)
    // 거동: 거대한 반경 + 강한 흡인 + 강한 DoT
    if (hasDarkUltimate) {
      const px = (this._installById.get('ult:암흑') ?? player).x, py = (this._installById.get('ult:암흑') ?? player).y;
      const ultRadius = 200 * this.sizeMul('ult:암흑');
      if (!this._darkUltimatePlaced) {
        this._darkUltimatePlaced = true;
        this._darkUltimatePosX = px;
        this._darkUltimatePosY = py;
        this.effectManager.startDarkUltimate(px, py, ultRadius);
      }

      // 강한 흡인 + 강한 지속 데미지 — 완전체 블랙홀
      const uhx = this._darkUltimatePosX;
      const uhy = this._darkUltimatePosY;
      const ultCandidates = this.spatialHash.query(uhx, uhy, ultRadius * 2, ultRadius * 2, enemies.length);
      for (let ci = 0; ci < ultCandidates.length; ci++) {
        const i = ultCandidates[ci];
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - uhx;
        const dy = e.y - uhy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < ultRadius && dist > 1) {
          // 강한 흡인 (1단계의 5배)
          const pullStrength = 6.0 * (1 - dist / ultRadius);
          if (!isBossType(e.type)) {
            e.x -= (dx / dist) * pullStrength;
            e.y -= (dy / dist) * pullStrength;
          }

          // 강한 DoT: 20데미지 / 20프레임 (1단계의 8배 dps)
          if (this.state.frameCount % 20 === 0) {
            e.hp -= 20;
            spawnHitParticles(particles, e.x, e.y, 0x7c3aed);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }
    } else {
      if (this._darkUltimatePlaced) {
        this._darkUltimatePlaced = false;
        this.effectManager.stopDarkUltimate();
      }
    }

    // ── 전기+암흑 조합: 자기장 폭풍 (충전→재연결→폭발→재형성 사이클) ──
    if (hasElectricDarkCombo) {
      const px = (this._installById.get('c2:암흑,전기') ?? player).x, py = (this._installById.get('c2:암흑,전기') ?? player).y;
      this.effectManager.startElectricDark(px, py);
      this.effectManager.updateElectricDarkPosition(px, py);

      const fieldR = this.effectManager.electricDarkFieldRadius();
      const fieldR2 = fieldR * fieldR;

      // ── 충전 페이즈: 영역 내 모든 적에 약한 견인 + DoT + 자기력선 좌표 수집 ──
      if (this.effectManager.electricDarkChargingActive()) {
        // 게임 메커니즘은 모든 적, 시각화(자기력선)는 가까운 N개만 — 렉 방지
        const MAGNETIC_VISUAL_MAX = 12;
        // [d2, lx, ly, curveDir] 튜플로 수집 (객체 GC 압력 줄임)
        const magneticAll: Array<{ d2: number; lx: number; ly: number; curveDir: number }> = [];

        const fieldCandidates = this.spatialHash.query(px, py, fieldR * 2, fieldR * 2, enemies.length);
        for (let ci = 0; ci < fieldCandidates.length; ci++) {
          const i = fieldCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - px;
          const dy = e.y - py;
          const d2 = dx * dx + dy * dy;
          if (d2 >= fieldR2) continue;
          const dist = Math.sqrt(d2) || 1;
          const t = dist / fieldR;

          // 자기 견인 (약함 — 메일스트롬 4.2 / 항성붕괴 3.5보다 훨씬 약함)
          // 함정이 아닌 "모음" — 적이 천천히 끌려와 폭발 시점에 모여있도록
          const pull = 0.6 * (1 - t);
          if (!isBossType(e.type)) {
            e.x -= (dx / dist) * pull;
            e.y -= (dy / dist) * pull;
          }

          // 충전 DoT (30프레임마다 6뎀)
          if (this.state.frameCount % 30 === 0) {
            e.hp -= 6;
            spawnHitParticles(particles, e.x, e.y, 0x06b6d4); // 시안
            spawnHitParticles(particles, e.x, e.y, 0xd946ef); // 마젠타
            if (e.hp <= 0) {
              this.killEnemy(i);
              continue;
            }
          }

          // 자기력선 후보 (시각화용 — 거리 기반으로 후순위 정렬)
          // 휘어짐 방향: 적 인덱스 기반 결정론 (덜덜거림 방지)
          magneticAll.push({
            d2,
            lx: dx,
            ly: dy,
            curveDir: (i % 2 === 0) ? 1 : -1,
          });
        }

        // 가까운 N개만 시각화 (자기력선 그리기 부하 제한)
        let magneticTargets: Array<{ lx: number; ly: number; curveDir: number }>;
        if (magneticAll.length <= MAGNETIC_VISUAL_MAX) {
          magneticTargets = magneticAll;
        } else {
          magneticAll.sort((a, b) => a.d2 - b.d2);
          magneticTargets = magneticAll.slice(0, MAGNETIC_VISUAL_MAX);
        }
        this.effectManager.updateElectricDarkMagneticTargets(magneticTargets);
      }

      // ── 재연결 폭발 발동 순간: 잠긴 위치마다 광역 데미지 + 넉백 ──
      if (this.effectManager.electricDarkBurstFired()) {
        const burstPositions = this.effectManager.electricDarkBurstPositions();
        const burstR = this.effectManager.electricDarkBurstRadius();
        const burstR2 = burstR * burstR;
        const BURST_DAMAGE = 28;
        const KNOCKBACK_MAX = 22;

        // 적이 여러 폭발에 의해 중복 처리되지 않도록 (같은 적이 여러 번 데미지 받으면 OP)
        const hitOnce = new Set<number>();

        for (const burst of burstPositions) {
          // spatialHash 재활용: burst 근처 후보만 순회
          const candidates = this.spatialHash.query(burst.x, burst.y, burstR * 2, burstR * 2, enemies.length);
          for (let ci = 0; ci < candidates.length; ci++) {
            const i = candidates[ci];
            if (hitOnce.has(i)) continue;
            const e = enemies[i];
            if (!e.active) continue;
            const dx = e.x - burst.x;
            const dy = e.y - burst.y;
            const d2 = dx * dx + dy * dy;
            if (d2 > burstR2) continue;
            const dist = Math.sqrt(d2) || 1;

            // 메인 데미지
            e.hp -= BURST_DAMAGE;
            // 넉백 (충격파 방향)
            const knock = KNOCKBACK_MAX * (1 - dist / burstR);
            if (!isBossType(e.type)) {
              e.x += (dx / dist) * knock;
              e.y += (dy / dist) * knock;
            }
            // 시안/마젠타/백 히트 파티클
            spawnHitParticles(particles, e.x, e.y, 0x06b6d4);
            spawnHitParticles(particles, e.x, e.y, 0xd946ef);
            spawnHitParticles(particles, e.x, e.y, 0xffffff);

            hitOnce.add(i);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }

      // 1단계 전기/암흑 정지 (조합이 둘 다 흡수)
    } else {
      this.effectManager.stopElectricDark();
    }

    // ═══════════════════════════════════════════════════════════════
    // 단일 원소 이펙트 (슬롯별 독립 재생 보장)
    // 콤보가 다른 슬롯에서 활성이어도, 단일 원소 슬롯이 있으면 가려지지 않도록
    // 모든 콤보 블록 뒤에 배치. 각 이펙트는 activeEffects Set 판정으로 1회만 동작.
    // ═══════════════════════════════════════════════════════════════

    // ── 물 1단계 (동심원 파동) ──
    // 슬로우 + 주기적 넉백 펄스 (매 30프레임 반경 바깥으로 밀어냄)
    if (activeEffects.has('s1:물')) {
      const px = (this._installById.get('s1:물') ?? player).x, py = (this._installById.get('s1:물') ?? player).y;
      const waterRadius = 130 * this.sizeMul('s1:물');
      const pulseFrame = this.state.frameCount % 30 === 0;
      this.effectManager.startWater(px, py, waterRadius);
      this.effectManager.updateWaterPosition(px, py);
      const waterCandidates = this.spatialHash.query(px, py, waterRadius * 2, waterRadius * 2, enemies.length);
      let waterHitCount = 0;
      for (let ci = 0; ci < waterCandidates.length; ci++) {
        const i = waterCandidates[ci];
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - px;
        const dy = e.y - py;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < waterRadius && dist > 1) {
          const tpx = (px - e.x) / dist; // e → player 방향 단위
          const tpy = (py - e.y) / dist;
          // 지속 슬로우/카운터 푸시 (0.6 → 0.85) — 보스 면역
          if (!isBossType(e.type)) {
            e.slow = Math.max(e.slow ?? 0, 0.85);
          }
          if (pulseFrame) {
            // 주기적 넉백 펄스 — 반경 바깥으로 24px 순간 이동 (보스 면역)
            if (!isBossType(e.type)) {
              e.x -= tpx * 24;
              e.y -= tpy * 24;
            }
            e.hp -= 8;
            spawnHitParticles(particles, e.x, e.y, 0x2563eb);
            waterHitCount++;
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }
      playFieldDrop(waterHitCount);
    } else {
      this.effectManager.stopWater();
    }

    // ── 흙 1단계 (모래지옥 장판) ──
    // 퀵샌드 스타일 강한 슬로우 (기존 0.4 → 0.7) + 주기적 끌어당김 펄스
    if (activeEffects.has('s1:흙')) {
      const px = (this._installById.get('s1:흙') ?? player).x, py = (this._installById.get('s1:흙') ?? player).y;
      const earthRadius = 130 * this.sizeMul('s1:흙');
      const pulseFrame = this.state.frameCount % 30 === 0;
      this.effectManager.startEarth(px, py, earthRadius);
      this.effectManager.updateEarthPosition(px, py);
      const earthCandidates = this.spatialHash.query(px, py, earthRadius * 2, earthRadius * 2, enemies.length);
      let earthHitCount = 0;
      for (let ci = 0; ci < earthCandidates.length; ci++) {
        const i = earthCandidates[ci];
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - px;
        const dy = e.y - py;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < earthRadius && dist > 1) {
          const toPlayerX = (px - e.x) / dist;
          const toPlayerY = (py - e.y) / dist;
          // 강한 슬로우: 적이 플레이어 쪽으로 이동하는 속도를 90% 상쇄 (거의 정지) — 보스 면역
          if (!isBossType(e.type)) {
            e.slow = Math.max(e.slow ?? 0, 0.9);
          }
          if (pulseFrame) {
            e.hp -= 6;
            spawnHitParticles(particles, e.x, e.y, 0xa16207);
            earthHitCount++;
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }
      playFieldDrop(earthHitCount);
    } else {
      this.effectManager.stopEarth();
    }

    // ── 불 1단계 (화염방사기) ──
    if (activeEffects.has('s1:불')) {
      const px = (this._installById.get('s1:불') ?? player).x, py = (this._installById.get('s1:불') ?? player).y;
      const fireRange = 700;
      const coneHalfAngle = Math.PI / 16;
      let fireAngle = Math.atan2(this.facingY, this.facingX);
      let nearestFireDist = Infinity;
      const fireRange2 = fireRange * fireRange;
      const fireAimCandidates = this.spatialHash.query(px, py, fireRange * 2, fireRange * 2, enemies.length);
      for (let ci = 0; ci < fireAimCandidates.length; ci++) {
        const i = fireAimCandidates[ci];
        if (!enemies[i].active) continue;
        const dx = enemies[i].x - px;
        const dy = enemies[i].y - py;
        const d = dx * dx + dy * dy;
        if (d < nearestFireDist && d <= fireRange2) {
          nearestFireDist = d;
          fireAngle = Math.atan2(dy, dx);
        }
      }
      fireAngle = this.aim('s1:불', fireAngle);
      this.effectManager.startFire(px, py, fireRange, fireAngle);
      this.effectManager.updateFirePosition(px, py);
      this.effectManager.updateFireDirection(fireAngle);
      startFireRoar();
      this._flameTickAcc += this.rateMul('s1:불');
      if (this._flameTickAcc >= 10) {
        this._flameTickAcc -= 10;
        const fireConeCandidates = this.spatialHash.query(px, py, fireRange * 2, fireRange * 2, enemies.length);
        for (let ci = 0; ci < fireConeCandidates.length; ci++) {
          const i = fireConeCandidates[ci];
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - px;
          const dy = e.y - py;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist > fireRange || dist < 1) continue;
          const enemyAngle = Math.atan2(dy, dx);
          let angleDiff = enemyAngle - fireAngle;
          while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
          while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
          if (Math.abs(angleDiff) < coneHalfAngle) {
            e.hp -= 5;
            spawnHitParticles(particles, e.x, e.y, 0xef4444);
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }
    } else {
      this.effectManager.stopFire();
      stopFireRoar();
    }

    // ── 빛 1단계 (레이저 빔) ──
    if (activeEffects.has('s1:빛')) {
      const px = (this._installById.get('s1:빛') ?? player).x, py = (this._installById.get('s1:빛') ?? player).y;
      const beamRange = 2000;
      const beamWidth = 20;
      let lightAngle = Math.atan2(this.facingY, this.facingX);
      let nearestLightDist = Infinity;
      for (let i = 0; i < enemies.length; i++) {
        if (!enemies[i].active) continue;
        const dx = enemies[i].x - px;
        const dy = enemies[i].y - py;
        const d = dx * dx + dy * dy;
        if (d < nearestLightDist) {
          nearestLightDist = d;
          lightAngle = Math.atan2(dy, dx);
        }
      }
      this.effectManager.startLight(px, py);
      this.effectManager.updateLightPosition(px, py);
      lightAngle = this.aim('s1:빛', lightAngle);
      this.effectManager.updateLightDirection(lightAngle);
      if (this.effectManager.lightBeamFired()) {
        const angle = this.effectManager.lightBeamAngle();
        const dirX = Math.cos(angle);
        const dirY = Math.sin(angle);
        let lightHitCount = 0;
        for (let i = 0; i < enemies.length; i++) {
          const e = enemies[i];
          if (!e.active) continue;
          const dx = e.x - px;
          const dy = e.y - py;
          const proj = dx * dirX + dy * dirY;
          if (proj < 0 || proj > beamRange) continue;
          const perpDist = Math.abs(dx * (-dirY) + dy * dirX);
          if (perpDist < beamWidth) {
            e.hp -= 25;
            spawnHitParticles(particles, e.x, e.y, 0xfef08a);
            lightHitCount++;
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
        playHitBeam(lightHitCount);
      }
    } else {
      this.effectManager.stopLight();
    }

    // ── 전기 1단계 (감전 체인) ──
    // 콤보가 _electricTimer / _electricChainNodes를 리셋해도 단일은 별도 변수로 독립 구동
    if (activeEffects.has('s1:전기')) {
      const px = (this._installById.get('s1:전기') ?? player).x, py = (this._installById.get('s1:전기') ?? player).y;
      this._electricSingleTimer += 1;
      if (this._electricSingleTimer >= 120 / this.rateMul('s1:전기')) {
        this._electricSingleTimer = 0;
        const range = 400;
        const chainRange = 180;
        const chainTargets: number[] = [];
        const used = new Set<number>();
        let curX = px, curY = py;
        const hops = 10 + this.extraShots('s1:전기');
        for (let chain = 0; chain < hops; chain++) {
          const maxD = chain === 0 ? range : chainRange;
          const maxD2 = maxD * maxD;
          // SpatialHash 기반 후보 쿼리 — 풀 재사용 버퍼 (다음 query 호출 전까지만 유효)
          const candidates = this.spatialHash.query(curX, curY, maxD * 2, maxD * 2, enemies.length);
          let bestIdx = -1, bestDist = Infinity;
          for (let ci = 0; ci < candidates.length; ci++) {
            const ei = candidates[ci];
            if (!enemies[ei].active || used.has(ei)) continue;
            const dx = enemies[ei].x - curX;
            const dy = enemies[ei].y - curY;
            const d = dx * dx + dy * dy;
            if (d < bestDist && d <= maxD2) {
              bestDist = d; bestIdx = ei;
            }
          }
          if (bestIdx < 0) break;
          chainTargets.push(bestIdx);
          used.add(bestIdx);
          curX = enemies[bestIdx].x;
          curY = enemies[bestIdx].y;
        }
        if (chainTargets.length > 0) {
          playHitChain(chainTargets.length);
          for (let ci = 0; ci < chainTargets.length; ci++) {
            const e = enemies[chainTargets[ci]];
            const dmg = Math.max(5, 16 - ci * 2);
            e.hp -= dmg;
            spawnHitParticles(particles, e.x, e.y, 0xa78bfa);
            if (e.hp <= 0) this.killEnemy(chainTargets[ci]);
          }
          this._electricSingleChainNodes = chainTargets.map((ci) => ({
            enemyIdx: ci,
            lastX: enemies[ci].x,
            lastY: enemies[ci].y,
          }));
          const chainPoints: Array<{ x: number; y: number }> = [{ x: px, y: py }];
          for (const ci of chainTargets) {
            chainPoints.push({ x: enemies[ci].x, y: enemies[ci].y });
          }
          this.effectManager.fireElectricChain(chainPoints);
        }
      }
      if (this._electricSingleChainNodes.length > 0) {
        const NODE_MAX_TRAVEL = 120;
        const livePositions: Array<{ x: number; y: number }> = [{ x: px, y: py }];
        for (const node of this._electricSingleChainNodes) {
          const e = enemies[node.enemyIdx];
          if (e && e.active) {
            const dxn = e.x - node.lastX;
            const dyn = e.y - node.lastY;
            if (dxn * dxn + dyn * dyn <= NODE_MAX_TRAVEL * NODE_MAX_TRAVEL) {
              node.lastX = e.x;
              node.lastY = e.y;
            }
          }
          livePositions.push({ x: node.lastX, y: node.lastY });
        }
        this.effectManager.updateElectricPositions(livePositions);
      }
    } else {
      this._electricSingleTimer = 0;
      this._electricSingleChainNodes = [];
      this.effectManager.stopElectric();
    }

    // ── 암흑 1단계 (미니 중력 우물 — 설치형) ──
    // 콤보가 _darkPlaced를 건드려도 단일은 별도 설치 상태로 독립 관리
    if (activeEffects.has('s1:암흑')) {
      const px = (this._installById.get('s1:암흑') ?? player).x, py = (this._installById.get('s1:암흑') ?? player).y;
      const darkRadius = 90 * this.sizeMul('s1:암흑');
      if (!this._darkSinglePlaced) {
        this._darkSinglePlaced = true;
        this._darkSinglePosX = px;
        this._darkSinglePosY = py;
        this.effectManager.startDark(px, py, darkRadius);
      }
      const dhx = this._darkSinglePosX;
      const dhy = this._darkSinglePosY;
      const darkCandidates = this.spatialHash.query(dhx, dhy, darkRadius * 2, darkRadius * 2, enemies.length);
      const pulseFrame = this.state.frameCount % 40 === 0;
      let darkHitCount = 0;
      for (let ci = 0; ci < darkCandidates.length; ci++) {
        const i = darkCandidates[ci];
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - dhx;
        const dy = e.y - dhy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < darkRadius && dist > 1) {
          const pullStrength = 1.2 * (1 - dist / darkRadius);
          if (!isBossType(e.type)) {
            e.x -= (dx / dist) * pullStrength;
            e.y -= (dy / dist) * pullStrength;
          }
          if (pulseFrame) {
            e.hp -= 5;
            spawnHitParticles(particles, e.x, e.y, 0x7c3aed);
            darkHitCount++;
            if (e.hp <= 0) this.killEnemy(i);
          }
        }
      }
      playFieldDrop(darkHitCount);
    } else {
      if (this._darkSinglePlaced) {
        this._darkSinglePlaced = false;
        this.effectManager.stopDark();
      }
    }
  }

  private updateWave() {
    this.state.waveTimer--;
    if (this.state.waveAnnounceTimer > 0) this.state.waveAnnounceTimer--;

    if (this.state.waveTimer <= 0) {
      this.state.wave++;
      this.state.waveTimer = WAVE_DURATION;
      this.state.waveAnnounceTimer = 90;
      // 5웨이브마다 원소 보스 등장
      if (this.state.wave % 5 === 0) this.spawnQueuedBoss();
    }
  }

  private autoAttack() {
    const { player, enemies, projectiles } = this.state;
    // 기본탄은 무기에 원소가 하나도 없을 때만 나간다 (원소를 끼우면 조합 스킬이 대신한다)
    if (player.weaponSlots.some((s) => s.elements.some((el) => el !== null))) return;
    const buffs = this.playerBuffs;

    this.state.autoAttackTimer++;
    const interval = Math.max(6, Math.round(22 / (player.stats.atkSpeedMul * (1 + buffs.spd * 0.22))));
    if (this.state.autoAttackTimer < interval) return;

    // 기본탄은 항상 가까운 적에게 자동으로 나간다. 탄수 강화 1개당 한 발씩 더 (다음으로 가까운 적에게).
    const range = 560;
    const want = 1 + buffs.multi;
    const picks: number[] = [];
    const dists: number[] = [];
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e.active) continue;
      const dx = e.x - player.x;
      const dy = e.y - player.y;
      const d = dx * dx + dy * dy;
      if (d > range * range) continue;
      let pos = picks.length;
      while (pos > 0 && dists[pos - 1] > d) pos--;
      if (pos >= want) continue;
      picks.splice(pos, 0, i);
      dists.splice(pos, 0, d);
      if (picks.length > want) { picks.pop(); dists.pop(); }
    }
    if (picks.length === 0) return;
    this.state.autoAttackTimer = 0;
    const dmgMul = player.stats.damageMul * (1 + buffs.dmg * 0.25);
    for (let k = 0; k < want; k++) {
      const e = enemies[picks[k % picks.length]];
      const crit = Math.random() < player.stats.critChance ? 2 : 1;
      // 같은 적에게 여러 발이면 살짝 벌려서 쏜다
      const spread = k >= picks.length ? (k - picks.length + 1) * 26 : 0;
      fireProjectile(projectiles, player.x, player.y, e.x + spread, e.y - spread, 22 * dmgMul * crit, 0x0f172a, 9, 5, 1);
    }
    const e0 = enemies[picks[0]];
    const d0 = Math.sqrt(dists[0]) || 1;
    this.facingX = (e0.x - player.x) / d0;
    this.facingY = (e0.y - player.y) / d0;
  }

  private spawnAutoEffect(effect: WeaponEffectState) {
    const effects = this.state.weaponEffects;
    for (let i = 0; i < effects.length; i++) {
      if (!effects[i].active) {
        effects[i] = effect;
        return;
      }
    }
    if (effects.length < 200) {
      effects.push(effect);
    }
  }

  /** 내 원소칸(3칸)에 원소를 넣는다. 꽉 찼으면 가장 오래된 것이 밀려난다. */
  private addElementToSlot(element: ElementType) {
    const slot = this.state.player.weaponSlots[0];
    const empty = slot.elements.indexOf(null);
    if (empty >= 0) {
      slot.elements[empty] = element;
    } else {
      slot.elements = [slot.elements[1], slot.elements[2], element];
    }
    slot.weapon = null;
    this._activeEffectsDirty = true;
    this.slotPulse = 30;
  }

  // ── 테스트용 조작 (화면 밖 테스트 패널이 호출) ──
  /** 적을 잡았을 때 원소가 주머니에 들어오게 할지 (테스트 모드 기본: 끔 — 날아오는 모습만 나옴) */
  devCollect = false;
  /** 적이 계속 나오게 할지 */
  devSpawning = true;
  /** 체력이 안 깎이게 */
  devInvincible = false;
  isDevMode(): boolean { return this.devMode; }

  /** 주머니에 원소 넣기 (꽉 차면 가장 오래된 것을 버림 — 자동 장착 안 함) */
  devAddElement(el: PouchItem) {
    if (this.pouch.length >= POUCH_MAX) {
      this.pouch.shift();
      if (this.selected !== null) this.selected = this.selected > 0 ? this.selected - 1 : null;
    }
    this.pouch.push(el);
  }
  devClearPouch() { this.pouch = []; this.selected = null; }
  devClearInstalls() {
    this.walls = [];
    this.installs = [];
    this._installById.clear();
    this.flying = this.flying.filter((f) => !f.target && !f.spot && !f.wall);
    this._activeEffectsDirty = true;
  }
  // ── 성능 측정 (테스트 모드) ──
  // 최근 PERF_N 프레임의 [프레임 간격, 게임 계산, 그리기 준비, Pixi 그리기] ms를 링버퍼로 보관.
  private static readonly PERF_N = 120;
  private _perfInterval = new Float32Array(GameEngine.PERF_N);
  private _perfLogic = new Float32Array(GameEngine.PERF_N);
  private _perfPrep = new Float32Array(GameEngine.PERF_N);
  private _perfDraw = new Float32Array(GameEngine.PERF_N);
  private _perfIdx = 0;
  private _perfCount = 0;
  private _perfLoopT0 = 0;
  private _perfLogicMs = 0;
  private _perfPrepMs = 0;
  private _perfDrawT0 = 0;
  private _perfDrawAcc = 0;

  /** 직전 프레임 측정값을 기록하고 이번 프레임 측정을 시작 */
  private perfFrameStart() {
    const now = performance.now();
    if (this._perfLoopT0 > 0) {
      const i = this._perfIdx;
      this._perfInterval[i] = now - this._perfLoopT0;
      this._perfLogic[i] = this._perfLogicMs;
      this._perfPrep[i] = this._perfPrepMs;
      this._perfDraw[i] = this._perfDrawAcc;
      this._perfIdx = (i + 1) % GameEngine.PERF_N;
      if (this._perfCount < GameEngine.PERF_N) this._perfCount++;
    }
    this._perfLoopT0 = now;
    this._perfLogicMs = 0;
    this._perfPrepMs = 0;
    this._perfDrawAcc = 0;
  }

  /** 최근 2초 성능 요약 (테스트 패널이 읽음) */
  devPerf() {
    const n = this._perfCount;
    let iSum = 0, iMax = 0, lSum = 0, lMax = 0, pSum = 0, dSum = 0, dMax = 0, slow = 0;
    for (let k = 0; k < n; k++) {
      const iv = this._perfInterval[k];
      iSum += iv; if (iv > iMax) iMax = iv;
      if (iv > 20) slow++; // 60fps(16.7ms)를 확실히 놓친 프레임
      lSum += this._perfLogic[k]; if (this._perfLogic[k] > lMax) lMax = this._perfLogic[k];
      pSum += this._perfPrep[k];
      dSum += this._perfDraw[k]; if (this._perfDraw[k] > dMax) dMax = this._perfDraw[k];
    }
    let active = 0;
    for (const e of this.state.enemies) if (e.active) active++;
    const d = n || 1;
    return {
      fps: iSum > 0 ? (n * 1000) / iSum : 0,
      worstFrame: iMax,
      slowFrames: slow,
      frames: n,
      logic: lSum / d, logicMax: lMax,
      prep: pSum / d,
      draw: dSum / d, drawMax: dMax,
      enemies: active,
      pool: this.state.enemies.length,
    };
  }

  /**
   * 스트레스 테스트: 전장 위쪽에 적 count마리를 한꺼번에 깐다 (풀이 모자라면 늘림).
   * 실제 스폰 비율(spawner 가중치)을 따르고, 테스트가 끊기지 않게 체력 안 깎임을 켠다.
   */
  devStress(count: number) {
    const enemies = this.state.enemies;
    let free = 0;
    for (const e of enemies) if (!e.active) free++;
    if (free < count) enemies.push(...createEnemyPool(count - free));
    // 무리 단위로 뭉쳐서 (중심 ± 75px) 위쪽 띠(y 60~760)에 고르게 뿌린다
    const PACK = 25;
    for (let made = 0; made < count; made += PACK) {
      const cx = 80 + Math.random() * 920;
      const cy = 60 + Math.random() * 700;
      for (let k = 0; k < PACK && made + k < count; k++) {
        spawnEnemy(enemies, pickEnemyType(this.state.wave), cx, cy, 0, 0, this.state.wave);
      }
    }
    this.devInvincible = true;
  }

  /** 스트레스 테스트: 코어 앞을 가로막는 안 부서지는 벽 두 개 (병목 만들기) */
  devStressWalls() {
    const y = BASE_Y - 330;
    const HUGE = 1e9;
    this.walls = this.walls.filter((w) => w.maxHp !== HUGE);
    this.walls.push(
      { x: 290, y, angle: 0, len: WALL_MAX_LEN, hp: HUGE, maxHp: HUGE, flash: 0 },
      { x: 790, y, angle: 0, len: WALL_MAX_LEN, hp: HUGE, maxHp: HUGE, flash: 0 },
    );
  }

  /** 테스트: 무기 하나(0~2)의 3칸을 통째로 바꾼다 (null = 빈칸). 같은 조합 설치물이 깔려 있으면 치운다. */
  devSetWeapon(index: number, elements: (ElementType | null)[]) {
    const slot = this.state.player.weaponSlots[index];
    if (!slot) return;
    slot.elements = [elements[0] ?? null, elements[1] ?? null, elements[2] ?? null];
    slot.weapon = null;
    const id = this.devWeaponComboId(index);
    if (id) this.devRemoveInstall(id);
    this._activeEffectsDirty = true;
    this.slotPulse = 30;
  }
  devWeaponComboId(index: number): string | null {
    const slot = this.state.player.weaponSlots[index];
    return slot ? comboIdOf(slot.elements.filter((e): e is ElementType => e !== null)) : null;
  }
  devHasInstall(id: string): boolean { return this._installById.has(id); }
  /** 테스트: 내 무기 강화 개수를 직접 정한다 (0~BUFF_CAP) */
  devSetPlayerBuff(key: 'dmg' | 'spd' | 'multi' | 'size', n: number) {
    this.playerBuffs[key] = Math.max(0, Math.min(BUFF_CAP, n));
  }
  devBuffCap(): number { return BUFF_CAP; }

  /** 테스트: 배경을 어둡게 (밝은 배경에서 안 보이는 이펙트 확인용) */
  devSetDarkGround(dark: boolean) {
    this.isDark = dark;
    drawGround(this.groundGfx, dark);
    this.app.renderer.background.color = dark ? GROUND_DARK_BG : 0xFAFBFC;
  }
  isDarkGround(): boolean { return this.isDark; }

  /** 테스트: 조합을 설치물로 내 앞에 깐다. 이미 깔려 있으면 치운다 (토글). */
  devToggleInstall(elements: ElementType[]) {
    const id = comboIdOf(elements);
    if (!id) return;
    if (this._installById.has(id)) { this.devRemoveInstall(id); return; }
    // 같은 조합 효과는 하나뿐이라 무기와 설치물에 동시에 못 켠다 → 무기 쪽을 비운다
    for (let i = 0; i < this.state.player.weaponSlots.length; i++) {
      if (this.devWeaponComboId(i) === id) this.devSetWeapon(i, [null, null, null]);
    }
    if (this.installs.length >= MAX_INSTALLS) this.devRemoveInstall(this.installs[0].id);
    // 코어 위쪽 가로줄 5자리 중 비어 있는 곳
    const y = BASE_Y - 420;
    const spots = [540, 300, 780, 120, 960];
    const x = spots.find((sx) => this.installs.every((o) => Math.hypot(o.x - sx, o.y - y) > 120)) ?? 540;
    const TEST_LIFE = 10 * 60 * 60;
    const ins: InstallState = {
      x, y, elements: [...elements], id,
      life: TEST_LIFE, maxLife: TEST_LIFE, pulse: 30,
      buffs: { dmg: 0, size: 0, eff: 0 },
    };
    this.installs.push(ins);
    this._installById.set(id, ins);
    this._activeEffectsDirty = true;
  }

  private devRemoveInstall(id: string) {
    const ins = this._installById.get(id);
    if (!ins) return;
    this._installById.delete(id);
    this.installs = this.installs.filter((o) => o !== ins);
    this._activeEffectsDirty = true;
  }

  /** 전장 중간에 적 한 무리 소환 (원소 적 섞임) */
  devSpawnPack() {
    const cx = 200 + Math.random() * 680;
    const cy = 500 + Math.random() * 400;
    const types: EnemyType[] = ['grunt', 'grunt', 'grunt', 'grunt', 'runner', 'tank', 'fire', 'water', 'electric', 'light', 'dark', 'earth', 'wood'];
    for (const t of types) spawnEnemy(this.state.enemies, t, cx, cy, 0, 0, this.state.wave);
  }
  devKillAllEnemies() {
    for (const e of this.state.enemies) e.active = false;
  }

  devClearSlots() {
    this.playerBuffs = { dmg: 0, spd: 0, multi: 0, size: 0 };
    for (const slot of this.state.player.weaponSlots) {
      slot.elements = [null, null, null];
      slot.weapon = null;
      slot.weaponTimer = 0;
    }
    // Clear active weapon effects
    for (const eff of this.state.weaponEffects) {
      eff.active = false;
    }
    this._activeEffectsDirty = true;
  }

  private devFillAll() {
    for (let s = 0; s < 3; s++) {
      const slot = this.state.player.weaponSlots[s];
      if (slot.weapon) continue; // already complete
      for (let e = 0; e < 3; e++) {
        if (slot.elements[e] === null) {
          slot.elements[e] = ALL_ELEMENTS[Math.floor(Math.random() * ALL_ELEMENTS.length)];
        }
      }
      if (slot.elements.every(el => el !== null)) {
        const weapon = getWeaponForElements(slot.elements);
        slot.weapon = weapon;
        slot.weaponTimer = 0;
      }
    }
    this._activeEffectsDirty = true;
  }

  /** DEV: 큐 순서대로 다음 보스 강제 소환 (level/slot 조건 우회, 플레이어 바로 앞에 배치) */
  devSpawnNextBoss() {
    const bossType = this._bossQueue[this._bossQueueIndex % this._bossQueue.length];
    const p = this.state.player;
    const ok = spawnEnemy(this.state.enemies, bossType, p.x, p.y, this.state.cameraX, this.state.cameraY, this.state.wave);
    if (ok) {
      this.placeBossInView(bossType);
      this._bossQueueIndex++;
      console.info(`[dev] spawned ${bossType} (queueIdx→${this._bossQueueIndex})`);
    } else {
      console.warn('[dev] spawn failed — pool full');
    }
  }

  /** DEV: 특정 타입 보스 직접 소환 (shift+1~6 핫키) */
  private devSpawnSpecificBoss(bossType: EnemyType) {
    const p = this.state.player;
    const ok = spawnEnemy(this.state.enemies, bossType, p.x, p.y, this.state.cameraX, this.state.cameraY, this.state.wave);
    if (ok) {
      this.placeBossInView(bossType);
      console.info(`[dev] spawned ${bossType} (direct)`);
    } else {
      console.warn('[dev] spawn failed — pool full');
    }
  }

  /** DEV: 모든 활성 보스 즉사 */
  devKillAllBosses() {
    for (let i = 0; i < this.state.enemies.length; i++) {
      const e = this.state.enemies[i];
      if (e.active && isBossType(e.type)) {
        this.killEnemy(i);
      }
    }
  }

  /** DEV: 즉시 레벨업 (XP 조건 우회, pendingEvent 없을 때만) */
  devLevelUp() {
    if (this.state.pendingLevelEvent) return;
    const p = this.state.player;
    p.xp = p.xpToNext;  // 다음 checkLevelUp 에서 무조건 통과
  }

  /**
   * 방금 spawn된 해당 타입 보스를 플레이어 화면 내 잘 보이는 위치로 이동.
   * spawnEnemy 는 화면 edge 에 배치 — 보스는 스크린 중앙~플레이어 상단쪽으로 리포지션.
   */
  private placeBossInView(bossType: EnemyType) {
    const enemies = this.state.enemies;
    for (let i = enemies.length - 1; i >= 0; i--) {
      const e = enemies[i];
      if (!e.active) continue;
      if (e.type !== bossType) continue;
      // 전장 위쪽 1/3 지점에 등장 → 플레이어를 향해 천천히 내려온다
      e.x = 220 + Math.random() * (WORLD_W - 440);
      e.y = 520;
      // 방어전 기준 체력 보정
      e.hp = Math.round(e.hp * 0.45);
      e.maxHp = e.hp;
      e.angle = Math.atan2(this.state.player.y - e.y, this.state.player.x - e.x);
      return;
    }
  }

  private spawnQueuedBoss() {
    const bossType = this._bossQueue[this._bossQueueIndex % this._bossQueue.length];
    const p = this.state.player;
    if (spawnEnemy(this.state.enemies, bossType, p.x, p.y, 0, 0, this.state.wave)) {
      this.placeBossInView(bossType);
      this._bossQueueIndex++;
    }
  }

  private handleCollisions() {
    const { enemies, projectiles, player, particles, xpOrbs, weaponEffects } = this.state;

    // Build spatial hash for enemies
    this.spatialHash.clear();
    for (let i = 0; i < enemies.length; i++) {
      if (enemies[i].active) {
        this.spatialHash.insert(i, enemies[i].x, enemies[i].y, enemies[i].width, enemies[i].height);
      }
    }

    // Projectile-enemy collisions
    const projHits = checkProjectileEnemyCollisions(projectiles, enemies, this.spatialHash);
    for (const { pi, ei } of projHits) {
      const p = projectiles[pi];
      const e = enemies[ei];
      e.hp -= p.damage;
      spawnHitParticles(particles, e.x, e.y, p.color || 0xFFFFFF);

      // 불 투사체: 파편 분산 — 주변 적에게 약한 데미지
      if (p.onHitEffect === 'fire_splash') {
        // 파편 이펙트
        this.spawnAutoEffect({
          type: 'explosion',
          uniqueId: 'auto_fire_splash',
          x: e.x, y: e.y,
          vx: 0, vy: 0,
          radius: 55,
          damage: 6, // 파편 데미지 (본체 18보다 약함)
          color: 0xef4444,
          life: 40,
          maxLife: 40,
          active: true,
          angle: 0,
          hitEnemies: new Set([ei]), // 이미 맞은 적 제외
        });
      }

      if (p.pierce > 0) {
        p.pierce--;
      } else {
        p.active = false;
      }

      if (e.hp <= 0) {
        this.killEnemy(ei);
      }
    }

    // Weapon effect-enemy collisions
    const wHits = checkWeaponEffectEnemyCollisions(weaponEffects, enemies, this.spatialHash);
    for (const { wi, ei } of wHits) {
      const w = weaponEffects[wi];
      const e = enemies[ei];
      e.hp -= w.damage;
      w.hitEnemies.add(ei);
      spawnHitParticles(particles, e.x, e.y, w.color);

      if (e.hp <= 0) {
        this.killEnemy(ei);
      }
    }

    // 핵에 닿은 적: 핵에 피해를 주고 사라진다 (보스 제외)
    const baseCands = this.spatialHash.query(BASE_X, BASE_Y, BASE_RADIUS * 2 + 60, BASE_RADIUS * 2 + 60, enemies.length);
    let baseDamage = 0;
    for (let ci = 0; ci < baseCands.length; ci++) {
      const e = enemies[baseCands[ci]];
      if (!e.active || isBossType(e.type)) continue;
      const dx = e.x - BASE_X;
      const dy = e.y - BASE_Y;
      const reach = BASE_RADIUS + e.width * 0.5;
      if (dx * dx + dy * dy > reach * reach) continue;
      baseDamage += Math.max(2, Math.round(e.width / 8));
      spawnExplosionParticles(particles, e.x, e.y, e.color, 8);
      e.active = false;
    }
    if (baseDamage > 0) {
      player.hp -= baseDamage;
      this._baseHitFlash = 18;
      this.state.shakeFrames = Math.max(this.state.shakeFrames, 6);
      if (player.hp <= 0) {
        player.hp = 0;
        this.state.gameOver = true;
        showGameOver(this.gameOverOverlay, this.state, () => this.restart());
        return;
      }
    }

    const playerHits = checkPlayerEnemyCollisions(player, enemies, this.spatialHash);
    if (playerHits.length > 0) {
      player.hp -= 10;
      player.invincibleFrames = INVINCIBLE_FRAMES;
      this.state.shakeFrames = 8;
      if (player.hp <= 0) {
        player.hp = 0;
        this.state.gameOver = true;
        showGameOver(this.gameOverOverlay, this.state, () => this.restart());
      }
    }
  }

  private killEnemy(ei: number) {
    const e = this.state.enemies[ei];
    if (!e.active) return;

    const wasBoss = isBossType(e.type);
    spawnExplosionParticles(this.state.particles, e.x, e.y, e.color, wasBoss ? 40 : 10);
    playKill({ boss: wasBoss });

    // 경험치는 멀리서 잡아도 바로 들어온다
    this.state.player.xp += Math.round(e.xp * this.state.player.stats.xpGainMul);
    // 원소 적: 원소가 튀어나와 근처 설치물로 빨려 들거나 / 새 설치물이 되거나 / 나에게 날아온다
    const dropped = ENEMY_TO_ELEMENT[e.type];
    if (dropped) { if (Math.random() < ELEMENT_DROP_CHANCE[dropped]) this.routeElement(dropped, e.x, e.y); }
    else if (e.type === 'wood') this.routeElement('나무', e.x, e.y);
    else if (!wasBoss) {
      // 일반 적은 가끔 강화 아이템을 떨어뜨린다 (탱크가 잘 준다)
      const chance = e.type === 'tank' ? 0.28 : e.type === 'runner' ? 0.06 : 0.035;
      if (Math.random() < chance) this.routeElement(BUFF_TYPES[Math.floor(Math.random() * BUFF_TYPES.length)], e.x, e.y);
    }

    e.active = false;

    this.state.player.kills++;
    this.state.player.score += e.xp;
    this.state.player.comboCount++;
    this.state.player.comboTimer = 90; // 1.5 seconds

    if (this.state.player.comboCount >= 5) {
      this.state.comboDisplayCount = this.state.player.comboCount;
      this.state.comboDisplayTimer = 60;
    }

    // 보스 처치 → 해당 속성 스킬 해금
    if (wasBoss) {
      this.unlockSkillForBoss(e.type);
    }
  }

  private unlockSkillForBoss(bossType: EnemyType) {
    const element = BOSS_TO_ELEMENT[bossType];
    if (!element) return;
    const skillMap: Record<ElementType, SkillId> = {
      '물': 'water_tidal',
      '불': 'fire_inferno',
      '흙': 'earth_quake',
      '빛': 'light_judgment',
      '전기': 'electric_storm',
      '암흑': 'dark_abyss',
    };
    const skillId = skillMap[element];
    const slot = this.state.player.skills[skillId];
    if (!slot.unlocked) {
      slot.unlocked = true;
      slot.cooldown = 0; // 즉시 사용 가능
    }
  }

  private updateCombo() {
    if (this.state.comboDisplayTimer > 0) this.state.comboDisplayTimer--;
  }

  private updateLevelUpText() {
    if (this.state.levelUpTextTimer > 0) this.state.levelUpTextTimer--;
  }

  private checkLevelUp() {
    const { player } = this.state;
    // 이미 처리 대기 이벤트가 있으면 추가 레벨업 보류 (순차 처리)
    if (this.state.pendingLevelEvent) return;
    if (player.xp < player.xpToNext) return;

    player.xp -= player.xpToNext;
    player.level++;
    player.xpToNext = computeXpToNext(player.level);

    spawnLevelUpParticles(this.state.particles, player.x, player.y);
    this.state.levelUpTextTimer = 60;

    // 원소는 적을 잡아서 얻으므로, 레벨업은 전부 자동 능력치 강화
    const [choice] = rollStatChoices(1);
    if (choice) applyStatChoice(player, choice.id);
  }

  /** Lv 3/6/9: 고정 슬롯 원소 선택. Lv 10배수: 원하는 슬롯 배치. */
  private buildLevelEvent(level: number, isElementLevel: boolean): LevelEvent {
    const elementChoices = pickRandomElements(3);
    if (isElementLevel) {
      const targetWeaponIndex = (level / 3) - 1; // 0, 1, 2
      return { kind: 'element_select', level, elementChoices, targetWeaponIndex };
    }
    // element_place: 슬롯 스냅샷 포함 (UI가 빈 칸 시각화)
    const slotsSnapshot = this.state.player.weaponSlots.map((s) => [...s.elements]);
    return { kind: 'element_place', level, elementChoices, slotsSnapshot };
  }

  private hasEmptyElementSlot(): boolean {
    for (const slot of this.state.player.weaponSlots) {
      for (const el of slot.elements) {
        if (el === null) return true;
      }
    }
    return false;
  }

  /** React 오버레이가 플레이어 선택을 넘겨주면 적용 후 게임 재개. */
  resolveLevelEvent(resolution: LevelEventResolution): void {
    const event = this.state.pendingLevelEvent;
    if (!event) return;
    if (event.kind !== resolution.kind) return;

    const { player } = this.state;

    if (resolution.kind === 'element_select') {
      const weaponIndex = event.targetWeaponIndex ?? 0;
      placeElementIntoFirstEmpty(this.state, weaponIndex, resolution.element);
      this._activeEffectsDirty = true;
    } else if (resolution.kind === 'element_place') {
      placeElementIntoSlot(this.state, resolution.weaponIndex, resolution.slotIndex, resolution.element);
      this._activeEffectsDirty = true;
    } else if (resolution.kind === 'stat_upgrade') {
      applyStatChoice(player, resolution.choiceId);
    }

    this.state.pendingLevelEvent = null;
    this.state.paused = false;
  }

  // ═══════════════════════════════════════════════════════════
  //  세로 방어전: 설치물 / 원소 구슬 / 찍어 쏘기 / 확대·축소
  // ═══════════════════════════════════════════════════════════

  /** 지금 이 설치물로 날아가고 있는 구슬 수 */
  private pendingFor(ins: InstallState): number {
    let n = 0;
    for (const f of this.flying) if (f.target === ins) n++;
    return n;
  }

  /** 이 설치물이 이 원소를 받을 수 있나 (3칸 여유 + 같은 조합 설치물이 따로 없어야 함) */
  private canFeed(ins: InstallState, el: ElementType, countPending: boolean): boolean {
    if (ins.life <= 0) return false;
    if (ins.elements.length + (countPending ? this.pendingFor(ins) : 0) >= 3) return false;
    const nid = comboIdOf([...ins.elements, el]);
    if (!nid) return false;
    if (nid === this.playerComboId()) return false;
    const other = this._installById.get(nid);
    return !other || other === ins;
  }

  /** 적을 잡았을 때 나온 물건(원소·나무·강화)은 전부 나에게 날아와 주머니에 들어간다. */
  private routeElement(el: PouchItem, x: number, y: number) {
    this.launchOrb(el, x, y, null);
  }

  /** 지금 내 무기의 조합 ID (원소가 없으면 null) */
  private playerComboId(): string | null {
    const filled = this.state.player.weaponSlots[0].elements.filter((e): e is ElementType => e !== null);
    return comboIdOf(filled);
  }

  private say(text: string) {
    this.notice = text;
    this.noticeTimer = 120;
  }

  /** 주머니에 추가. 꽉 찼으면 가장 오래된 것이 자동으로 나에게 쓰인다(쓸 수 없으면 버려짐). */
  private addToPouch(item: PouchItem) {
    if (this.pouch.length >= POUCH_MAX) {
      const oldest = this.pouch.shift()!;
      if (this.selected !== null) this.selected = this.selected > 0 ? this.selected - 1 : null;
      if (isElementItem(oldest)) { if (this.canEquip(oldest)) this.addElementToSlot(oldest); }
      else this.applyPlayerBuff(oldest);
    }
    this.pouch.push(item);
    this.slotPulse = 30;
  }

  /** 내 무기에 붙는 강화 (세기·속도·탄수). 붙였으면 true */
  private applyPlayerBuff(item: PouchItem): boolean {
    const b = this.playerBuffs;
    if (item === '세기' && b.dmg < BUFF_CAP) { b.dmg++; return true; }
    if (item === '속도' && b.spd < BUFF_CAP) { b.spd++; return true; }
    if (item === '탄수' && b.multi < BUFF_CAP) { b.multi++; return true; }
    if (item === '크기' && b.size < BUFF_CAP) { b.size++; return true; }
    return false;
  }

  /** 이 원소를 무기칸에 넣었을 때의 조합이 전장 설치물과 겹치지 않는지 */
  private canEquip(el: ElementType): boolean {
    const cur = this.state.player.weaponSlots[0].elements;
    const next = cur.includes(null)
      ? [...cur.filter((e): e is ElementType => e !== null), el]
      : [cur[1] as ElementType, cur[2] as ElementType, el];
    const id = comboIdOf(next);
    return !!id && !this._installById.has(id);
  }

  /** 새 설치물을 깔 수 있나 (개수 제한 + 같은 조합이 나/전장에 없어야 함) */
  private canCreate(el: ElementType, countPending: boolean): boolean {
    const id = `s1:${el}`;
    if (this._installById.has(id) || id === this.playerComboId()) return false;
    let n = this.installs.length;
    if (countPending) {
      for (const f of this.flying) {
        if (!f.spot || !isElementItem(f.element)) continue;
        if (f.element === el) return false;
        n++;
      }
    }
    return n < MAX_INSTALLS;
  }

  /** 주머니 칸을 누름: 고르기 / 다시 누르면 해제 */
  selectPouch(i: number): void {
    if (i < 0 || i >= this.pouch.length) return;
    this.selected = this.selected === i ? null : i;
  }

  /** 고른 것을 나에게 쓴다: 원소 → 무기칸, 세기·속도·탄수 → 내 무기 강화 */
  equipSelected(): void {
    if (this.selected === null) return;
    const item = this.pouch[this.selected];
    if (!item) { this.selected = null; return; }
    const p = this.state.player;
    if (isElementItem(item)) {
      if (!this.canEquip(item)) { this.say('같은 조합이 전장에 깔려 있어요'); return; }
      this.addElementToSlot(item);
    } else if (item === '나무') {
      this.say('나무는 전장에 던져서 벽을 세워요'); return;
    } else if (item === '효과') {
      this.say('효과는 설치물에 던져서 써요'); return;
    } else if (!this.applyPlayerBuff(item)) {
      this.say(`${item} 강화는 ${BUFF_CAP}번까지예요`); return;
    }
    this.pouch.splice(this.selected, 1);
    this.selected = null;
    spawnExplosionParticles(this.state.particles, p.x, p.y, ITEM_HEX[item], 14);
    this.blasts.push({ x: p.x, y: p.y, life: 18, r: 80, color: ITEM_HEX[item] });
  }

  /** 점에서 벽(선분)까지의 거리 */
  private wallDist(w: WallState, x: number, y: number): number {
    const c = Math.cos(w.angle), s = Math.sin(w.angle);
    const dx = x - w.x, dy = y - w.y;
    const along = Math.max(-w.len / 2, Math.min(w.len / 2, dx * c + dy * s));
    return Math.hypot(dx - along * c, dy - along * s);
  }

  /**
   * 고른 것을 전장에 던진다.
   *  - 원소: 설치물 근처면 거기에 넣고, 아니면 그 자리에 새로 깐다 (끌어서 던지면 방향 고정)
   *  - 나무: 벽 근처면 수리+연장, 아니면 새 벽 (끌어서 던지면 그 방향으로 놓임)
   *  - 세기·크기·효과: 설치물/벽을 강화
   */
  private throwSelected(wx: number, wy: number, angle?: number) {
    if (this.selected === null) return;
    const item = this.pouch[this.selected];
    if (!item) { this.selected = null; return; }
    const p = this.state.player;
    const fail = (msg: string, x = wx, y = wy) => {
      this.say(msg);
      this.tapMarks.push({ x, y, life: 18, ok: false });
    };

    let nearIns: InstallState | null = null;
    let nearD = THROW_SNAP * THROW_SNAP;
    for (const ins of this.installs) {
      const dx = ins.x - wx, dy = ins.y - wy;
      const d = dx * dx + dy * dy;
      if (d < nearD) { nearIns = ins; nearD = d; }
    }
    let nearWall: WallState | null = null;
    let nearWD = 70;
    for (const w of this.walls) {
      const d = this.wallDist(w, wx, wy);
      if (d < nearWD) { nearWall = w; nearWD = d; }
    }

    if (item === '나무') {
      if (nearWall) {
        this.launchOrb(item, p.x, p.y, null, undefined, { wall: nearWall });
      } else {
        let pending = 0;
        for (const f of this.flying) if (f.element === '나무' && f.spot) pending++;
        if (this.walls.length + pending >= MAX_WALLS) { fail(`벽은 ${MAX_WALLS}개까지예요 — 있는 벽에 던지면 길어져요`); return; }
        const sx = Math.max(40, Math.min(WORLD_W - 40, wx));
        const sy = Math.max(40, Math.min(WORLD_H - 40, wy));
        this.launchOrb(item, p.x, p.y, null, { x: sx, y: sy }, { angle: angle ?? 0 });
        this.tapMarks.push({ x: sx, y: sy, life: 30, ok: true });
      }
    } else if (!isElementItem(item)) {
      // 강화 아이템
      if (item === '속도' || item === '탄수') { fail(`${item}는 내 무기칸에 넣어서 써요`); return; }
      if (nearIns) {
        const b = nearIns.buffs;
        if (b.dmg + b.size + b.eff >= INSTALL_BUFF_MAX) { fail(`이 설치물은 강화 ${INSTALL_BUFF_MAX}칸이 다 찼어요`, nearIns.x, nearIns.y); return; }
        if (item === '크기' && !SIZE_IDS.has(nearIns.id)) { fail('이 설치물은 크기를 못 키워요 (장판 종류만 돼요)', nearIns.x, nearIns.y); return; }
        this.launchOrb(item, p.x, p.y, nearIns);
      } else if (nearWall) {
        if (item === '효과') { fail('효과는 벽에는 못 써요'); return; }
        this.launchOrb(item, p.x, p.y, null, undefined, { wall: nearWall });
      } else {
        fail('설치물이나 벽에 대고 던져 주세요'); return;
      }
    } else if (nearIns) {
      if (!this.canFeed(nearIns, item, true)) {
        fail(nearIns.elements.length >= 3 ? '이 설치물은 원소 3칸이 다 찼어요' : '같은 조합이 이미 있어요', nearIns.x, nearIns.y);
        return;
      }
      this.launchOrb(item, p.x, p.y, nearIns);
    } else {
      if (!this.canCreate(item, true)) {
        fail(this.installs.length >= MAX_INSTALLS ? `설치물은 ${MAX_INSTALLS}개까지예요` : '같은 설치물이 이미 있어요 — 거기에 던져서 키워 보세요');
        return;
      }
      const sx = Math.max(60, Math.min(WORLD_W - 60, wx));
      const sy = Math.max(60, Math.min(WORLD_H - 60, wy));
      this.launchOrb(item, p.x, p.y, null, { x: sx, y: sy }, { angle });
      this.tapMarks.push({ x: sx, y: sy, life: 30, ok: true });
    }
    this.pouch.splice(this.selected, 1);
    this.selected = null;
    playHitBeam();
  }

  /** 구슬이 도착했을 때 처리 */
  private landOrb(f: FlyingElementState) {
    const item = f.element;
    const back = (x: number, y: number) => this.launchOrb(item, x, y, null); // 못 쓰면 주머니로 되돌아옴
    const { particles } = this.state;

    if (f.wall) {
      const w = f.wall;
      if (!this.walls.includes(w)) { back(w.x, w.y); return; }
      if (item === '나무') { w.maxHp += 150; w.hp = Math.min(w.maxHp, w.hp + 300); w.len = Math.min(WALL_MAX_LEN, w.len + 70); }
      else if (item === '세기') { w.maxHp += 300; w.hp = w.maxHp; }
      else if (item === '크기') { w.len = Math.min(WALL_MAX_LEN, w.len + 110); }
      w.flash = 20;
      spawnExplosionParticles(particles, w.x, w.y, ITEM_HEX[item], 16);
      playAtomicDecay();
      return;
    }
    if (f.spot) {
      if (item === '나무') {
        if (this.walls.length >= MAX_WALLS) { back(f.spot.x, f.spot.y); return; }
        this.walls.push({ x: f.spot.x, y: f.spot.y, angle: f.angle ?? 0, len: WALL_LEN, hp: WALL_HP, maxHp: WALL_HP, flash: 20 });
        spawnExplosionParticles(particles, f.spot.x, f.spot.y, ITEM_HEX['나무'], 18);
        playAtomicDecay();
      } else if (isElementItem(item) && this.canCreate(item, false)) {
        this.createInstall(item, f.spot.x, f.spot.y, f.angle);
      } else {
        back(f.spot.x, f.spot.y);
      }
      return;
    }
    if (f.target) {
      const ins = f.target;
      if (isElementItem(item)) {
        if (this.canFeed(ins, item, false)) this.feedInstall(ins, item);
        else back(ins.x, ins.y);
        return;
      }
      const b = ins.buffs;
      if (!this.installs.includes(ins) || b.dmg + b.size + b.eff >= INSTALL_BUFF_MAX) { back(ins.x, ins.y); return; }
      if (item === '세기') b.dmg++;
      else if (item === '효과') b.eff++;
      else if (item === '크기') {
        b.size++;
        // 범위는 효과를 켤 때 정해지므로, 잠깐 껐다 켜서 새 크기로 다시 펼친다
        ins.restart = 3;
        this._activeEffectsDirty = true;
      }
      ins.pulse = 40;
      ins.life = ins.maxLife;
      spawnExplosionParticles(particles, ins.x, ins.y, ITEM_HEX[item], 18);
      this.blasts.push({ x: ins.x, y: ins.y, life: 26, r: 150, color: ITEM_HEX[item] });
      playIsotopeWarp();
      return;
    }
    // 나에게 도착 → 주머니로 (테스트 모드에서 '잡으면 얻기'를 끄면 모습만 나오고 안 채워짐)
    if (!this.devMode || this.devCollect) this.addToPouch(item);
    const p = this.state.player;
    spawnExplosionParticles(particles, p.x, p.y, ITEM_HEX[item], 10);
    this.blasts.push({ x: p.x, y: p.y, life: 16, r: 60, color: ITEM_HEX[item] });
    playAtomicDecay();
  }

  /** 장판 크기 배율 (크기 강화 1개당 +30%) — 설치물이면 그 설치물의, 내 무기면 무기의 강화 */
  private sizeMul(id: string): number {
    const ins = this._installById.get(id);
    if (ins) return 1 + ins.buffs.size * 0.3;
    return this._weaponIds.has(id) ? 1 + this.playerBuffs.size * 0.3 : 1;
  }

  /** 발사 조합의 연사 배율 (속도 강화 1개당 +22%, 발사 간격 ÷ 이 값). 내 무기 조합에만. */
  private rateMul(id: string): number {
    return this._weaponIds.has(id) && !this._installById.has(id) ? 1 + this.playerBuffs.spd * 0.22 : 1;
  }

  /** 발사 조합에 탄수 강화로 더해지는 발수 (1개당 +1). 내 무기 조합에만. */
  private extraShots(id: string): number {
    return this._weaponIds.has(id) && !this._installById.has(id) ? this.playerBuffs.multi : 0;
  }

  /** 방향을 정해서 던진 설치물이면 그 방향, 아니면 자동 조준 값 */
  private aim(id: string, auto: number): number {
    const a = this._installById.get(id)?.angle;
    return a === undefined ? auto : a;
  }

  /** 벽: 적을 막고 옆으로 돌아가게 한다. 막힌 적이 벽을 갉아먹는다. */
  private updateWalls() {
    const { enemies, particles } = this.state;
    for (let wi = this.walls.length - 1; wi >= 0; wi--) {
      const w = this.walls[wi];
      if (w.flash > 0) w.flash--;
      const c = Math.cos(w.angle), s = Math.sin(w.angle);
      const half = w.len / 2;
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - w.x, dy = e.y - w.y;
        const r = e.width * 0.5 + WALL_THICK;
        const along = dx * c + dy * s;
        if (along < -half - r || along > half + r) continue;
        const perp = -dx * s + dy * c;
        if (perp > r || perp < -r) continue;
        if (isBossType(e.type)) { w.hp -= 4; continue; } // 보스는 벽을 밀고 지나간다
        // 벽 밖으로 밀어내고, 가까운 끝 쪽으로 미끄러지게 한다
        const side = perp >= 0 ? 1 : -1;
        const fix = side * r - perp;
        e.x += -s * fix;
        e.y += c * fix;
        const dir = along >= 0 ? 1 : -1;
        e.x += c * dir * e.speed;
        e.y += s * dir * e.speed;
        w.hp -= 0.035 * (e.width / 22);
      }
      if (w.hp <= 0) {
        for (let k = -2; k <= 2; k++) {
          spawnExplosionParticles(particles, w.x + c * half * k * 0.5, w.y + s * half * k * 0.5, ITEM_HEX['나무'], 8);
        }
        this.walls.splice(wi, 1);
        this.say('벽이 부서졌어요');
      }
    }
  }

  /** 효과 계산 직전: 강화가 하나라도 있으면 적 체력을 적어 둔다 (세기 강화 계산용) */
  private snapshotHp() {
    let any = this.playerBuffs.dmg > 0;
    if (!any) for (const ins of this.installs) if (ins.buffs.dmg > 0 || ins.buffs.eff > 0) { any = true; break; }
    this._buffActive = any;
    if (!any) return;
    const { enemies } = this.state;
    if (this._hpSnap.length < enemies.length) this._hpSnap = new Float32Array(enemies.length);
    for (let i = 0; i < enemies.length; i++) this._hpSnap[i] = enemies[i].active ? enemies[i].hp : -1;
  }

  /** 효과 계산 직후: 세기 강화만큼 피해를 더 주고, 효과 강화가 있는 설치물은 더 끌고 더 늦춘다 */
  private applyBuffs() {
    if (!this._buffActive) return;
    const { enemies, player } = this.state;
    const pMul = 1 + this.playerBuffs.dmg * 0.25;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e.active) continue;
      // 가장 가까운 설치물(반경 안)
      let ins: InstallState | null = null;
      let bd = BUFF_REACH * BUFF_REACH;
      for (const it of this.installs) {
        const dx = it.x - e.x, dy = it.y - e.y;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; ins = it; }
      }
      if (ins && ins.buffs.eff > 0 && !isBossType(e.type)) {
        const dist = Math.sqrt(bd) || 1;
        const pull = 0.35 * ins.buffs.eff;
        e.x += ((ins.x - e.x) / dist) * pull;
        e.y += ((ins.y - e.y) / dist) * pull;
        e.slow = Math.min(0.92, (e.slow ?? 0) + 0.12 * ins.buffs.eff);
      }
      const before = this._hpSnap[i];
      if (before <= 0 || e.hp >= before) continue;
      let mul = 1;
      if (ins) mul = 1 + ins.buffs.dmg * 0.3;
      else if (pMul > 1 && Math.hypot(e.x - player.x, e.y - player.y) < 700) mul = pMul;
      if (mul <= 1) continue;
      e.hp -= (before - e.hp) * (mul - 1);
      if (e.hp <= 0) this.killEnemy(i);
    }
  }

  private createInstall(el: ElementType, x: number, y: number, angle?: number) {
    const ins: InstallState = {
      x: Math.max(60, Math.min(WORLD_W - 60, x)),
      y: Math.max(60, Math.min(WORLD_H - 60, y)),
      elements: [el], id: `s1:${el}`,
      life: INSTALL_LIFE, maxLife: INSTALL_LIFE, pulse: 30,
      angle, buffs: { dmg: 0, size: 0, eff: 0 },
    };
    this.installs.push(ins);
    this._installById.set(ins.id, ins);
    this._activeEffectsDirty = true;
    spawnExplosionParticles(this.state.particles, ins.x, ins.y, ITEM_HEX[el], 16);
    playAtomicDecay();
  }

  private launchOrb(el: PouchItem, x: number, y: number, target: InstallState | null, spot?: { x: number; y: number }, opt?: { angle?: number; wall?: WallState }) {
    const tx = spot ? spot.x : opt?.wall ? opt.wall.x : target ? target.x : this.state.player.x;
    const ty = spot ? spot.y : opt?.wall ? opt.wall.y : target ? target.y : this.state.player.y;
    const dist = Math.hypot(tx - x, ty - y);
    this.flying.push({
      element: el, sx: x, sy: y, target, spot, angle: opt?.angle, wall: opt?.wall, t: 0,
      duration: Math.max(22, Math.min(70, dist / 16)),
      bend: (Math.random() < 0.5 ? -1 : 1) * (0.18 + Math.random() * 0.2),
    });
  }

  /** 구슬의 현재 위치 (휘어지는 곡선) */
  private orbPos(f: FlyingElementState, t: number): { x: number; y: number } {
    const tx = f.spot ? f.spot.x : f.wall ? f.wall.x : f.target ? f.target.x : this.state.player.x;
    const ty = f.spot ? f.spot.y : f.wall ? f.wall.y : f.target ? f.target.y : this.state.player.y;
    const k = Math.min(1, t / f.duration);
    const e = k * k * (3 - 2 * k); // 부드럽게 출발 → 빨려들듯 도착
    const mx = (f.sx + tx) / 2 - (ty - f.sy) * f.bend;
    const my = (f.sy + ty) / 2 + (tx - f.sx) * f.bend;
    const a = (1 - e) * (1 - e), b = 2 * (1 - e) * e, c = e * e;
    _orbTmp.x = a * f.sx + b * mx + c * tx;
    _orbTmp.y = a * f.sy + b * my + c * ty;
    return _orbTmp;
  }

  private feedInstall(ins: InstallState, el: ElementType) {
    this._installById.delete(ins.id);
    ins.elements.push(el);
    ins.id = comboIdOf(ins.elements) ?? ins.id;
    this._installById.set(ins.id, ins);
    ins.life = ins.maxLife;
    ins.pulse = 40;
    this._activeEffectsDirty = true;
    const { particles } = this.state;
    spawnExplosionParticles(particles, ins.x, ins.y, ITEM_HEX[el], 22);
    spawnLevelUpParticles(particles, ins.x, ins.y);
    this.blasts.push({ x: ins.x, y: ins.y, life: 26, r: 150, color: ITEM_HEX[el] });
    playIsotopeWarp();
  }

  /** 찍은 곳으로 장거리 탄 발사. 근처에 적이 있으면 그 적(원소 적 우선)에게 맞춘다. */
  private snipeAt(wx: number, wy: number) {
    if (this.snipeCharges <= 0) {
      this.tapMarks.push({ x: wx, y: wy, life: 18, ok: false });
      return;
    }
    const { enemies, player } = this.state;
    let tx = wx, ty = wy;
    let bestScore = 80 * 80;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e.active) continue;
      const dx = e.x - wx, dy = e.y - wy;
      let d = dx * dx + dy * dy;
      if (ENEMY_TO_ELEMENT[e.type]) d *= 0.35; // 원소 적이면 좀 멀어도 그쪽으로
      if (d < bestScore) { bestScore = d; tx = e.x; ty = e.y; }
    }
    const dx = tx - player.x, dy = ty - player.y;
    const dist = Math.hypot(dx, dy) || 1;
    const speed = 26;
    this.shots.push({
      x: player.x, y: player.y, tx, ty,
      vx: (dx / dist) * speed, vy: (dy / dist) * speed,
      life: Math.ceil(dist / speed),
    });
    this.snipeCharges--;
    this.tapMarks.push({ x: tx, y: ty, life: 30, ok: true });
    playHitBeam();
  }

  private explodeShot(x: number, y: number) {
    const { enemies, particles, player } = this.state;
    const R = SNIPE_RADIUS;
    const dmg = 60 * player.stats.damageMul * (1 + this.playerBuffs.dmg * 0.25) * (1 + this.state.wave * 0.14);
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e.active) continue;
      const dx = e.x - x, dy = e.y - y;
      const reach = R + e.width * 0.5;
      if (dx * dx + dy * dy > reach * reach) continue;
      e.hp -= dmg;
      spawnHitParticles(particles, e.x, e.y, 0x0f172a);
      if (e.hp <= 0) this.killEnemy(i);
    }
    spawnExplosionParticles(particles, x, y, 0x0f172a, 14);
    spawnExplosionParticles(particles, x, y, 0x38bdf8, 10);
    this.blasts.push({ x, y, life: 20, r: R, color: 0x0f172a });
    playImpact();
  }

  /** 매 프레임: 설치물 수명, 구슬 비행, 탄, 충전 */
  private updateDefense() {
    // 설치물 수명
    for (let i = this.installs.length - 1; i >= 0; i--) {
      const ins = this.installs[i];
      ins.life--;
      if (ins.pulse > 0) ins.pulse--;
      if (ins.restart && --ins.restart <= 0) { ins.restart = 0; this._activeEffectsDirty = true; }
      if (ins.life <= 0) {
        this.installs.splice(i, 1);
        if (this._installById.get(ins.id) === ins) this._installById.delete(ins.id);
        this._activeEffectsDirty = true;
        spawnExplosionParticles(this.state.particles, ins.x, ins.y, 0x94a3b8, 12);
      }
    }

    // 구슬 비행 → 도착 처리
    for (let i = this.flying.length - 1; i >= 0; i--) {
      const f = this.flying[i];
      f.t++;
      if (f.t < f.duration) continue;
      this.flying.splice(i, 1);
      this.landOrb(f);
    }

    // 장거리 탄
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const sh = this.shots[i];
      sh.x += sh.vx;
      sh.y += sh.vy;
      sh.life--;
      if (sh.life <= 0) {
        this.shots.splice(i, 1);
        this.explodeShot(sh.tx, sh.ty);
      }
    }
    // 탄 충전
    if (this.snipeCharges < SNIPE_MAX) {
      this.snipeTimer++;
      if (this.snipeTimer >= SNIPE_RECHARGE / (1 + this.playerBuffs.spd * 0.25)) { this.snipeTimer = 0; this.snipeCharges++; }
    } else {
      this.snipeTimer = 0;
    }

    for (let i = this.blasts.length - 1; i >= 0; i--) if (--this.blasts[i].life <= 0) this.blasts.splice(i, 1);
    for (let i = this.tapMarks.length - 1; i >= 0; i--) if (--this.tapMarks[i].life <= 0) this.tapMarks.splice(i, 1);
    if (this.slotPulse > 0) this.slotPulse--;
    if (this.noticeTimer > 0 && --this.noticeTimer === 0) this.notice = '';
    if (this._baseHitFlash > 0) this._baseHitFlash--;
  }

  /** 핵, 설치물 표시, 구슬, 탄 그리기 */
  private drawDefense() {
    const g = this.fieldGfx;
    const fx = this.fxGfx;
    g.clear();
    fx.clear();
    const fc = this.state.frameCount;
    const p = this.state.player;

    // ── 핵 ──
    const hpRatio = Math.max(0, p.hp / p.maxHp);
    const breathe = 1 + Math.sin(fc * 0.05) * 0.04;
    const hit = this._baseHitFlash > 0;
    g.lineStyle(2, 0x94a3b8, 0.35);
    g.drawCircle(BASE_X, BASE_Y, BASE_RADIUS + 34);
    g.lineStyle(0);
    g.beginFill(hit ? 0xef4444 : 0x38bdf8, 0.14);
    g.drawCircle(BASE_X, BASE_Y, (BASE_RADIUS + 18) * breathe);
    g.endFill();
    g.beginFill(hit ? 0xfca5a5 : 0xffffff, 1);
    g.lineStyle(4, hit ? 0xdc2626 : 0x0f172a, 1);
    g.drawCircle(BASE_X, BASE_Y, BASE_RADIUS);
    g.endFill();
    g.lineStyle(0);
    g.beginFill(hit ? 0xdc2626 : 0x0ea5e9, 1);
    g.drawCircle(BASE_X, BASE_Y, 16 * breathe);
    g.endFill();
    // 체력 고리
    const hpColor = hpRatio > 0.5 ? 0x22c55e : hpRatio > 0.25 ? 0xf59e0b : 0xef4444;
    g.lineStyle(7, 0xe2e8f0, 1);
    g.drawCircle(BASE_X, BASE_Y, BASE_RADIUS + 12);
    if (hpRatio > 0) {
      g.lineStyle(7, hpColor, 1);
      g.moveTo(BASE_X, BASE_Y - (BASE_RADIUS + 12));
      g.arc(BASE_X, BASE_Y, BASE_RADIUS + 12, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * hpRatio);
    }
    g.lineStyle(0);

    // ── 설치물 표시 ──
    for (let i = 0; i < this.installLabels.length; i++) {
      const label = this.installLabels[i];
      const ins = this.installs[i];
      if (!ins) { label.visible = false; continue; }
      const c0 = ITEM_HEX[ins.elements[0]];
      // 남은 시간 고리
      const lifeRatio = ins.life / ins.maxLife;
      const blink = lifeRatio < 0.15 && (fc >> 3) % 2 === 0;
      fx.lineStyle(5, 0xffffff, 0.9);
      fx.drawCircle(ins.x, ins.y, 30);
      if (!blink) {
        fx.lineStyle(5, c0, 1);
        fx.moveTo(ins.x, ins.y - 30);
        fx.arc(ins.x, ins.y, 30, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * lifeRatio);
      }
      // 원소 3칸
      for (let k = 0; k < 3; k++) {
        const ex = ins.x - 26 + k * 26;
        const ey = ins.y - 58;
        const el = ins.elements[k];
        fx.lineStyle(3, 0x0f172a, el ? 1 : 0.3);
        fx.beginFill(el ? ITEM_HEX[el] : 0xffffff, el ? 1 : 0.6);
        fx.drawCircle(ex, ey, 10);
        fx.endFill();
      }
      fx.lineStyle(0);
      if (ins.pulse > 0) {
        const k = 1 - ins.pulse / 40;
        fx.lineStyle(6 * (1 - k) + 1, c0, 1 - k);
        fx.drawCircle(ins.x, ins.y, 30 + k * 190);
        fx.lineStyle(0);
      }
      label.visible = true;
      let name = COMBO_NAMES[ins.id] ?? '';
      const bf = ins.buffs;
      if (bf.dmg + bf.size + bf.eff > 0) {
        name += ' +' + [bf.dmg ? `세기${bf.dmg}` : '', bf.size ? `크기${bf.size}` : '', bf.eff ? `효과${bf.eff}` : ''].filter(Boolean).join(' ');
      }
      const selItem = this.selected !== null ? this.pouch[this.selected] : undefined;
      const selEl = selItem && isElementItem(selItem) ? selItem : undefined;
      if (selItem && !selEl && selItem !== '나무' && selItem !== '속도' && selItem !== '탄수') {
        const ok = bf.dmg + bf.size + bf.eff < INSTALL_BUFF_MAX && (selItem !== '크기' || SIZE_IDS.has(ins.id));
        if (ok) {
          fx.lineStyle(4, ITEM_HEX[selItem], 0.5 + Math.sin(fc * 0.2) * 0.3);
          fx.drawCircle(ins.x, ins.y, THROW_SNAP);
          fx.lineStyle(0);
        } else {
          name += '\n(못 넣음)';
        }
      }
      if (selEl) {
        if (this.canFeed(ins, selEl, true)) {
          name += `\n→ ${COMBO_NAMES[comboIdOf([...ins.elements, selEl]) ?? ''] ?? ''}`;
          // 넣을 수 있는 설치물은 고리로 강조
          fx.lineStyle(4, ITEM_HEX[selEl], 0.5 + Math.sin(fc * 0.2) * 0.3);
          fx.drawCircle(ins.x, ins.y, THROW_SNAP);
          fx.lineStyle(0);
        } else {
          name += '\n(못 넣음)';
        }
      }
      if (label.text !== name) label.text = name;
      label.x = ins.x;
      label.y = ins.y - 74;
    }

    // ── 방향을 정한 설치물: 화살표 ──
    for (const ins of this.installs) {
      if (ins.angle === undefined) continue;
      const ca = Math.cos(ins.angle), sa = Math.sin(ins.angle);
      const x0 = ins.x + ca * 40, y0 = ins.y + sa * 40;
      const x1 = ins.x + ca * 78, y1 = ins.y + sa * 78;
      fx.lineStyle(6, 0x0f172a, 0.9);
      fx.moveTo(x0, y0); fx.lineTo(x1, y1);
      fx.moveTo(x1, y1); fx.lineTo(x1 - ca * 16 - sa * 12, y1 - sa * 16 + ca * 12);
      fx.moveTo(x1, y1); fx.lineTo(x1 - ca * 16 + sa * 12, y1 - sa * 16 - ca * 12);
      fx.lineStyle(0);
    }

    // ── 나무 벽 ──
    for (const w of this.walls) {
      const cw = Math.cos(w.angle), sw = Math.sin(w.angle);
      const hx = cw * w.len / 2, hy = sw * w.len / 2;
      g.lineStyle(WALL_THICK * 2 + 6, 0x0f172a, 1);
      g.moveTo(w.x - hx, w.y - hy); g.lineTo(w.x + hx, w.y + hy);
      g.lineStyle(WALL_THICK * 2, w.flash > 0 ? 0x86efac : 0x15803d, 1);
      g.moveTo(w.x - hx, w.y - hy); g.lineTo(w.x + hx, w.y + hy);
      // 남은 체력만큼 밝은 속선
      const hr = Math.max(0, w.hp / w.maxHp);
      g.lineStyle(6, hr > 0.35 ? 0xbbf7d0 : 0xfca5a5, 1);
      g.moveTo(w.x - hx, w.y - hy); g.lineTo(w.x - hx + cw * w.len * hr, w.y - hy + sw * w.len * hr);
      g.lineStyle(0);
      const selW = this.selected !== null ? this.pouch[this.selected] : undefined;
      if (selW === '나무' || selW === '세기' || selW === '크기') {
        fx.lineStyle(4, ITEM_HEX[selW], 0.5 + Math.sin(fc * 0.2) * 0.3);
        fx.drawCircle(w.x, w.y, 46);
        fx.lineStyle(0);
      }
    }

    // ── 끌어서 방향 정하는 중: 미리보기 ──
    if (this.aimDrag && this.selected !== null) {
      const a = this.aimDrag;
      const item = this.pouch[this.selected];
      const ang = Math.atan2(a.ay, a.ax);
      const ca = Math.cos(ang), sa = Math.sin(ang);
      if (item === '나무') {
        fx.lineStyle(WALL_THICK * 2, 0x15803d, 0.5);
        fx.moveTo(a.x - ca * WALL_LEN / 2, a.y - sa * WALL_LEN / 2);
        fx.lineTo(a.x + ca * WALL_LEN / 2, a.y + sa * WALL_LEN / 2);
      } else if (item) {
        fx.lineStyle(6, ITEM_HEX[item], 0.8);
        fx.drawCircle(a.x, a.y, 30);
        fx.moveTo(a.x + ca * 30, a.y + sa * 30); fx.lineTo(a.x + ca * 260, a.y + sa * 260);
        fx.moveTo(a.x + ca * 260, a.y + sa * 260); fx.lineTo(a.x + ca * 236 - sa * 16, a.y + sa * 236 + ca * 16);
        fx.moveTo(a.x + ca * 260, a.y + sa * 260); fx.lineTo(a.x + ca * 236 + sa * 16, a.y + sa * 236 - ca * 16);
      }
      fx.lineStyle(0);
    }

    // ── 날아가는 원소 구슬 (꼬리 포함) ──
    for (const f of this.flying) {
      const col = ITEM_HEX[f.element];
      for (let k = 7; k >= 1; k--) {
        const tt = f.t - k * 1.6;
        if (tt < 0) continue;
        const q = this.orbPos(f, tt);
        fx.beginFill(col, 0.5 * (1 - k / 8));
        fx.drawCircle(q.x, q.y, 11 * (1 - k / 9));
        fx.endFill();
      }
      const q = this.orbPos(f, f.t);
      const qx = q.x, qy = q.y;
      fx.beginFill(col, 0.25);
      fx.drawCircle(qx, qy, 22);
      fx.endFill();
      fx.lineStyle(3, 0x0f172a, 1);
      fx.beginFill(col, 1);
      fx.drawCircle(qx, qy, 11);
      fx.endFill();
      fx.lineStyle(0);
      fx.beginFill(0xffffff, 0.9);
      fx.drawCircle(qx - 3, qy - 3, 3.5);
      fx.endFill();
    }

    // ── 장거리 탄 ──
    for (const sh of this.shots) {
      fx.lineStyle(7, 0x38bdf8, 0.45);
      fx.moveTo(sh.x - sh.vx * 2.6, sh.y - sh.vy * 2.6);
      fx.lineTo(sh.x, sh.y);
      fx.lineStyle(3, 0x0f172a, 1);
      fx.moveTo(sh.x - sh.vx * 1.4, sh.y - sh.vy * 1.4);
      fx.lineTo(sh.x, sh.y);
      fx.lineStyle(0);
      fx.beginFill(0x0f172a, 1);
      fx.drawCircle(sh.x, sh.y, 7);
      fx.endFill();
    }
    for (const b of this.blasts) {
      const k = 1 - b.life / 26;
      fx.lineStyle(8 * (1 - k) + 1, b.color, Math.max(0, 0.9 - k));
      fx.drawCircle(b.x, b.y, b.r * (0.25 + 0.75 * k));
      fx.lineStyle(0);
    }
    for (const m of this.tapMarks) {
      const a = m.life / 30;
      const col = m.ok ? 0x0f172a : 0xef4444;
      const r = 26 + (1 - a) * 10;
      fx.lineStyle(3, col, a);
      fx.drawCircle(m.x, m.y, r);
      fx.moveTo(m.x - r - 8, m.y); fx.lineTo(m.x - r + 8, m.y);
      fx.moveTo(m.x + r - 8, m.y); fx.lineTo(m.x + r + 8, m.y);
      fx.moveTo(m.x, m.y - r - 8); fx.lineTo(m.x, m.y - r + 8);
      fx.moveTo(m.x, m.y + r - 8); fx.lineTo(m.x, m.y + r + 8);
      fx.lineStyle(0);
    }
  }

  /** 확대/축소: 전장 전체를 그린 캔버스를 CSS로 키워서 내 주변만 보이게 한다. */
  private applyView() {
    this.zoomT += ((this.zoomOut ? 1 : 0) - this.zoomT) * 0.2;
    if (Math.abs((this.zoomOut ? 1 : 0) - this.zoomT) < 0.002) this.zoomT = this.zoomOut ? 1 : 0;
    const z = 2 - this.zoomT; // 2 = 확대, 1 = 전체
    const vw = WORLD_W / z;
    const vh = WORLD_H / z;
    const p = this.state.player;
    const tx = Math.max(0, Math.min(WORLD_W - vw, p.x - vw / 2));
    const ty = Math.max(0, Math.min(WORLD_H - vh, p.y - vh * 0.55));
    this._camX += (tx - this._camX) * 0.25;
    this._camY += (ty - this._camY) * 0.25;
    const cx = Math.max(0, Math.min(WORLD_W - vw, this._camX));
    const cy = Math.max(0, Math.min(WORLD_H - vh, this._camY));
    this.view.x = cx; this.view.y = cy; this.view.w = vw; this.view.h = vh;

    const canvas = this.app.view as HTMLCanvasElement;
    const W = this._wrapper?.clientWidth ?? 0;
    const H = this._wrapper?.clientHeight ?? 0;
    if (W > 0) {
      canvas.style.transform =
        `translate(${(-cx / WORLD_W) * W * z}px, ${(-cy / WORLD_H) * H * z}px) scale(${z})`;
    }
    // 인-캔버스 UI는 보이는 영역에 맞춰 붙인다
    this.uiContainer.x = cx;
    this.uiContainer.y = cy;
    this.uiContainer.scale.set(vw / UI_W);
  }

  private render() {
    drawPlayer(this.playerGfx, this.state);

    drawEnemies(this.entityLayer, this.state, this.enemyGfx);
    drawProjectiles(this.effectLayer, this.state, this.projGfx);
    // DEV: 오브 렌더링 제거
    // drawXPOrbs(this.entityLayer, this.state, this.orbGfx);
    // drawElementOrbs(this.entityLayer, this.state, this.elementOrbGfx);
    drawParticles(this.particleRenderer, this.state);
    drawWeaponEffects(this.effectLayer, this.state, this.effectGfx);
    drawEnemyProjectiles(this.enemyProjectileGfx, this.enemyProjectileGlowGfx, this.state);
    // 체력/경험치는 화면 위 HUD와 핵 고리로 보여준다 (캐릭터 밑 막대는 안 그림)
    applyCamera(this.worldContainer, this.state, this.playerLayer);
    this.drawDefense();
    this.applyView();
    updateUI(this.ui, this.state);
  }

  restart() {
    // Clean up all graphics
    this.enemyGfx.forEach(g => { g.destroy(); });
    this.projGfx.forEach(g => { g.destroy(); });
    this.orbGfx.forEach(g => { g.destroy(); });
    this.elementOrbGfx.forEach(g => { g.destroy(); });
    this.effectGfx.forEach(g => { g.destroy(); });
    this.enemyGfx = [];
    this.projGfx = [];
    this.orbGfx = [];
    this.elementOrbGfx = [];
    this.effectGfx = [];
    // 파티클 sprites는 ParticleContainer 안에 있어 container 삭제 시 정리됨 (재시작에선 재사용)

    this.gameOverOverlay.container.visible = false;

    this.setupState();
    this.installs = [];
    this._installById.clear();
    this.flying = [];
    this.shots = [];
    this.blasts = [];
    this.tapMarks = [];
    this.snipeCharges = SNIPE_MAX;
    this.snipeTimer = 0;
    this.pouch = [];
    this.selected = null;
    this.notice = '';
    this.walls = [];
    this.playerBuffs = { dmg: 0, spd: 0, multi: 0, size: 0 };
    this.aimDrag = null;
    this._bossQueueIndex = 0;
    this._activeEffectsDirty = true;
  }

  destroy() {
    this.destroyed = true;
    this.effectManager?.destroy();
    window.removeEventListener('keydown', this._keyDown);
    window.removeEventListener('keyup', this._keyUp);
    if (this._joystickCanvas) {
      this._joystickCanvas.removeEventListener('pointerdown', this._ptrDown);
      this._joystickCanvas.removeEventListener('wheel', this._wheel);
      window.removeEventListener('pointermove', this._ptrMove);
      window.removeEventListener('pointerup', this._ptrUp);
      window.removeEventListener('pointercancel', this._ptrUp);
      this._joystickCanvas = null;
    }
    this.app.ticker.remove(this.gameLoop);
    this.app.destroy(true, { children: true, texture: true });
  }
}

// ── 세로 방어전 상수 ──
const MAX_INSTALLS = 5;
const INSTALL_LIFE = 45 * 60;
const SUCK_RADIUS = 280;
const POUCH_MAX = 5;
/** 던질 때 이 거리 안에 설치물이 있으면 거기에 넣는다 */
const THROW_SNAP = 95;
const SNIPE_MAX = 3;
const SNIPE_RECHARGE = 50;
const SNIPE_RADIUS = 85;
const ITEM_HEX: Record<PouchItem, number> = {
  '빛': 0xfacc15, '암흑': 0x7c3aed, '흙': 0xa16207, '불': 0xef4444, '물': 0x3b82f6, '전기': 0xa78bfa,
  '나무': 0x15803d, '세기': 0xdc2626, '속도': 0x0891b2, '탄수': 0x475569, '크기': 0xea580c, '효과': 0xc026d3,
};
const BUFF_CAP = 5;
const INSTALL_BUFF_MAX = 3;
const BUFF_REACH = 340;
const MAX_WALLS = 4;
const WALL_LEN = 190;
const WALL_MAX_LEN = 520;
const WALL_HP = 450;
const WALL_THICK = 11;
/** 크기 강화를 받을 수 있는 설치물 (범위 값을 켤 때 넘기는 장판 종류) */
/** 이펙트 안쪽 충전/발사 타이머로 쏘는 발사 조합 — 무기 강화(속도·탄수)를 이펙트에 직접 넘긴다 */
const FIRE_BUFF_FX: ReadonlyArray<[string, FireBuffFx]> = [
  ['s1:빛', 'lightEffect'], ['c2:물,빛', 'waterLightEffect'], ['c2:불,빛', 'fireLightEffect'],
  ['c2:빛,흙', 'earthLightEffect'], ['c2:빛,전기', 'lightElectricEffect'],
  ['c3:물,빛,전기', 'waterLightElectricEffect'], ['c3:불,빛,전기', 'fireLightElectricEffect'],
  ['c3:빛,암흑,전기', 'lightElectricDarkEffect'], ['c3:빛,전기,흙', 'earthLightElectricEffect'],
  ['ult:불', 'fireUltimateEffect'], ['c3:물,불,빛', 'waterFireLightEffect'], ['c3:물,빛,흙', 'waterEarthLightEffect'],
];
/** 범위를 이펙트 안에서 정하는 장판 조합 — 크기 강화를 이펙트에 직접 넘긴다 */
const FIELD_SIZE_FX: ReadonlyArray<[string, SizeBuffFx]> = [
  ['ult:물', 'waterUltimateEffect'], ['ult:흙', 'earthUltimateEffect'], ['c2:물,불', 'waterFireEffect'],
  ['c2:불,암흑', 'fireDarkEffect'], ['c2:불,흙', 'earthFireEffect'], ['c2:빛,암흑', 'lightDarkEffect'],
  ['c2:암흑,전기', 'electricDarkEffect'], ['c2:암흑,흙', 'earthDarkEffect'], ['c3:물,빛,암흑', 'waterLightDarkEffect'],
  ['c3:불,빛,암흑', 'fireLightDarkEffect'], ['c3:불,암흑,흙', 'earthFireDarkEffect'], ['c3:빛,암흑,흙', 'earthLightDarkEffect'],
  ['c3:물,불,전기', 'waterFireElectricEffect'], ['c3:물,불,흙', 'waterEarthFireEffect'], ['c3:불,전기,흙', 'earthFireElectricEffect'],
  ['c3:불,빛,흙', 'earthFireLightEffect'], ['c3:물,암흑,흙', 'waterEarthDarkEffect'], ['c3:물,불,암흑', 'waterFireDarkEffect'],
  ['c3:물,암흑,전기', 'waterElectricDarkEffect'],
];
const SIZE_IDS = new Set(['s1:물', 's1:흙', 's1:암흑', 'ult:암흑', 'c2:물,암흑', 'c2:물,전기', 'c2:물,흙', 'c2:전기,흙', 'c3:물,전기,흙', 'c3:암흑,전기,흙']);
const _orbTmp = { x: 0, y: 0 };

// ── 레벨업 시스템 유틸 (모듈 스코프) ──

/** 초반은 매우 빠르게(첫 10레벨 빠른 피드백), 후반은 완만. */
function computeXpToNext(level: number): number {
  // L=1: 18, L=3: 27, L=6: 43, L=9: 64, L=10: 72, L=20: 220, L=30: 460, L=60: 1750, L=100: 4810, L=150: 8260
  // 방어전: 멀리서 잡아도 경험치가 바로 들어오므로 곡선을 가파르게
  return Math.floor(30 + level * 26 + level * level * 1.6);
}

function pickRandomElements(count: number): ElementType[] {
  const pool = [...ALL_ELEMENTS];
  const result: ElementType[] = [];
  for (let i = 0; i < count; i++) {
    if (pool.length === 0) {
      // 6개 초과 요청 시 중복 허용
      result.push(ALL_ELEMENTS[Math.floor(Math.random() * ALL_ELEMENTS.length)]);
    } else {
      const idx = Math.floor(Math.random() * pool.length);
      result.push(pool.splice(idx, 1)[0]);
    }
  }
  return result;
}

/** 지정 무기 슬롯의 첫 번째 빈 칸에 원소 배치. 이미 완성된 무기면 no-op. */
function placeElementIntoFirstEmpty(state: GameState, weaponIndex: number, element: ElementType): void {
  const slot = state.player.weaponSlots[weaponIndex];
  if (!slot || slot.weapon) return;
  for (let i = 0; i < 3; i++) {
    if (slot.elements[i] === null) {
      slot.elements[i] = element;
      tryCompleteWeapon(slot);
      return;
    }
  }
}

function placeElementIntoSlot(state: GameState, weaponIndex: number, slotIndex: number, element: ElementType): void {
  const slot = state.player.weaponSlots[weaponIndex];
  if (!slot) return;
  if (slotIndex < 0 || slotIndex > 2) return;
  if (slot.elements[slotIndex] !== null) return;
  slot.elements[slotIndex] = element;
  tryCompleteWeapon(slot);
}

function tryCompleteWeapon(slot: GameState['player']['weaponSlots'][number]): void {
  if (slot.elements.every((e) => e !== null)) {
    slot.weapon = getWeaponForElements(slot.elements);
    slot.weaponTimer = 0;
  }
}
