export interface Vec2 {
  x: number;
  y: number;
}

export type ElementType = '빛' | '암흑' | '흙' | '불' | '물' | '전기';

export const ELEMENT_COLORS: Record<ElementType, string> = {
  '빛': '#fef08a',
  '암흑': '#7c3aed',
  '흙': '#a16207',
  '불': '#ef4444',
  '물': '#3b82f6',
  '전기': '#a78bfa',
};

export const ALL_ELEMENTS: ElementType[] = ['빛', '암흑', '흙', '불', '물', '전기'];

export type EnemyType =
  | 'grunt' | 'runner' | 'tank'                     // 중립 (원소 없음)
  | 'fire' | 'water' | 'earth' | 'light' | 'electric' | 'dark'  // 원소 변종
  | 'wood'                                           // 나무 (잡으면 벽 재료)
  | 'boss_water' | 'boss_fire' | 'boss_earth'       // 원소 보스 (거대, 느림, 역공)
  | 'boss_light' | 'boss_electric' | 'boss_dark';

export interface EnemyConfig {
  type: EnemyType;
  speed: number;
  hp: number;          // base HP. 실제 HP는 spawn 시 wave 스케일 적용
  color: number;
  xp: number;
  width: number;       // 원형 렌더 기준 직경 (= 2 × radius)
  height: number;      // 히트박스 호환용 — 원형은 width와 동일 값
  label: string;
}

export const ENEMY_CONFIGS: Record<EnemyType, EnemyConfig> = {
  // ── 중립 (회갈색 톤) ──
  grunt:  { type: 'grunt',  speed: 0.6,  hp: 30,  color: 0x78716c, xp: 8,  width: 22, height: 22, label: '잔챙이' },
  runner: { type: 'runner', speed: 1.25, hp: 18,  color: 0x57534e, xp: 10, width: 16, height: 16, label: '추격자' },
  tank:   { type: 'tank',   speed: 0.4,  hp: 100, color: 0x44403c, xp: 20, width: 32, height: 32, label: '탱크' },
  // ── 원소 변종 (원소 색상, 중형) ──
  fire:     { type: 'fire',     speed: 0.65, hp: 50, color: 0xef4444, xp: 14, width: 22, height: 22, label: '화염체' },
  water:    { type: 'water',    speed: 0.7,  hp: 55, color: 0x3b82f6, xp: 14, width: 22, height: 22, label: '수침체' },
  earth:    { type: 'earth',    speed: 0.45, hp: 90, color: 0xa16207, xp: 18, width: 26, height: 26, label: '암석체' },
  light:    { type: 'light',    speed: 0.8,  hp: 40, color: 0xfde047, xp: 14, width: 20, height: 20, label: '광체' },
  electric: { type: 'electric', speed: 0.9,  hp: 45, color: 0xa78bfa, xp: 16, width: 20, height: 20, label: '뇌체' },
  dark:     { type: 'dark',     speed: 0.55, hp: 130, color: 0x7c3aed, xp: 22, width: 28, height: 28, label: '암흑체' },
  wood:     { type: 'wood',     speed: 0.5,  hp: 70, color: 0x15803d, xp: 14, width: 24, height: 24, label: '나무체' },
  // ── 원소 보스 (매우 거대 + 매우 느림 + 역공격) ──
  // HP는 base 값 → 실제 스폰 시 웨이브 스케일로 추가 강화됨. width/height는 렌더용 직경.
  boss_water:    { type: 'boss_water',    speed: 0.18, hp: 3500, color: 0x1d4ed8, xp: 300, width: 120, height: 120, label: '해일의 군주' },
  boss_fire:     { type: 'boss_fire',     speed: 0.20, hp: 3200, color: 0xdc2626, xp: 300, width: 115, height: 115, label: '화염의 군주' },
  boss_earth:    { type: 'boss_earth',    speed: 0.14, hp: 4500, color: 0x92400e, xp: 320, width: 140, height: 140, label: '대지의 군주' },
  boss_light:    { type: 'boss_light',    speed: 0.22, hp: 2800, color: 0xeab308, xp: 300, width: 110, height: 110, label: '광휘의 군주' },
  boss_electric: { type: 'boss_electric', speed: 0.24, hp: 2600, color: 0x7c3aed, xp: 300, width: 110, height: 110, label: '뇌전의 군주' },
  boss_dark:     { type: 'boss_dark',     speed: 0.16, hp: 4000, color: 0x4c1d95, xp: 320, width: 130, height: 130, label: '심연의 군주' },
};

