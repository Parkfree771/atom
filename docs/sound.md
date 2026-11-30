# 사운드 시스템

## 원칙

- **발사음/캐스팅음 없음.** 발사는 비주얼이 표현하고, 사운드는 "맞았다/터졌다"(타격·임팩트)와 지속형 콤보의 배경 루프만 담당.
- **테마: ATOM** (원자/양자/핵). 전부 Web Audio 절차적 합성 — 외부 샘플 파일 0개.
- **처치음(`playKill`)은 현재 꺼져 있음** (사용자 요청). API와 호출부는 유지, 함수 본문만 비어 있음.
- 호출부는 전부 `src/game/engine.ts` 한 곳 (`../sound/gameSounds` import).

## 파일

```
src/sound/
├── context.ts        # AudioContext, master gain(저장된 볼륨), limiter(-8dB)
├── primitives.ts     # playNoise / playOsc / playCrackleBurst / group
├── atomVariants.ts   # ATOM 변종 음색 (gravitonThud, isotopeWarp, coreCollapse ...)
├── gameSounds.ts     # 게임에서 부르는 API (아래 표)
└── AtomSoundLab.tsx  # 음색 미리듣기 패널 (dev에서 ?lab=1)
```

## API (`gameSounds.ts`)

| 종류 | 함수 | 쓰임 |
|---|---|---|
| 다중 타격 | `playFieldDrop(count)` | 장판/펄스형 (물·흙·불·암흑 단일) — stagger 70ms, cap 5 |
| | `playHitBeam(count)` | 관통 빔 (빛) — stagger 60ms, cap 6 |
| | `playHitChain(count)` | 전기 체인 — stagger 80ms, cap 10 |
| 단발 임팩트 | `playImpact` | c2 폭발형 콤보 |
| | `playMeteorImpact` | 운석 — 시각 임팩트 프레임에 즉시 (setTimeout 금지) |
| | `playGravitonThud` | 마그마 균열(흙+불) 링마다 |
| | `playAtomicDecay` | 빛 기반 c2 빔 콤보 발사 |
| | `playDeepBoom` / `playRollingBoom` | c3 사이클 burst (개기일식, 빅뱅, 천지섬광) |
| | `playRiftBurst` / `playDynamoClap` / `playIsotopeWarp` / `playMireZap` | 개별 콤보 전용 |
| 지속 루프 | `startFireRoar` / `stopFireRoar` | 화염 |
| | `setDeepHumActive` | 메일스트롬(물+암흑), 퀵샌드(물+흙) |
| | `setMireSwampActive` / `setGravityWellActive` / `setTornadoHowlActive` / `setAbyssShimmerActive` | 개별 지속형 콤보 |
| 기타 | `playHit` | 레거시 일반 타격 |

## 누적 폭주 방지

1. **Master limiter** (`context.ts`) — 단발엔 영향 없고 누적 피크만 깎음.
2. **Per-instance freq 지터** — 변종마다 ±5~10% 랜덤. 동일 위상 누적(공명/클리핑) 방지.
3. **Cap + throttle** — `MAX_FIELD_SOUNDS` 5, `MAX_BEAM_SOUNDS` 6, `MAX_CHAIN_SOUNDS` 10, `HIT_THROTTLE_MS` 25.

**stagger gap 가이드:** 50ms 미만(20Hz+)은 "buzz"로 융합돼 들림. 50~100ms가 "분리된 비트".

## 결정 로그

- **샘플 → 절차적 합성:** 6원소 × 조합(15 + 20)이라 샘플 수급이 비현실적.
- **원소별이 아니라 공통 타격감:** 비주얼이 원소를 표현하니 사운드는 타격감만.
- **Limiter는 보호용:** 게임 오디오 표준. 개별 사운드 다이내믹엔 영향 없음.
- **불 타격 틱 제거:** 펄스당 1틱(6Hz)도 roar 루프와 겹쳐 고밀도에서 깨짐 → roar 루프만.
- **전기 arc-drone 제거:** 깔리는 ambience 대신 체인 이벤트 사운드만.

## 남은 정리

- `@pixi/sound` 의존성은 더 이상 안 씀 → `package.json`에서 제거 가능.
