export interface OpponentPrediction {
  name: { ko: string; en: string };
  imageUrl: string;
  country: string;
  fightMatrixRank: number;
  fightingStyle: { ko: string; en: string };
  record: { wins: number; losses: number; draws: number };
  /** 나이·신장·체중·리치는 순위표와 UFC 선수 페이지에서 읽은 값만 넣는다. 없으면 화면은 "-" */
  age?: number;
  height?: string;
  weight?: string;
  reach?: string;
  lastFightDate?: string;
  winProbability: number;
  matchReasoning: { ko: string; en: string };
  fightAnalysis: { ko: string; en: string };
}

// 확정 경기용 AI 승부 예측. 프로필 보강과 별개 호출로 만들어지므로 구버전 데이터엔 없을 수 있음
export interface ConfirmedFightPrediction {
  /** 고석현 승률 (0-100) */
  winProbability: number;
  fightAnalysis: { ko: string; en: string };
  /** 생성 시각 (UTC ISO) */
  generatedAt: string;
}

// 확정된 다음 경기 정보
export interface ConfirmedFight {
  opponent: {
    name: { ko: string; en: string };
    imageUrl: string;
    country: string;
    record: { wins: number; losses: number; draws: number };
    fightingStyle: { ko: string; en: string };
    /** 나이·신장·체중·리치는 순위표와 UFC 선수 페이지에서 읽은 값. 없으면 카드에서 그 줄을 뺀다 */
    age?: number;
    /** 신장, 메트릭 표기 (예: "183cm") */
    height?: string;
    /** 체중, 메트릭 표기 (예: "77.1kg") */
    weight?: string;
    /** 리치, 메트릭 표기 (예: "183cm") */
    reach?: string;
  };
  date: string; // ISO date (e.g. "2026-06-21")
  location: { ko: string; en: string };
  event: string; // e.g. "UFC Fight Night 280"
  /** Gemini 승부 예측. 크롤이 상대·대회가 바뀔 때만 다시 생성 */
  aiPrediction?: ConfirmedFightPrediction;
}

export interface PredictionData {
  generatedAt: string;
  koFightMatrixRank: number;
  // 확정된 경기가 있으면 예측 대신 이것을 표시
  confirmedFight?: ConfirmedFight;
  /** 고석현 최근 경기일. 새 행은 "YYYY-MM-DD", 옛 행은 크롤 원문("Nov. 7, 2026")일 수 있다. 후보 재사용 판정과 후보가 없을 때의 화면에 쓴다 */
  lastFightDate?: string;
  /** AI 상대 후보. 확정 경기가 있는 동안엔 확정 전 마지막 후보가 이어 저장된다 */
  opponents: OpponentPrediction[];
  /** 후보를 고른 명단. 값이 없는 2026년 행은 AI가 기억으로 지어낸 후보라 화면에 내지 않는다 */
  candidatePool?: "fightmatrix";
}

/** FightMatrix 순위표에서 읽은 선수 한 명 */
export interface FightMatrixFighter {
  /** 프로필 주소의 번호 */
  id: string;
  name: string;
  rank: number;
  record: { wins: number; losses: number; draws: number };
  age?: number;
  /** 국가 영문명. 깃발을 못 읽으면 빈 문자열 */
  country: string;
  gym?: string;
  /** 최근 다섯 경기 결과, 옛 경기부터 (예: ["W", "L", "NC", "W", "W"]) */
  recentResults: string[];
  lastFight?: { date: string; org: string; opponent: string };
  /** 이미 잡힌 다음 경기 */
  nextFight?: { date: string; org: string; opponent: string };
}

/** 다음 상대 후보 명단의 한 줄 */
export interface OpponentCandidate extends FightMatrixFighter {
  /** 고석현 최근 경기 뒤에 이 선수를 언급한 기사 제목 */
  headline?: string;
}

/** AI가 명단에서 고른 후보. 사실은 순위표에서, 글은 AI에서 온다 */
export interface SelectedOpponent extends OpponentCandidate {
  nameKo: string;
  fightingStyle: { ko: string; en: string };
  matchReasoning: { ko: string; en: string };
}

// Gemini 호출 2~4: 상세 분석 응답
export interface OpponentAnalysis {
  winProbability: number;
  fightAnalysis: { ko: string; en: string };
}