export function isBossType(t: EnemyType): boolean {
  return t === 'boss_water' || t === 'boss_fire' || t === 'boss_earth'
    || t === 'boss_light' || t === 'boss_electric' || t === 'boss_dark';
}

export const BOSS_TO_ELEMENT: Partial<Record<EnemyType, ElementType>> = {
  boss_water: '물', boss_fire: '불', boss_earth: '흙',
  boss_light: '빛', boss_electric: '전기', boss_dark: '암흑',
};

export type WeaponEffectType = 'projectile' | 'aura' | 'beam' | 'explosion' | 'lightning' | 'wave';

export interface WeaponDef {
  name: string;
  elements: string; // sorted joined key e.g. "불,빛,흙"
  effectType: WeaponEffectType;
  damage: number;
  color: number;
  interval: number; // frames between activations
  description: string;
  uniqueId?: string; // unique renderer key for S/SS tier weapons
}

export interface WeaponSlotState {
  elements: (ElementType | null)[]; // [null, null, null]
  weapon: WeaponDef | null; // set when 3 elements combined
  weaponTimer: number;
}

export interface ElementOrbState {
  x: number;
  y: number;
  element: ElementType;
  life: number;
  maxLife: number;
  active: boolean;
}

export interface PlayerStats {
  /** 경험치 획득 배수 */
  xpGainMul: number;
  /** 기본 공격 / 무기 데미지 배수 */
  damageMul: number;
  /** 공격 속도 배수 (interval을 나눔) */
  atkSpeedMul: number;
  /** 크리티컬 확률 0~1 */
  critChance: number;
}

export function createDefaultStats(): PlayerStats {
  return { xpGainMul: 1.0, damageMul: 1.0, atkSpeedMul: 1.0, critChance: 0 };
}

export interface PlayerState {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  speed: number;
  xp: number;
  level: number;
  xpToNext: number;
  invincibleFrames: number;
  weaponSlots: WeaponSlotState[];
  activeSlotIndex: number;
  kills: number;
  score: number;
  comboCount: number;
  comboTimer: number;
  stats: PlayerStats;
  skills: SkillState;
}

// ── 액티브 스킬 ──
// 원소 보스 처치 시 해금. 쿨타임 재사용. Q 키로 발동.
export type SkillId = 'water_tidal' | 'fire_inferno' | 'earth_quake' | 'light_judgment' | 'electric_storm' | 'dark_abyss';

export interface SkillSlot {
  unlocked: boolean;
  cooldown: number;      // 현재 쿨다운 남은 frames
  maxCooldown: number;   // 풀 쿨타임
}

export interface SkillState {
  water_tidal: SkillSlot;
  fire_inferno: SkillSlot;
  earth_quake: SkillSlot;
  light_judgment: SkillSlot;
  electric_storm: SkillSlot;
  dark_abyss: SkillSlot;
}

export function createDefaultSkills(): SkillState {
  const mk = (maxCd: number): SkillSlot => ({ unlocked: false, cooldown: 0, maxCooldown: maxCd });
  return {
    water_tidal:     mk(600),  // 10s
    fire_inferno:    mk(600),
    earth_quake:     mk(600),
    light_judgment:  mk(600),
    electric_storm:  mk(600),
    dark_abyss:      mk(600),
  };
}

