# Atom — Element Defense

원소를 모아 던지고 조합해, 몰려오는 적으로부터 코어를 지키는 **세로형(9:16) 디펜스 게임**.
React + PixiJS 7 + Vite, 사운드는 Web Audio 절차적 합성.

## 실행

```bash
npm install
npm run dev        # 개발 서버
npm run build      # 타입체크(tsc -b) + 프로덕션 빌드
```

| URL 옵션 | 동작 |
|---|---|
| `?test=1` | 게임 화면 오른쪽에 테스트 패널 (원소 지급, 보스 소환 등 치트) |
| `?lab=1` | (dev 전용) 시작 시 ATOM Sound Lab 열기 — 사운드 후보 미리듣기 |

## 게임 개요

- 전장 1080×1920을 캔버스 한 장에 그리고, 확대/축소는 CSS transform. 카메라는 항상 (0,0).
- 적은 위에서 내려와 아래쪽 **코어**로 진격 — 코어 HP가 0이면 패배.
- 원소 적(물/불/흙/전기/빛/암흑)을 잡으면 그 원소가 **주머니(5칸)** 로 들어감.
- 주머니 아이템은 **장착**(무기 3칸)하거나 전장에 **던져 설치**. 설치물 위에 던지면 조합(2·3원소 콤보 이펙트)으로 합쳐짐.
- **나무** 적 → 벽 재료. 벽은 적을 막고 우회시키며 수리/연장 가능.
- **버프 아이템**(세기·속도·탄수·크기·효과)은 무기/설치물/벽에 적용.
- 탭으로 쏘는 장거리 저격(3충전).

## 코드 구조

```
src/
├── App.tsx                  # SurvivorsGame 마운트 (+ ?lab=1 Sound Lab)
├── game/
│   ├── SurvivorsGame.tsx    # React 셸: 9:16 프레임, 주머니/HUD, 시작·일시정지, 테스트 패널
│   ├── engine.ts            # GameEngine — 게임 루프, 설치물/주머니/벽/버프, 콤보 이펙트 구동
│   ├── types.ts             # 상태 타입 + 상수 (세로 방어전 섹션 참고)
│   ├── effects/             # 원소 콤보 이펙트(단일·2·3원소·궁극) + 액티브 스킬, EffectManager
│   ├── renderer*.ts         # 그리기 (적/보스/파티클)
│   ├── entities.ts, spawner.ts, collision.ts, weapons.ts, particles.ts, ui.ts
│   └── levelup/             # 스탯 강화 선택 오버레이
├── sound/                   # 절차적 사운드 (docs/sound.md)
└── storage.ts               # localStorage 래퍼 (최고점수, 볼륨)
```

> **파일 이름 주의:** `SurvivorsGame`, `engine.ts` 등은 원래 뱀서라이크 시절 이름 그대로다.
> 현재 성지키기 게임은 이 엔진을 직접 고쳐서 만든 것 — 이름만 옛날 것이고 현역 코드다.

## 히스토리

1. **뱀서라이크** (원소 조합 무기 서바이버즈, 가로) — `0545803`까지
2. **타워디펜스** 실험 — 커밋되지 않고 폐기
3. **세로 성지키기** (현재) — `b684b31`부터

## 여러 환경에서 작업할 때

- 브랜치는 **`main` 하나만** 쓴다. 작업 시작 전 `git pull`, 끝나면 `git push`.
- 상세 문서: [`docs/sound.md`](docs/sound.md) (사운드 시스템)
