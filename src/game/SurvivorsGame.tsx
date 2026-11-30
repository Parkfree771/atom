import { useEffect, useRef, useState } from 'react';
import { GameEngine } from './engine';
import { LevelEvent, LevelEventResolution, SkillId, PlayerState, ElementType, COMBO_NAMES, comboIdOf, PouchItem, isElementItem } from './types';
import { LevelUpOverlay } from './levelup/LevelUpOverlay';
import { unlockAudio, getAudioContext } from '../sound/context';
import { getHighScore } from '../storage';

// 세로 방어전: 화면 틀은 9:16 한 장. 설계 기준 폭 540 — 실제 폭에 맞춰 u 배율로 키운다.
const DESIGN_W = 540;
const ASPECT = 9 / 16;

const ELEMENT_CSS: Record<PouchItem, string> = {
  '빛': '#facc15', '암흑': '#7c3aed', '흙': '#a16207', '불': '#ef4444', '물': '#3b82f6', '전기': '#a78bfa',
  '나무': '#15803d', '세기': '#dc2626', '속도': '#0891b2', '탄수': '#475569', '크기': '#ea580c', '효과': '#c026d3',
};
/** 주머니 칸에 적는 짧은 글자 */
const ITEM_LABEL: Record<PouchItem, string> = {
  '빛': '빛', '암흑': '암흑', '흙': '흙', '불': '불', '물': '물', '전기': '전기',
  '나무': '나무', '세기': '세기', '속도': '속도', '탄수': '탄+1', '크기': '크기', '효과': '효과',
};

const SKILL_META: { id: SkillId; key: string; symbol: string; name: string; color: string }[] = [
  { id: 'water_tidal',     key: '1', symbol: '💧', name: '대해일',   color: '#2563eb' },
  { id: 'fire_inferno',    key: '2', symbol: '🔥', name: '지옥염',   color: '#dc2626' },
  { id: 'earth_quake',     key: '3', symbol: '⛰️', name: '대지진',   color: '#92400e' },
  { id: 'electric_storm',  key: '4', symbol: '⚡', name: '뇌전폭풍', color: '#7c3aed' },
  { id: 'light_judgment',  key: '5', symbol: '✨', name: '심판광',   color: '#ca8a04' },
  { id: 'dark_abyss',      key: '6', symbol: '🌑', name: '심연',     color: '#4c1d95' },
];