// ── 적 발사체 (보스 역공격) ──
export interface EnemyProjectileState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  damage: number;
  life: number;     // remaining frames
  color: number;
  active: boolean;
  /** 보스 공격 variant (랜더·물리 분기). 기본 undefined=일반 투사체. */
  variant?:
    | 'water_resonance_pulse' // A: 미니 Phase Resonator atom 투사체
    | 'water_harmonic_beam'   // B: sine-undulating beam + splash
    | 'water_tidal_preview'   // C 예고: hex reticle + 수축 링
    | 'water_tidal_mesh'      // C 폭발: expanding fan-triangulation mesh
    | 'fire_plasma_pulse'      // A: Plasma Whip — 곡선 호 | C: Solar Pursuit — homing
    | 'fire_solar_flare'       // B: Twin Comet Cross — 2발 곡선 교차
    | 'earth_orbital_meteor'   // A: 궤도 선회 → 탈출 | C: 3-spread Crystal Barrage
    | 'earth_tectonic_wall'    // B: 좌우 crystal wall 접근 (수렴 압착)
    | 'electric_chain_strike'  // A: 경로 따라 연쇄 strike node
    | 'electric_arc_rail'      // B: 보스→타겟너머 정지 전기 선 (긴 hit zone)
    | 'electric_dual_terminal' // C: 플레이어 양옆 pole 2개 + arcing 선
    | 'light_convergence_mote'    // A 예고: photon mote가 보스 코어로 나선 수렴 (visual only, 연속 스트림)
    | 'light_convergence_anchor'  // A 예고: 보스 위치 rotating prism core (visual only)
    | 'light_convergence_beam'    // A: 수렴 완료 후 보스→플레이어 방향 단일 레이저 (4 hit point)
    | 'light_prism_mote'        // B: 보스 양옆 3 emitter mote (strike 때 각자 평행 레이저 발사)
    | 'light_prism_beam'        // B hit point: prism 평행 레이저 축 위의 피격 포인트
    | 'light_collapse_mote'     // C: 플레이어 주위 링 모트 (strike 때 중심으로 돌진)
    | 'light_collapse_anchor'   // C anchor: 잠금점 visual marker (ring outline + crosshair)
    | 'dark_accretion_jet'     // A: spiral-outward 투사체 (log-spiral 궤적)
    | 'dark_accretion_anchor'  // A 예고: 보스 위치 counter-rotating wind-up 링 (visual only)
    | 'dark_rift_beam'         // B: spacetime rift 선분 hit point
    | 'dark_mesh_pull';        // C: 보스의 시공간 mesh가 팽창→수축하며 플레이어 끌어당김
  /** 지연 투사체: 타이머 끝나면 실제 activate (착탄 대미지) — delay 동안은 예고/마커만 렌더 */
  delay?: number;
  /** delay 동안 N 프레임 비행 후 정지 (traveling preview — 보스→타겟 이동) */
  travelFramesLeft?: number;
  /** N 프레임 뒤 spinSpeed=0으로 강제 (orbit-then-escape 패턴 — earth A) */
  orbitalReleaseAt?: number;
  /** 선/호/체인의 시작점 (electric arc rail, dual terminal 등) */
  originX?: number;
  originY?: number;
  /** 선/체인의 끝점 또는 2차 pole 위치 (electric arc rail, dual terminal) */
  targetX?: number;
  targetY?: number;
  /** orbit 반경 — 설정 시 pr.x/y는 origin 주위 circle에 잠금 */
  orbitRadius?: number;
  /** orbitRadius 프레임당 감쇠 계수 (0.95~0.98 등). 설정 시 delay 단계에서 orbitRadius *= shrinkRate */
  shrinkRate?: number;
  /** 추적 투사체용: 가속 */
  homing?: boolean;
  /** 초기 생성 시 각도 (tendril 회전용) */
  spinAngle?: number;
  /** 스핀 속도 (tendril) */
  spinSpeed?: number;
  /** 사인파 이동: 직진 방향에 수직하는 sin 오실레이션 */
  waveBaseVx?: number;
  waveBaseVy?: number;
  wavePerpX?: number;
  wavePerpY?: number;
  waveAmp?: number;        // px 단위 피크 변위
  wavePhase?: number;      // 현재 위상
  wavePhaseSpeed?: number; // 프레임당 위상 증가
  /** 소멸/폭발 시 radial 서브-투사체 방출 (resonance lock 등) */
  onExpireSpawnCount?: number;
  onExpireSpawnSpeed?: number;
  onExpireSpawnLife?: number;
  onExpireSpawnRadius?: number;
  onExpireSpawnDamage?: number;
  onExpireSpawnColor?: number;
  onExpireSpawnVariant?: EnemyProjectileState['variant'];
}

