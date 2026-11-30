import { GameState, EnemyType } from './types';
import { spawnEnemy } from './entities';

/**
 * 몬스터 상한: 무한 스폰 컨셉이지만 렌더/충돌 부하 때문에 최종 캡은 500.
 *
 * 스케일 축:
 *  - 기본 베이스: 40
 *  - 레벨 보너스: level * 1.5 (상한 +200 @ Lv.135)
 *  - **원소 보너스**: 채워진 원소 칸 수(0~9) × 25 → 9칸 다 채우면 +225 (핵심 축)
 *  - 웨이브 보너스: 난이도 변화 여지용 wave * 10
 *
 * 목표 곡선 (원소 칸 기준):
 *   0칸 (Lv 1~9):   40~55
 *   3칸 (Lv 10~30): 80~130
 *   6칸 (Lv 40~70): 220~330
 *   9칸 (Lv 90~):   400~500 (상한)
 */
const POOL_SIZE = 800;
const HARD_CAP = 500;

export function getMaxEnemies(state: GameState): number {
  return Math.min(HARD_CAP, Math.floor(50 + state.wave * 24));
}

/** 무리 하나가 나오는 간격(프레임). 웨이브가 오를수록 짧아진다. */
function getSpawnInterval(state: GameState): number {
  return Math.max(45, 150 - state.wave * 9);
}

/** 무리 하나의 머릿수. */
function getBatchSize(state: GameState): number {
  return Math.min(24, 3 + Math.floor(state.wave * 1.3));
}

/**
 * 웨이브별 적 타입 해금 테이블 + 가중치.
 * 진행 감각: 중립만 → 물/불 변종 → 흙/빛 변종 → 전기/암흑 + 엘리트.
 * Lv 30(≈W11 전후) 이후 모든 타입 풀리며 호드 재미.
 */
interface TypeWeight { type: EnemyType; weight: number; }

function getSpawnTable(wave: number): TypeWeight[] {
  // 원소 적은 처음부터 섞여 나오지만 드물다 — 조합이 쉽게 완성되면 안 된다.
  // 빛은 더 드물고, 암흑은 훨씬 드물다. (잡았을 때 떨어질 확률은 types.ts ELEMENT_DROP_CHANCE)
  const t: TypeWeight[] = [
    { type: 'grunt', weight: 10 },
    { type: 'runner', weight: 3 },
    { type: 'fire', weight: 0.3 },
    { type: 'water', weight: 0.3 },
    { type: 'electric', weight: 0.3 },
    { type: 'earth', weight: 0.3 },
    { type: 'light', weight: 0.2 },
    { type: 'dark', weight: 0.06 },
    { type: 'wood', weight: 0.5 },
  ];
  if (wave >= 3) t.push({ type: 'tank', weight: 1 + Math.min(3, wave * 0.2) });
  return t;
}

export function pickEnemyType(wave: number): EnemyType {
  const table = getSpawnTable(wave);
  const total = table.reduce((s, t) => s + t.weight, 0);
  let r = Math.random() * total;
  for (const entry of table) {
    r -= entry.weight;
    if (r <= 0) return entry.type;
  }
  return table[0].type;
}

export function spawnWaveEnemies(state: GameState) {
  const { frameCount, enemies, wave } = state;
  // 시작 직후: 전장 중간쯤에 첫 무리를 미리 깔아 둔다 (첫 접촉까지 너무 오래 걸리지 않게)
  if (frameCount === 1) {
    for (let g = 0; g < 4; g++) {
      const cx = 140 + Math.random() * 800;
      const cy = 620 + Math.random() * 420;
      for (let i = 0; i < 6; i++) spawnEnemy(enemies, pickEnemyType(wave), cx, cy, 0, 0, wave);
    }
    return;
  }
  const interval = getSpawnInterval(state);
  if (frameCount % interval !== 0) return;

  let activeCount = 0;
  for (let i = 0; i < enemies.length; i++) {
    if (enemies[i].active) activeCount++;
  }
  const max = getMaxEnemies(state);
  if (activeCount >= max) return;

  // 무리 중심을 가장자리 바깥에 잡고 그 주변에 뭉쳐서 등장
  const r = Math.random();
  let cx: number, cy: number;
  if (r < 0.65) { cx = 80 + Math.random() * 920; cy = -90; }
  else if (r < 0.825) { cx = -90; cy = 80 + Math.random() * 800; }
  else { cx = 1170; cy = 80 + Math.random() * 800; }

  const batchSize = getBatchSize(state);
  for (let i = 0; i < batchSize && activeCount < max; i++) {
    spawnEnemy(enemies, pickEnemyType(wave), cx, cy, 0, 0, wave);
    activeCount++;
  }
}

export { POOL_SIZE as ENEMY_POOL_SIZE };