export default function SurvivorsGame() {
  const containerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const [pendingEvent, setPendingEvent] = useState<LevelEvent | null>(null);
  const [paused, setPaused] = useState(true);
  const [hasStarted, setHasStarted] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [size, setSize] = useState({ w: 360, h: 640 });
  const [devMode] = useState(() => new URLSearchParams(window.location.search).get('test') === '1');

  // 화면에 꽉 차는 9:16 틀 크기 계산
  useEffect(() => {
    const update = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      // 테스트 모드면 화면 왼쪽·오른쪽에 테스트 패널 자리를 남긴다
      const w = Math.floor(Math.min(vw - (devMode ? TEST_LEFT_W + TEST_PANEL_W + 24 : 0), vh * ASPECT));
      setSize({ w, h: Math.floor(w / ASPECT) });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, [devMode]);

  useEffect(() => {
    if (!containerRef.current) return;
    if (engineRef.current) return;

    // Dev mode opens a hidden test panel + cheats (skill unlock, weapon fill, boss spawn).
    // Activated by ?test=1 — kept available in production for the developer's own use.
    let engine: GameEngine;
    try {
      engine = new GameEngine({ devMode });
      engine.init(containerRef.current);
    } catch (err) {
      if (import.meta.env.DEV) console.error('[engine init failed]', err);
      setInitError('이 브라우저에서 게임을 실행할 수 없습니다 (WebGL 미지원).');
      return;
    }
    engineRef.current = engine;
    if (import.meta.env.DEV) (window as unknown as { __eng?: GameEngine }).__eng = engine;
    engine.onLevelEvent = (event) => setPendingEvent(event);
    engine.onUserPauseChange = (p) => setPaused(p);
    // Start paused — the start screen overlay will resume the game on first click.
    engine.setUserPaused(true);

    // Unlock Web Audio on first user gesture (autoplay policy)
    const unlock = () => {
      void unlockAudio();
      window.removeEventListener('keydown', unlock);
      window.removeEventListener('pointerdown', unlock);
    };
    window.addEventListener('keydown', unlock);
    window.addEventListener('pointerdown', unlock);

    // Esc key — toggle user pause (ignored during level-up, since `state.paused` already freezes the loop)
    const onPauseKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const eng = engineRef.current;
        if (!eng || eng.state.gameOver || eng.state.pendingLevelEvent) return;
        eng.setUserPaused(!eng.isUserPaused());
      }
    };
    window.addEventListener('keydown', onPauseKey);

    // Tab/window focus loss — pause game and suspend audio. Don't auto-resume on focus
    // (player must press Esc) so the game never starts moving while the player isn't watching.
    const onBlur = () => {
      const eng = engineRef.current;
      if (eng && !eng.state.gameOver && !eng.state.pendingLevelEvent) {
        eng.setUserPaused(true);
      }
      try { void getAudioContext().suspend(); } catch { /* not yet created */ }
    };
    const onFocus = () => {
      try { void getAudioContext().resume(); } catch { /* not yet created */ }
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);

    // HUD refresh — ~30Hz
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      if (t - last > 33) { setTick((v) => v + 1); last = t; }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', unlock);
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', onPauseKey);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  function handleResolve(resolution: LevelEventResolution) {
    engineRef.current?.resolveLevelEvent(resolution);
    setPendingEvent(null);
  }

  const eng = engineRef.current;
  const player = eng?.state.player ?? null;
  const frameCount = eng?.state.frameCount ?? 0;
  const wave = eng?.state.wave ?? 1;
  void tick;

  const mins = Math.floor(frameCount / 60 / 60);
  const secs = Math.floor(frameCount / 60) % 60;
  const timeStr = `${mins}:${secs.toString().padStart(2, '0')}`;
  const u = size.w / DESIGN_W;
  const playing = hasStarted && !initError && !(eng?.state.gameOver ?? false);

  return (
    <div style={{
      width: '100%',
      height: '100dvh',
      display: 'flex',
      justifyContent: 'center',
      alignItems: 'center',
      background: '#0F172A',
      fontFamily: 'Inter, "Segoe UI", system-ui, sans-serif',
      overflow: 'hidden',
    }}>
      {devMode && eng && <WeaponTester eng={eng} />}
      <div
        ref={containerRef}
        style={{
          width: size.w,
          height: size.h,
          position: 'relative',
          overflow: 'hidden',
          background: '#FAFBFC',
          flexShrink: 0,
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
      >
        {playing && player && eng && (
          <Hud
            u={u}
            player={player}
            wave={wave}
            timeStr={timeStr}
            zoomedOut={eng.isZoomedOut()}
            snipeCharges={eng.snipeCharges}
            slotPulse={eng.slotPulse}
            pouch={eng.pouch}
            buffs={eng.playerBuffs}
            selected={eng.selected}
            notice={eng.notice}
            onSelect={(i) => eng.selectPouch(i)}
            onEquip={() => eng.equipSelected()}
            onZoom={() => eng.toggleZoom()}
            onFire={(id) => eng.fireSkill(id)}
            onPause={() => eng.setUserPaused(true)}
          />
        )}
        <LevelUpOverlay event={pendingEvent} onResolve={handleResolve} />
        {!hasStarted && !initError && (
          <StartOverlay
            onStart={() => {
              setHasStarted(true);
              engineRef.current?.setUserPaused(false);
            }}
          />
        )}
        {hasStarted && paused && !pendingEvent && (
          <PauseOverlay onResume={() => engineRef.current?.setUserPaused(false)} />
        )}
        {initError && <InitErrorOverlay message={initError} />}
      </div>
      {devMode && eng && <TestPanel eng={eng} />}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════
//  테스트 패널 (?test=1) — 데스크톱 전용. 왼쪽: 무기·조합 / 오른쪽: 적·성능·설정
// ═══════════════════════════════════════════════════════════
const TEST_PANEL_W = 236;
const TEST_LEFT_W = 330;
const TEST_ELEMENTS: ElementType[] = ['물', '불', '전기', '빛', '흙', '암흑'];
const TEST_ITEMS: PouchItem[] = ['나무', '세기', '속도', '탄수', '크기', '효과'];

function TestPanel({ eng }: { eng: GameEngine }) {
  const btn = (extra?: React.CSSProperties): React.CSSProperties => ({
    padding: '8px 6px', fontSize: 12, fontWeight: 800, borderRadius: 8, cursor: 'pointer',
    border: '1px solid #475569', background: '#1E293B', color: '#F1F5F9', ...extra,
  });
  const toggle = (on: boolean): React.CSSProperties => btn({
    background: on ? '#16A34A' : '#1E293B', borderColor: on ? '#22C55E' : '#475569', textAlign: 'left',
  });
  const title: React.CSSProperties = { fontSize: 11, fontWeight: 800, color: '#94A3B8', letterSpacing: 1, marginTop: 6 };
  const grid2: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 };
  return (
    <aside style={{
      width: TEST_PANEL_W, marginLeft: 12, alignSelf: 'stretch', overflowY: 'auto', boxSizing: 'border-box',
      padding: 10, display: 'flex', flexDirection: 'column', gap: 6,
      background: '#0B1220', borderLeft: '1px solid #334155', color: '#F1F5F9',
    }}>
      <div style={{ fontSize: 14, fontWeight: 900 }}>테스트</div>

      <div style={title}>배경</div>
      <div style={grid2}>
        {[false, true].map((dark) => (
          <button key={String(dark)} type="button" aria-pressed={eng.isDarkGround() === dark}
            style={toggle(eng.isDarkGround() === dark)} onClick={() => eng.devSetDarkGround(dark)}>
            {dark ? '어둡게' : '밝게 (게임)'}
          </button>
        ))}
      </div>

      <div style={title}>주머니에 원소 넣기</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
        {TEST_ELEMENTS.map((el) => (
          <button key={el} type="button" onClick={() => eng.devAddElement(el)}
            style={btn({ background: ELEMENT_CSS[el], borderColor: '#0F172A', textShadow: '0 1px 2px rgba(0,0,0,0.7)' })}>
            {el}
          </button>
        ))}
      </div>

      <div style={title}>주머니에 나무·강화 넣기</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
        {TEST_ITEMS.map((it) => (
          <button key={it} type="button" onClick={() => eng.devAddElement(it)}
            style={btn({ background: ELEMENT_CSS[it], borderColor: '#0F172A', textShadow: '0 1px 2px rgba(0,0,0,0.7)' })}>
            {ITEM_LABEL[it]}
          </button>
        ))}
      </div>

      <div style={title}>비우기</div>
      <div style={grid2}>
        <button type="button" style={btn()} onClick={() => eng.devClearPouch()}>주머니</button>
        <button type="button" style={btn()} onClick={() => eng.devClearSlots()}>무기 3개·강화</button>
      </div>
      <button type="button" style={btn()} onClick={() => eng.devClearInstalls()}>설치물·벽 전부 지우기</button>

      <div style={title}>적</div>
      <div style={grid2}>
        <button type="button" style={btn()} onClick={() => eng.devSpawnPack()}>무리 소환</button>
        <button type="button" style={btn()} onClick={() => eng.devKillAllEnemies()}>전부 지우기</button>
        <button type="button" style={btn()} onClick={() => eng.devSpawnNextBoss()}>보스 소환</button>
        <button type="button" style={btn()} onClick={() => eng.devKillAllBosses()}>보스 잡기</button>
      </div>

      <div style={title}>성능 테스트</div>
      <PerfReadout eng={eng} />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
        {[500, 1000, 2000].map((n) => (
          <button key={n} type="button" style={btn()} onClick={() => eng.devStress(n)}>+{n}</button>
        ))}
      </div>
      <button type="button" style={btn()} onClick={() => eng.devStressWalls()}>코어 앞 병목 벽</button>

      <div style={title}>켜고 끄기</div>
      <button type="button" aria-pressed={eng.devSpawning} style={toggle(eng.devSpawning)}
        onClick={() => { eng.devSpawning = !eng.devSpawning; }}>
        {eng.devSpawning ? '● 적이 계속 나옴' : '○ 적 안 나옴'}
      </button>
      <button type="button" aria-pressed={eng.devCollect} style={toggle(eng.devCollect)}
        onClick={() => { eng.devCollect = !eng.devCollect; }}>
        {eng.devCollect ? '● 잡으면 원소 얻음' : '○ 잡아도 원소 안 얻음'}
      </button>
      <button type="button" aria-pressed={eng.devInvincible} style={toggle(eng.devInvincible)}
        onClick={() => { eng.devInvincible = !eng.devInvincible; }}>
        {eng.devInvincible ? '● 체력 안 깎임' : '○ 체력 깎임'}
      </button>

      <div style={title}>기타</div>
      <div style={grid2}>
        <button type="button" style={btn()} onClick={() => eng.devLevelUp()}>레벨업</button>
        <button type="button" style={btn()} onClick={() => eng.toggleZoom()}>확대/축소</button>
      </div>
      <div style={{ fontSize: 11, color: '#64748B', lineHeight: 1.5, marginTop: 4 }}>
        필살기 6개는 처음부터 열려 있어요 (1~6 키).
      </div>
    </aside>
  );
}

/** 효과 ID → 그 효과를 내는 원소 묶음 (궁극은 같은 원소 3개) */
function comboElements(id: string): ElementType[] {
  const [kind, rest] = id.split(':');
  const els = rest.split(',') as ElementType[];
  return kind === 'ult' ? [els[0], els[0], els[0]] : els;
}
const COMBO_GROUPS: { label: string; ids: string[] }[] = [
  { label: '단일', prefix: 's1:' },
  { label: '2원소', prefix: 'c2:' },
  { label: '3원소', prefix: 'c3:' },
  { label: '궁극 (같은 원소 3개)', prefix: 'ult:' },
].map(({ label, prefix }) => ({ label, ids: Object.keys(COMBO_NAMES).filter((id) => id.startsWith(prefix)) }));

type ComboKind = '장판' | '발사' | '방향';
/** 조합별 공격 방식 — 장판: 자리 주변 범위 / 발사: 적에게 날아감 / 방향: 한쪽으로 쏘는 콘·빔 */
const COMBO_KIND: Record<string, ComboKind> = {
  // 장판
  's1:물': '장판', 's1:흙': '장판', 's1:암흑': '장판', 'ult:물': '장판',
  'ult:암흑': '장판', 'ult:흙': '장판', 'c2:물,불': '장판', 'c2:물,암흑': '장판',
  'c2:물,전기': '장판', 'c2:물,흙': '장판', 'c2:불,암흑': '장판', 'c2:불,흙': '장판',
  'c2:빛,암흑': '장판', 'c2:암흑,전기': '장판', 'c2:암흑,흙': '장판', 'c2:전기,흙': '장판',
  'c3:물,불,암흑': '장판', 'c3:물,불,전기': '장판', 'c3:물,불,흙': '장판', 'c3:물,빛,암흑': '장판',
  'c3:물,암흑,전기': '장판', 'c3:물,암흑,흙': '장판', 'c3:물,전기,흙': '장판', 'c3:불,빛,암흑': '장판',
  'c3:불,빛,흙': '장판', 'c3:불,암흑,흙': '장판', 'c3:불,전기,흙': '장판', 'c3:빛,암흑,흙': '장판',
  'c3:암흑,전기,흙': '장판',
  // 발사
  's1:전기': '발사', 'ult:불': '발사', 'ult:빛': '발사', 'ult:전기': '발사',
  'c2:불,전기': '발사', 'c2:빛,전기': '발사', 'c3:물,불,빛': '발사', 'c3:물,빛,전기': '발사',
  'c3:물,빛,흙': '발사', 'c3:불,빛,전기': '발사', 'c3:불,암흑,전기': '발사', 'c3:빛,암흑,전기': '발사',
  'c3:빛,전기,흙': '발사',
  // 방향
  's1:불': '방향', 's1:빛': '방향', 'c2:물,빛': '방향', 'c2:불,빛': '방향',
  'c2:빛,흙': '방향',
};
const KIND_STYLE: Record<ComboKind, { bg: string; fg: string }> = {
  '장판': { bg: '#065F46', fg: '#A7F3D0' },
  '발사': { bg: '#7C2D12', fg: '#FED7AA' },
  '방향': { bg: '#1E3A8A', fg: '#BFDBFE' },
};
type TestTarget = 0 | 1 | 2 | 'install';

/** 왼쪽 테스트 패널: 무기 3개 × 3칸 직접 편집 + 조합 47개를 무기/설치물로 바로 켜고 끄기 */
function WeaponTester({ eng }: { eng: GameEngine }) {
  const [target, setTarget] = useState<TestTarget>(0);
  const [kindFilter, setKindFilter] = useState<ComboKind | null>(null);
  const weapons = eng.state.player.weaponSlots;
  const sub: React.CSSProperties = { fontSize: 11, fontWeight: 800, color: '#94A3B8', letterSpacing: 1, marginTop: 8 };
  const chip = (on: boolean): React.CSSProperties => ({
    padding: '7px 6px', fontSize: 12, fontWeight: 800, borderRadius: 7, cursor: 'pointer', textAlign: 'left',
    border: `1px solid ${on ? '#22C55E' : '#334155'}`, background: on ? '#14532D' : '#1E293B',
    color: '#F1F5F9', display: 'flex', alignItems: 'center', gap: 5, minWidth: 0,
  });
  const dots = (els: ElementType[]) => (
    <span style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
      {els.map((el, i) => (
        <span key={i} style={{ width: 9, height: 9, borderRadius: 5, background: ELEMENT_CSS[el], border: '1px solid #0F172A' }} />
      ))}
    </span>
  );
  const kindTag = (k: ComboKind | undefined) => k && (
    <span style={{
      marginLeft: 'auto', flexShrink: 0, fontSize: 10, fontWeight: 900, padding: '1px 5px', borderRadius: 5,
      background: KIND_STYLE[k].bg, color: KIND_STYLE[k].fg,
    }}>{k}</span>
  );
  const isOn = (id: string) => (target === 'install' ? eng.devHasInstall(id) : eng.devWeaponComboId(target) === id);
  const pick = (id: string) => {
    const els = comboElements(id);
    if (target === 'install') { eng.devToggleInstall(els); return; }
    eng.devSetWeapon(target, isOn(id) ? [] : els);
  };
  return (
    <aside style={{
      width: TEST_LEFT_W, marginRight: 12, alignSelf: 'stretch', overflowY: 'auto', boxSizing: 'border-box',
      padding: 10, display: 'flex', flexDirection: 'column', gap: 4,
      background: '#0B1220', borderRight: '1px solid #334155', color: '#F1F5F9',
    }}>
      <div style={{ fontSize: 14, fontWeight: 900 }}>무기 · 조합</div>

      <div style={sub}>내 무기 3개 (원소 9칸)</div>
      {weapons.map((w, wi) => {
        const id = eng.devWeaponComboId(wi);
        return (
          <div key={wi} style={{ display: 'grid', gridTemplateColumns: '22px 1fr 1fr 1fr auto', gap: 4, alignItems: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 900, color: '#94A3B8' }}>{wi + 1}</span>
            {w.elements.map((el, i) => (
              <select key={i} value={el ?? ''} aria-label={`무기 ${wi + 1} ${i + 1}칸`}
                onChange={(ev) => {
                  const next = [...w.elements];
                  next[i] = (ev.target.value || null) as ElementType | null;
                  eng.devSetWeapon(wi, next);
                }}
                style={{
                  fontSize: 12, fontWeight: 800, padding: '5px 2px', borderRadius: 7, border: '1px solid #475569',
                  background: el ? ELEMENT_CSS[el] : '#1E293B', color: '#F1F5F9', minWidth: 0,
                }}>
                <option value="">—</option>
                {TEST_ELEMENTS.map((e) => <option key={e} value={e}>{e}</option>)}
              </select>
            ))}
            <button type="button" onClick={() => eng.devSetWeapon(wi, [])} style={{ ...chip(false), padding: '5px 7px' }}>비우기</button>
            {id && (
              <div style={{ gridColumn: '2 / -1', fontSize: 11, color: '#CBD5E1', display: 'flex', gap: 6, alignItems: 'center' }}>
                {COMBO_NAMES[id]} {kindTag(COMBO_KIND[id])}
              </div>
            )}
          </div>
        );
      })}

      <div style={sub}>무기 강화 (무기 3개 공통)</div>
      {([
        ['dmg', '세기', '데미지'],
        ['spd', '속도', '발사 조합 연사'],
        ['multi', '탄수', '발사 조합 발수'],
        ['size', '크기', '장판 조합 범위'],
      ] as const).map(([key, label, desc]) => {
        const n = eng.playerBuffs[key];
        return (
          <div key={key} style={{ display: 'grid', gridTemplateColumns: '40px 1fr 30px 30px 30px', gap: 4, alignItems: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 900, color: ELEMENT_CSS[label] }}>{label}</span>
            <span style={{ fontSize: 10, color: '#64748B' }}>{desc}</span>
            <button type="button" aria-label={`${label} 빼기`} style={{ ...chip(false), justifyContent: 'center', padding: '4px 0' }}
              onClick={() => eng.devSetPlayerBuff(key, n - 1)}>−</button>
            <span style={{ textAlign: 'center', fontSize: 13, fontWeight: 900 }}>{n}</span>
            <button type="button" aria-label={`${label} 더하기`} style={{ ...chip(false), justifyContent: 'center', padding: '4px 0' }}
              onClick={() => eng.devSetPlayerBuff(key, n + 1)}>+</button>
          </div>
        );
      })}

      <div style={sub}>조합 47개 · 누르면 켜기/끄기</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
        {([0, 1, 2, 'install'] as const).map((t) => (
          <button key={t} type="button" aria-pressed={target === t} onClick={() => setTarget(t)}
            style={{ ...chip(target === t), justifyContent: 'center' }}>
            {t === 'install' ? '설치물' : `무기 ${t + 1}`}
          </button>
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
        {([null, '장판', '발사', '방향'] as const).map((k) => (
          <button key={k ?? 'all'} type="button" aria-pressed={kindFilter === k} onClick={() => setKindFilter(k)}
            style={{ ...chip(kindFilter === k), justifyContent: 'center', fontSize: 11 }}>
            {k ?? '전체'}
          </button>
        ))}
      </div>
      {COMBO_GROUPS.map((g) => {
        const ids = g.ids.filter((id) => !kindFilter || COMBO_KIND[id] === kindFilter);
        if (ids.length === 0) return null;
        return (
          <div key={g.label}>
            <div style={{ fontSize: 10, color: '#64748B', margin: '6px 0 3px' }}>{g.label} ({ids.length})</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
              {ids.map((id) => (
                <button key={id} type="button" aria-pressed={isOn(id)} title={id} onClick={() => pick(id)} style={chip(isOn(id))}>
                  {dots(comboElements(id))}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{COMBO_NAMES[id]}</span>
                  {kindTag(COMBO_KIND[id])}
                </button>
              ))}
            </div>
          </div>
        );
      })}
      <div style={{ fontSize: 10, color: '#64748B', lineHeight: 1.5, marginTop: 4 }}>
        같은 조합은 효과가 하나뿐이라 무기·설치물에 동시에 켜지지 않아요.
        설치물은 코어 위에 최대 5개, 더 깔면 가장 오래된 것부터 빠져요.
      </div>
    </aside>
  );
}

/** 최근 2초 성능 요약. 빨강 = 60fps 예산(16.7ms) 초과 */
function PerfReadout({ eng }: { eng: GameEngine }) {
  const p = eng.devPerf();
  const warn = (bad: boolean): React.CSSProperties => ({ color: bad ? '#F87171' : '#F1F5F9', fontWeight: 800 });
  const row = (label: string, value: string, bad = false) => (
    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
      <span style={{ color: '#94A3B8' }}>{label}</span><span style={warn(bad)}>{value}</span>
    </div>
  );
  return (
    <div style={{
      fontSize: 11, lineHeight: 1.6, padding: '6px 8px', borderRadius: 8,
      background: '#020617', border: '1px solid #334155', fontVariantNumeric: 'tabular-nums',
    }}>
      {row('적', `${p.enemies} / 풀 ${p.pool}`)}
      {row('FPS', p.fps.toFixed(0), p.fps < 55)}
      {row('최악 프레임', `${p.worstFrame.toFixed(1)}ms`, p.worstFrame > 20)}
      {row('끊긴 프레임', `${p.slowFrames} / ${p.frames}`, p.slowFrames > 0)}
      {row('게임 계산', `${p.logic.toFixed(1)} (최대 ${p.logicMax.toFixed(1)})`, p.logic > 8)}
      {row('그리기 준비', p.prep.toFixed(1), p.prep > 4)}
      {row('Pixi 그리기', `${p.draw.toFixed(1)} (최대 ${p.drawMax.toFixed(1)})`, p.draw > 6)}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════
//  HUD (캔버스 위에 얹는 표시/버튼) — 설계 폭 540 기준, u 배율
// ═══════════════════════════════════════════════════════════
function Hud({ u, player, wave, timeStr, zoomedOut, snipeCharges, slotPulse, pouch, buffs, selected, notice, onZoom, onFire, onPause, onSelect, onEquip }: {
  u: number;
  player: PlayerState;
  wave: number;
  timeStr: string;
  zoomedOut: boolean;
  snipeCharges: number;
  slotPulse: number;
  pouch: PouchItem[];
  buffs: { dmg: number; spd: number; multi: number; size: number };
  selected: number | null;
  notice: string;
  onZoom: () => void;
  onFire: (id: SkillId) => void;
  onPause: () => void;
  onSelect: (i: number) => void;
  onEquip: () => void;
}) {
  const hpRatio = Math.max(0, player.hp / player.maxHp);
  const xpRatio = Math.min(1, player.xp / player.xpToNext);
  const hpColor = hpRatio > 0.5 ? '#22c55e' : hpRatio > 0.25 ? '#f59e0b' : '#ef4444';
  const elements = player.weaponSlots[0].elements;
  const filled = elements.filter((e): e is ElementType => e !== null);
  const weaponName = filled.length > 0 ? (COMBO_NAMES[comboIdOf(filled) ?? ''] ?? '') : '기본탄';
  const unlockedSkills = SKILL_META.filter((m) => player.skills[m.id].unlocked);
  const readyCount = unlockedSkills.filter((m) => player.skills[m.id].cooldown <= 0).length;
  const [skillsOpen, setSkillsOpen] = useState(false);
  const picking = selected !== null && pouch[selected] !== undefined;
  const pickedEl = picking ? pouch[selected as number] : null;
  // 고른 것에 따라: 무기칸에 넣으면 뭐가 되는지 + 아래 안내 두 줄
  let equipPreview = '';
  let canEquipKind = false;
  let hint1 = '원소를 눌러서', hint2 = '고르세요';
  if (pickedEl) {
    if (isElementItem(pickedEl)) {
      const next = elements.includes(null) ? [...filled, pickedEl] : [filled[1], filled[2], pickedEl];
      equipPreview = `내 무기에 넣기 → ${COMBO_NAMES[comboIdOf(next) ?? ''] ?? ''}`;
      canEquipKind = true;
      hint1 = '전장 누르면 설치 (끌면 방향)'; hint2 = '무기칸 누르면 장착';
    } else if (pickedEl === '나무') {
      hint1 = '전장 누르면 벽 (끌면 방향)'; hint2 = '있는 벽에 던지면 길어짐';
    } else if (pickedEl === '속도' || pickedEl === '탄수') {
      equipPreview = `내 무기 강화: ${pickedEl === '탄수' ? '탄 +1발' : '더 빨리 쏨'}`;
      canEquipKind = true;
      hint1 = '무기칸을 누르면'; hint2 = '내 무기가 강화돼요';
    } else if (pickedEl === '세기') {
      equipPreview = '내 무기 강화: 더 세게';
      canEquipKind = true;
      hint1 = '설치물·벽에 던지거나'; hint2 = '무기칸을 누르세요';
    } else {
      hint1 = pickedEl === '크기' ? '장판 설치물·벽에 던지면' : '설치물에 던지면';
      hint2 = pickedEl === '크기' ? '더 넓어져요' : '더 세게 끌고 늦춰요';
    }
  }
  const buffText = [buffs.dmg ? `세기${buffs.dmg}` : '', buffs.spd ? `속도${buffs.spd}` : '', buffs.multi ? `탄+${buffs.multi}` : '', buffs.size ? `크기${buffs.size}` : ''].filter(Boolean).join(' ');
  // 버튼을 누를 때 캔버스로 입력이 새지 않게 막는다 (톡=쏘기 방지)
  const stop = (e: React.PointerEvent) => e.stopPropagation();
  const panel: React.CSSProperties = {
    background: 'rgba(255,255,255,0.94)',
    border: `${1.5 * u}px solid #0F172A`,
    borderRadius: 12 * u,
    boxShadow: `0 ${2 * u}px ${8 * u}px rgba(15,23,42,0.18)`,
  };
  const POUCH_H = 64;   // 주머니 줄 높이
  const ROW2 = POUCH_H + 22; // 그 윗줄(무기칸·버튼) 바닥 위치

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 20, color: '#0F172A' }}>
      {/* ── 위: 체력 / 웨이브 / 시간 ── */}
      <div style={{ position: 'absolute', left: 12 * u, right: 12 * u, top: 10 * u, display: 'flex', gap: 8 * u, alignItems: 'stretch' }}>
        <div style={{ ...panel, flex: 1, padding: `${7 * u}px ${10 * u}px` }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 * u, fontWeight: 800, marginBottom: 4 * u }}>
            <span>핵 체력</span>
            <span>{Math.ceil(player.hp)} / {player.maxHp}</span>
          </div>
          <div style={{ height: 10 * u, background: '#E2E8F0', borderRadius: 5 * u, overflow: 'hidden' }}>
            <div style={{ width: `${hpRatio * 100}%`, height: '100%', background: hpColor, transition: 'width 0.15s' }} />
          </div>
          <div style={{ height: 4 * u, background: '#E2E8F0', borderRadius: 2 * u, overflow: 'hidden', marginTop: 4 * u }}>
            <div style={{ width: `${xpRatio * 100}%`, height: '100%', background: '#06b6d4' }} />
          </div>
        </div>
        <div style={{ ...panel, padding: `${6 * u}px ${12 * u}px`, textAlign: 'center', minWidth: 92 * u }}>
          <div style={{ fontSize: 17 * u, fontWeight: 900, lineHeight: 1.1 }}>웨이브 {wave}</div>
          <div style={{ fontSize: 11 * u, fontWeight: 700, color: '#475569', marginTop: 2 * u }}>
            {timeStr} · Lv {player.level}
          </div>
          <div style={{ fontSize: 11 * u, fontWeight: 700, color: '#B45309' }}>{player.score.toLocaleString()}점</div>
        </div>
        <button
          type="button"
          aria-label="일시정지"
          onPointerDown={stop}
          onClick={onPause}
          style={{ ...panel, pointerEvents: 'auto', width: 40 * u, fontSize: 16 * u, fontWeight: 900, cursor: 'pointer', color: '#0F172A', padding: 0 }}
        >
          Ⅱ
        </button>
      </div>

      {/* ── 안내 문구 (안 될 때 이유) ── */}
      {notice && (
        <div style={{
          position: 'absolute', left: '50%', top: 96 * u, transform: 'translateX(-50%)',
          background: '#0F172A', color: '#FFFFFF', borderRadius: 10 * u,
          padding: `${7 * u}px ${14 * u}px`, fontSize: 13 * u, fontWeight: 800, whiteSpace: 'nowrap',
        }}>
          {notice}
        </div>
      )}

      {/* ── 둘째 줄 왼쪽: 필살기 — 평소엔 버튼 하나, 누르면 위로 한 줄로 펼쳐진다 ── */}
      {unlockedSkills.length > 0 && (
        <div style={{
          position: 'absolute', left: 12 * u, bottom: ROW2 * u,
          display: 'flex', flexDirection: 'column-reverse', alignItems: 'flex-start', gap: 6 * u,
        }}>
          <button
            type="button"
            aria-label={skillsOpen ? '필살기 접기' : '필살기 펼치기'}
            aria-expanded={skillsOpen}
            onPointerDown={stop}
            onClick={() => setSkillsOpen((v) => !v)}
            style={{
              ...panel,
              pointerEvents: 'auto',
              position: 'relative',
              width: 54 * u, height: 54 * u, borderRadius: '50%', padding: 0,
              background: skillsOpen ? '#0F172A' : 'rgba(255,255,255,0.95)',
              color: skillsOpen ? '#FFFFFF' : '#0F172A',
              cursor: 'pointer',
              display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
              fontWeight: 900, lineHeight: 1.15,
            }}
          >
            <span style={{ fontSize: 18 * u }}>{skillsOpen ? '✕' : '★'}</span>
            <span style={{ fontSize: 10 * u }}>필살기</span>
            {!skillsOpen && readyCount > 0 && (
              <span style={{
                position: 'absolute', top: -4 * u, right: -4 * u,
                minWidth: 20 * u, height: 20 * u, borderRadius: 10 * u,
                background: '#DC2626', color: '#FFFFFF', fontSize: 12 * u, fontWeight: 900,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                border: `${1.5 * u}px solid #FFFFFF`, boxSizing: 'border-box',
              }}>
                {readyCount}
              </span>
            )}
          </button>
          {skillsOpen && unlockedSkills.map((meta) => {
            const skill = player.skills[meta.id];
            const cooling = skill.cooldown > 0;
            return (
              <button
                key={meta.id}
                type="button"
                aria-label={`${meta.name} (${meta.key}번 키)`}
                disabled={cooling}
                onPointerDown={stop}
                onClick={() => onFire(meta.id)}
                style={{
                  ...panel,
                  pointerEvents: 'auto',
                  display: 'flex', alignItems: 'center', gap: 6 * u,
                  height: 44 * u, padding: `0 ${10 * u}px 0 ${8 * u}px`,
                  borderColor: cooling ? '#94A3B8' : meta.color,
                  borderWidth: 2 * u,
                  opacity: cooling ? 0.65 : 1,
                  cursor: cooling ? 'default' : 'pointer',
                  font: 'inherit', color: '#0F172A', whiteSpace: 'nowrap',
                }}
              >
                <span style={{ fontSize: 20 * u }}>{meta.symbol}</span>
                <span style={{ fontSize: 12 * u, fontWeight: 900 }}>
                  {cooling ? `${Math.ceil(skill.cooldown / 60)}초` : meta.name}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* ── 둘째 줄 가운데: 내 무기 (원소칸 3개). 원소를 고른 뒤 누르면 장착 ── */}
      <button
        type="button"
        aria-label={picking ? '고른 원소를 내 무기에 넣기' : `내 무기: ${weaponName}`}
        onPointerDown={stop}
        onClick={onEquip}
        style={{
          ...panel,
          pointerEvents: 'auto',
          position: 'absolute', left: '50%', bottom: ROW2 * u, transform: 'translateX(-50%)',
          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5 * u,
          padding: `${6 * u}px ${12 * u}px ${8 * u}px`,
          cursor: canEquipKind ? 'pointer' : 'default',
          borderColor: canEquipKind ? ELEMENT_CSS[pickedEl as PouchItem] : '#0F172A',
          borderWidth: (canEquipKind ? 3 : 1.5) * u,
          font: 'inherit', color: 'inherit',
        }}
      >
        <div style={{ fontSize: 12 * u, fontWeight: 900, whiteSpace: 'nowrap' }}>
          {canEquipKind ? equipPreview : `내 무기 · ${weaponName}`}
        </div>
        {buffText && (
          <div style={{ fontSize: 10 * u, fontWeight: 800, color: '#B45309', whiteSpace: 'nowrap', marginTop: -3 * u }}>
            강화 {buffText}
          </div>
        )}
        <div style={{ display: 'flex', gap: 7 * u }}>
          {elements.map((el, i) => (
            <ElementDot key={i} u={u} el={el} size={32} />
          ))}
        </div>
      </button>

      {/* ── 둘째 줄 오른쪽: 장거리 탄 남은 수 + 확대/축소 ── */}
      <div style={{ position: 'absolute', right: 12 * u, bottom: ROW2 * u, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5 * u }}>
        <div style={{ ...panel, display: 'flex', gap: 4 * u, padding: `${5 * u}px ${8 * u}px` }} aria-label={`장거리 탄 ${snipeCharges}발`}>
          {[0, 1, 2].map((i) => (
            <div key={i} style={{
              width: 10 * u, height: 10 * u, borderRadius: '50%',
              background: i < snipeCharges ? '#0F172A' : '#CBD5E1',
            }} />
          ))}
        </div>
        <button
          type="button"
          aria-label={zoomedOut ? '가까이 보기' : '멀리 보기'}
          onPointerDown={stop}
          onClick={onZoom}
          style={{
            ...panel,
            pointerEvents: 'auto',
            width: 66 * u, height: 66 * u, borderRadius: '50%', padding: 0,
            background: zoomedOut ? '#0F172A' : 'rgba(255,255,255,0.95)',
            color: zoomedOut ? '#FFFFFF' : '#0F172A',
            cursor: 'pointer',
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            fontWeight: 900, lineHeight: 1.15,
          }}
        >
          <span style={{ fontSize: 22 * u }}>{zoomedOut ? '＋' : '－'}</span>
          <span style={{ fontSize: 11 * u }}>{zoomedOut ? '가까이' : '멀리'}</span>
        </button>
      </div>

      {/* ── 맨 아래: 주머니 (잡은 원소). 눌러서 고른 뒤 → 무기칸 또는 전장을 누른다 ── */}
      <div
        onPointerDown={stop}
        style={{
          ...panel,
          pointerEvents: 'auto',
          position: 'absolute', left: 12 * u, right: 12 * u, bottom: 10 * u, height: POUCH_H * u,
          display: 'flex', alignItems: 'center', gap: 8 * u, padding: `0 ${10 * u}px`,
          boxSizing: 'border-box',
          transform: `scale(${1 + (slotPulse / 30) * 0.03})`,
        }}
      >
        <div style={{ fontSize: 11 * u, fontWeight: 900, color: '#475569', width: 40 * u, lineHeight: 1.2 }}>
          주머니<br />{pouch.length}/5
        </div>
        <div style={{ display: 'flex', gap: 8 * u, flex: 1 }}>
          {[0, 1, 2, 3, 4].map((i) => {
            const el = pouch[i] ?? null;
            const isSel = selected === i && el !== null;
            return (
              <button
                key={i}
                type="button"
                disabled={!el}
                aria-label={el ? `${el} ${isSel ? '고름' : '고르기'}` : '빈 칸'}
                aria-pressed={isSel}
                onClick={() => onSelect(i)}
                style={{
                  background: 'none', border: 'none', padding: 0, margin: 0,
                  cursor: el ? 'pointer' : 'default',
                  transform: isSel ? `translateY(${-8 * u}px) scale(1.2)` : 'none',
                  transition: 'transform 0.08s',
                }}
              >
                <ElementDot u={u} el={el} size={44} ring={isSel} />
              </button>
            );
          })}
        </div>
        <div style={{ fontSize: 11 * u, fontWeight: 800, color: picking ? '#0F172A' : '#94A3B8', width: 140 * u, lineHeight: 1.3, textAlign: 'right' }}>
          {hint1}<br />{hint2}
        </div>
      </div>
    </div>
  );
}

function ElementDot({ u, el, size, ring }: { u: number; el: PouchItem | null; size: number; ring?: boolean }) {
  // 원소는 동그라미, 나무·강화는 네모로 구분
  const round = !el || isElementItem(el);
  return (
    <div style={{
      width: size * u, height: size * u, borderRadius: round ? '50%' : size * 0.24 * u,
      background: el ? ELEMENT_CSS[el] : '#F1F5F9',
      border: `${2.5 * u}px solid ${el ? '#0F172A' : '#CBD5E1'}`,
      boxShadow: ring ? `0 0 0 ${3 * u}px #FFFFFF, 0 0 0 ${6 * u}px #0F172A` : 'none',
      boxSizing: 'border-box',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: size * 0.32 * u, fontWeight: 900, color: '#FFFFFF',
      textShadow: '0 1px 2px rgba(0,0,0,0.65)',
    }}>
      {el ? ITEM_LABEL[el] : ''}
    </div>
  );
}

function StartOverlay({ onStart }: { onStart: () => void }) {
  const [highScore] = useState(() => getHighScore());

  return (
    <div style={{
      position: 'absolute',
      inset: 0,
      background: 'linear-gradient(180deg, #0F172A 0%, #1E293B 100%)',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 18,
      padding: 24,
      textAlign: 'center',
      zIndex: 60,
    }}>
      <div style={{ fontSize: 56 }}>⚛</div>
      <div style={{
        fontSize: 38,
        fontWeight: 800,
        color: '#FFFFFF',
        letterSpacing: 6,
      }}>
        ATOM
      </div>
      <div style={{
        fontSize: 13,
        color: '#94A3B8',
        letterSpacing: 2,
        marginTop: -8,
      }}>
        ELEMENT DEFENSE
      </div>
      <div style={{
        fontSize: 12,
        color: '#CBD5E1',
        maxWidth: 380,
        lineHeight: 1.6,
        marginTop: 16,
      }}>
        위에서 몰려오는 적으로부터 아래의 핵을 지키세요.<br /><br />
        <b>끌기</b> 이동 · <b>톡</b> 그 자리로 장거리 탄<br />
        <b>멀리 버튼</b>(스페이스) 전장 전체 보기<br /><br />
        원소 적을 잡으면 원소가 <b>주머니</b>로 들어옵니다.<br />
        원소를 고른 뒤 <b>전장을 누르면 설치</b>,<br />
        <b>무기칸을 누르면 장착</b>.<br />
        설치물에 다른 원소를 던지면 합쳐져서 더 세집니다.<br />
        <b>나무</b>는 벽, 네모난 <b>강화</b>는 설치물·벽·내 무기를 키웁니다.
      </div>
      {highScore > 0 && (
        <div style={{
          fontSize: 12,
          color: '#FBBF24',
          letterSpacing: 1,
          marginTop: 4,
        }}>
          최고 점수: {highScore.toLocaleString()}
        </div>
      )}
      <button
        onClick={onStart}
        style={{
          marginTop: 12,
          padding: '12px 36px',
          fontSize: 16,
          fontWeight: 800,
          color: '#0F172A',
          background: '#FFFFFF',
          border: 'none',
          borderRadius: 10,
          cursor: 'pointer',
          letterSpacing: 2,
          boxShadow: '0 4px 16px rgba(255, 255, 255, 0.2)',
        }}
      >
        START
      </button>
      <div style={{ fontSize: 10, color: '#64748B', marginTop: 8, letterSpacing: 1 }}>
        PC: WASD 이동 · 클릭 쏘기 · 휠/스페이스 확대축소 · Esc 일시정지
      </div>
    </div>
  );
}

function InitErrorOverlay({ message }: { message: string }) {
  return (
    <div style={{
      position: 'absolute',
      inset: 0,
      background: '#0F172A',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 16,
      padding: 24,
      textAlign: 'center',
    }}>
      <div style={{ fontSize: 36 }}>⚛</div>
      <div style={{ fontSize: 16, fontWeight: 700, color: '#F1F5F9' }}>
        {message}
      </div>
      <div style={{ fontSize: 12, color: '#94A3B8' }}>
        최신 Chrome, Edge, Safari, Firefox 브라우저를 권장합니다.
      </div>
    </div>
  );
}

function PauseOverlay({ onResume }: { onResume: () => void }) {
  return (
    <div style={{
      position: 'absolute',
      inset: 0,
      background: 'rgba(15, 23, 42, 0.55)',
      backdropFilter: 'blur(2px)',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 18,
      zIndex: 50,
    }}>
      <div style={{
        fontSize: 36,
        fontWeight: 800,
        color: '#FFFFFF',
        letterSpacing: 4,
      }}>
        일시정지
      </div>
      <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.7)', letterSpacing: 1 }}>
        Esc 또는 아래 버튼으로 재개
      </div>
      <button
        onClick={onResume}
        style={{
          padding: '10px 28px',
          fontSize: 14,
          fontWeight: 700,
          color: '#0F172A',
          background: '#FFFFFF',
          border: 'none',
          borderRadius: 8,
          cursor: 'pointer',
          letterSpacing: 1,
        }}
      >
        재개
      </button>
    </div>
  );
}