// ── 레벨업 이벤트 시스템 ──
export type LevelEventKind = 'element_select' | 'element_place' | 'stat_upgrade';

export interface StatUpgradeChoice {
  id: string;
  icon: string;
  label: string;
  description: string;
}

export interface LevelEvent {
  kind: LevelEventKind;
  level: number;
  /** element_select / element_place: 플레이어에게 보여줄 랜덤 후보 (3장) */
  elementChoices?: ElementType[];
  /** element_select: 고정 타겟 무기 슬롯 (0/1/2) */
  targetWeaponIndex?: number;
  /** element_place: 현재 슬롯 스냅샷 (UI가 빈 칸 시각화에 사용) */
  slotsSnapshot?: (ElementType | null)[][];
  /** stat_upgrade: 3~4개 선택지 */
  statChoices?: StatUpgradeChoice[];
}

export type LevelEventResolution =
  | { kind: 'element_select'; element: ElementType }
  | { kind: 'element_place'; element: ElementType; weaponIndex: number; slotIndex: number }
  | { kind: 'stat_upgrade'; choiceId: string };

export interface EnemyState {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  speed: number;
  type: EnemyType;
  color: number;
  xp: number;
  width: number;
  height: number;
  active: boolean;
  angle: number;
  /** 스턴 잔여 프레임 — 0보다 크면 이동 정지 (운석/기타 CC 효과) */
  stunFrames?: number;
  /** 보스 역공격 쿨다운 (frames) — 0이 되면 발사 */
  bossAttackTimer?: number;
  /** 이번 프레임에 걸린 둔화 비율 0~1 (장판류가 매 프레임 설정, 이동 후 0으로 초기화) */
  slow?: number;
}

export interface ProjectileState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  damage: number;
  color: number;
  radius: number;
  active: boolean;
  lifetime: number;
  maxLifetime: number;
  pierce: number;
  elementType?: ElementType;        // 원소 타입 (렌더링 분기용)
  onHitEffect?: 'fire_splash';     // 적중 시 특수 효과
}

export interface XPOrbState {
  x: number;
  y: number;
  value: number;
  active: boolean;
}

export interface ParticleState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: number;
  size: number;
  active: boolean;
}

export interface GameState {
  player: PlayerState;
  enemies: EnemyState[];
  projectiles: ProjectileState[];
  enemyProjectiles: EnemyProjectileState[];
  xpOrbs: XPOrbState[];
  elementOrbs: ElementOrbState[];
  particles: ParticleState[];
  wave: number;
  waveTimer: number; // frames
  frameCount: number;
  autoAttackTimer: number;
  paused: boolean;
  gameOver: boolean;
  cameraX: number;
  cameraY: number;
  shakeX: number;
  shakeY: number;
  shakeFrames: number;
  waveAnnounceTimer: number;
  comboDisplayTimer: number;
  comboDisplayCount: number;
  weaponEffects: WeaponEffectState[];
  beamAngles: number[]; // per-slot beam angle
  levelUpTextTimer: number;
  /** 처리 대기 중인 레벨업 이벤트. null이면 없음. 값이 있으면 game is paused. */
  pendingLevelEvent: LevelEvent | null;
}

export interface WeaponEffectState {
  type: WeaponEffectType;
  uniqueId?: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  damage: number;
  color: number;
  life: number;
  maxLife: number;
  active: boolean;
  angle: number;
  hitEnemies: Set<number>;
}

// ── 세로 방어전 ──
// 전장 전체(1080×1920)를 항상 한 장으로 그리고, 확대/축소는 캔버스를 CSS로 키워서 보여준다.
// 그래서 카메라는 항상 (0,0)이고 CANVAS = WORLD.
export const CANVAS_W = 1080;
export const CANVAS_H = 1920;
export const WORLD_W = 1080;
export const WORLD_H = 1920;
/** 인-캔버스 UI(웨이브 알림, 게임오버 등) 설계 기준 크기 — 확대 화면 한 장 */
export const UI_W = 540;
export const UI_H = 960;
/** 지켜야 하는 핵 위치 */
export const BASE_X = WORLD_W / 2;
export const BASE_Y = WORLD_H - 400;
export const BASE_RADIUS = 46;
/** 적 전체 이동 속도 배율 (멀리 보고 대응할 시간을 주기 위해 느리게) */
export const ENEMY_SPEED_SCALE = 0.7;

/** 원소 적 → 떨어뜨리는 원소 */
export const ENEMY_TO_ELEMENT: Partial<Record<EnemyType, ElementType>> = {
  fire: '불', water: '물', earth: '흙', light: '빛', electric: '전기', dark: '암흑',
};
/**
 * 원소 적을 잡았을 때 원소가 실제로 떨어질 확률. 조합이 쉽게 완성되지 않게 —
 * 빛은 드물게, 암흑은 훨씬 드물게. (등장 빈도는 spawner.ts 의 가중치)
 */
export const ELEMENT_DROP_CHANCE: Record<ElementType, number> = {
  '물': 0.5, '불': 0.5, '흙': 0.5, '전기': 0.5, '빛': 0.35, '암흑': 0.2,
};
/** 잡은 자리에 설치물로 깔리는 원소 (나머지는 나에게 날아와 조합) */
export const INSTALL_SEED_ELEMENTS: ElementType[] = ['암흑', '흙'];

/** 원소 조합 → 효과 ID (기존 엔진 규칙과 동일) */
export function comboIdOf(elements: ElementType[]): string | null {
  if (elements.length === 0) return null;
  const uniq = [...new Set(elements)].sort();
  if (elements.length === 3 && uniq.length === 1) return `ult:${uniq[0]}`;
  if (elements.length === 3 && uniq.length === 3) return `c3:${uniq.join(',')}`;
  if (uniq.length === 2) return `c2:${uniq.join(',')}`;
  return `s1:${uniq[0]}`;
}

export const COMBO_NAMES: Record<string, string> = {
  's1:물': '파동', 's1:불': '화염방사', 's1:빛': '레이저', 's1:전기': '감전 체인', 's1:흙': '모래지옥', 's1:암흑': '중력 우물',
  'ult:물': '대해일', 'ult:불': '태양', 'ult:빛': '신광 폭격', 'ult:전기': '뇌신의 분노', 'ult:흙': '운석우', 'ult:암흑': '블랙홀',
  'c2:물,불': '스팀 폭발', 'c2:물,빛': '프리즘 빔', 'c2:물,암흑': '메일스트롬', 'c2:물,전기': '감전 파도', 'c2:물,흙': '퀵샌드',
  'c2:불,빛': '헬파이어 빔', 'c2:불,암흑': '항성 붕괴', 'c2:불,전기': '체인 봄버', 'c2:불,흙': '마그마 균열',
  'c2:빛,암흑': '초신성', 'c2:빛,전기': '프리즘 방전', 'c2:빛,흙': '풀구라이트',
  'c2:암흑,전기': '자기장 폭풍', 'c2:암흑,흙': '유성우', 'c2:전기,흙': '테슬라 늪',
  'c3:물,불,빛': '무지개 장마', 'c3:물,불,암흑': '종말의 먹구름', 'c3:물,불,전기': '증기폭뢰', 'c3:물,불,흙': '원소 유성우',
  'c3:물,빛,암흑': '개기일식', 'c3:물,빛,전기': '프리즘 캐스케이드', 'c3:물,빛,흙': '선인장 포탑',
  'c3:물,암흑,전기': '흑뢰 토네이도', 'c3:물,암흑,흙': '은하 소용돌이', 'c3:물,전기,흙': '감전 퀵샌드',
  'c3:불,빛,암흑': '빅뱅', 'c3:불,빛,전기': '솔라 폭주', 'c3:불,빛,흙': '천붕 운석',
  'c3:불,암흑,전기': '연쇄 폭뢰', 'c3:불,암흑,흙': '심연균열', 'c3:불,전기,흙': '화산뇌',
  'c3:빛,암흑,전기': '심연 진동', 'c3:빛,암흑,흙': '천지섬광', 'c3:빛,전기,흙': '크리스탈 뇌격', 'c3:암흑,전기,흙': '자철 다이나모',
};

/** 강화 아이템: 세기·속도·탄수는 내 무기에, 세기·크기·효과는 설치물에 (세기·크기는 벽에도) */
export type BuffType = '세기' | '속도' | '탄수' | '크기' | '효과';
export const BUFF_TYPES: BuffType[] = ['세기', '속도', '탄수', '크기', '효과'];
/** 주머니에 들어가는 것: 원소 / 나무(벽 재료) / 강화 */
export type PouchItem = ElementType | '나무' | BuffType;
export function isElementItem(i: PouchItem): i is ElementType {
  return (ALL_ELEMENTS as PouchItem[]).includes(i);
}

/** 나무 벽 */
export interface WallState {
  x: number; y: number;
  /** 벽이 놓인 방향(라디안). 0 = 가로 */
  angle: number;
  len: number;
  hp: number; maxHp: number;
  flash: number;
}

/** 전장에 깔린 설치물 */
export interface InstallState {
  x: number;
  y: number;
  elements: ElementType[];
  id: string;
  /** 남은 수명(프레임) */
  life: number;
  maxLife: number;
  /** 업그레이드 순간 연출용 */
  pulse: number;
  /** 방향을 정해서 던졌으면 그 방향(라디안). 없으면 자동 조준 */
  angle?: number;
  /** 붙은 강화 개수 */
  buffs: { dmg: number; size: number; eff: number };
  /** 크기가 바뀌어 잠깐 껐다 켜는 중 (남은 프레임) */
  restart?: number;
}

/** 처치 지점에서 나/설치물로 날아가는 원소 구슬 */
export interface FlyingElementState {
  element: PouchItem;
  sx: number; sy: number;
  /** 목적지: 설치물(참조) 또는 플레이어(null) */
  target: InstallState | null;
  /** 새 설치물을 깔 자리 (던져서 설치할 때) */
  spot?: { x: number; y: number };
  /** 던질 때 정한 방향 */
  angle?: number;
  /** 목적지가 벽일 때 */
  wall?: WallState;
  t: number;
  duration: number;
  /** 곡선 비행용 옆으로 휘는 정도 */
  bend: number;
}

/** 찍은 곳으로 날아가는 장거리 탄 */
export interface SnipeShotState {
  x: number; y: number;
  tx: number; ty: number;
  vx: number; vy: number;
  life: number;
}

export const PICKUP_RANGE = 50;
export const ELEMENT_ORB_PICKUP_RANGE = 20;
export const INVINCIBLE_FRAMES = 60;
export const WAVE_DURATION = 30 * 60; // 30 seconds at 60fps
export const AUTO_ATTACK_INTERVAL = 30;
export const PLAYER_SPEED = 3.2;
export const PLAYER_WIDTH = 22;
export const PLAYER_HEIGHT = 14;
export const ELEMENT_ORB_DROP_CHANCE = 0.3;
export const ELEMENT_ORB_LIFETIME = 30 * 60; // 30 seconds at 60fps
