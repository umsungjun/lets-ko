import {
  buildFighterNameIndex,
  fighterNameKey,
} from "@/lib/fighter-name-utils";
import { analyzeConfirmedFight, describeConfirmedOpponent } from "@/lib/gemini";
import { isKoSeokhyeon } from "@/lib/ko-fighter";
import {
  KO_DEFAULT_FIGHTMATRIX_RANK,
  getKoFightMatrixRank,
} from "@/lib/ko-stats";
import { isTbaFighter } from "@/lib/schedule-utils";
import type { FighterStats } from "@/types/fighter";
import type {
  ConfirmedFight,
  ConfirmedFightPrediction,
} from "@/types/prediction";
import type { UfcEvent, UfcEventFighter } from "@/types/schedule";

import {
  crawlFightMatrixRankings,
  findRankedFighter,
} from "./fightmatrix-crawler";
import { scrapeUfcAthlete } from "./ufc-athlete-scraper";

interface DetectOptions {
  /** DB에 저장된 기존 confirmedFight. 상대·대회가 같으면 Gemini 보강·예측을 재사용 */
  existing?: ConfirmedFight | null;
  /** 수동 오버라이드(confirmed-fight.json). 일정에서 고석현 매치를 못 찾으면 이 경기로 예측을 만든다. 끝난 경기는 `getConfirmedOverride()`가 이미 null로 거른다 */
  override?: ConfirmedFight | null;
  /** 승부 예측 프롬프트용 고석현 스탯. 없으면 예측 생성을 건너뛴다 */
  koStats?: FighterStats;
  /** 영문명 → 한국어명 사전. 사람이 확인한 표기라 AI 표기보다 우선한다 */
  namesKo?: Record<string, string>;
}

// "22-7-0" 형태 전적 문자열 파싱 (실패 시 0-0-0)
const parseRecord = (
  record?: string
): { wins: number; losses: number; draws: number } => {
  const m = record?.match(/(\d+)\s*-\s*(\d+)\s*-\s*(\d+)/);
  if (!m) return { wins: 0, losses: 0, draws: 0 };
  return { wins: +m[1], losses: +m[2], draws: +m[3] };
};

// 상대(영문명)·대회가 같은 경기인지. Gemini 재호출 여부 판단에 쓴다
const isSameFight = (
  a: ConfirmedFight | null | undefined,
  opponentEn: string,
  event: string
): a is ConfirmedFight =>
  !!a &&
  a.opponent.name.en.trim().toLowerCase() === opponentEn.trim().toLowerCase() &&
  a.event === event;

// 이벤트 목록에서 고석현이 출전하는 첫 매치의 (이벤트, 상대) 반환
const findKoMatch = (
  events: UfcEvent[]
): { event: UfcEvent; opponent: UfcEventFighter } | null => {
  for (const event of events) {
    const fights = [
      event.mainEvent,
      event.coMainEvent,
      ...(event.fightCard?.mainCard ?? []),
      ...(event.fightCard?.prelimCard ?? []),
      ...(event.fightCard?.earlyPrelimCard ?? []),
    ];
    for (const fight of fights) {
      if (!fight) continue;
      const koIs1 = isKoSeokhyeon(fight.fighter1.name);
      const koIs2 = isKoSeokhyeon(fight.fighter2.name);
      if (!koIs1 && !koIs2) continue;
      const opponent = koIs1 ? fight.fighter2 : fight.fighter1;
      // 상대가 미확정(TBA)이면 아직 "확정 경기"가 아님
      if (isTbaFighter(opponent.name)) continue;
      return { event, opponent };
    }
  }
  return null;
};

/**
 * @description 일정에서 찾은 고석현 매치를 상대 프로필까지 갖춘 ConfirmedFight로 만든다.
 * 상대·대회가 기존과 같고 신체 스펙까지 채워져 있으면 그대로 재사용한다.
 * 아니면 나이·국적·전적은 FightMatrix 순위표에서, 신장·체중·리치는 UFC 선수 페이지에서 읽고 Gemini에는 한국어명과 스타일 문구만 받는다.
 * @param events - 크롤된 UFC 이벤트 배열
 * @param existing - DB에 저장된 기존 confirmedFight
 * @param koStats - 순위표에서 읽을 쪽을 정할 고석현 스탯
 * @param namesKo - 영문명 → 한국어명 사전
 * @returns 프로필이 채워진 확정 경기. 고석현 매치가 없으면 null
 */
const resolveFightProfile = async (
  events: UfcEvent[],
  existing: ConfirmedFight | null,
  koStats: FighterStats | undefined,
  namesKo: Record<string, string>
): Promise<ConfirmedFight | null> => {
  const match = findKoMatch(events);
  if (!match) return null;
  const { event, opponent } = match;

  const sameAsExisting = isSameFight(existing, opponent.name, event.name);

  // 기존 보강 정보(aiPrediction 포함)를 유지한 채 이미지/전적/날짜/장소만 최신화.
  // 크롤에 전적이 없으면(0-0-0) 기존 전적을 유지해 다운그레이드 방지.
  const reuseExisting = (): ConfirmedFight => {
    const crawled = parseRecord(opponent.record);
    const hasCrawledRecord = crawled.wins + crawled.losses + crawled.draws > 0;
    return {
      ...existing!,
      opponent: {
        ...existing!.opponent,
        imageUrl: opponent.imageUrl || existing!.opponent.imageUrl,
        record: hasCrawledRecord ? crawled : existing!.opponent.record,
      },
      date: event.date,
      location: event.location,
      event: event.name,
    };
  };

  // 신체 스펙(height)까지 채워진 기존 데이터면 다시 묻지 않는다
  if (sameAsExisting && existing.opponent.height) {
    return reuseExisting();
  }

  // 못 읽은 사실은 비워 둔다. 카드는 값이 없는 줄을 뺀다
  const koRank = koStats
    ? getKoFightMatrixRank(koStats)
    : KO_DEFAULT_FIGHTMATRIX_RANK;
  const [ranked, athlete, text] = await Promise.all([
    crawlFightMatrixRankings(koRank)
      .then((fighters) => findRankedFighter(fighters, opponent.name))
      .catch(() => undefined),
    scrapeUfcAthlete(opponent.name),
    describeConfirmedOpponent(opponent.name).catch(() => null),
  ]);
  // 글을 못 받았는데 기존 데이터가 있으면 그대로 유지
  if (!text && sameAsExisting) return reuseExisting();

  const koreanName = buildFighterNameIndex(namesKo).get(
    fighterNameKey(opponent.name)
  );
  // 전적은 일정 크롤 값이 먼저, 없으면(0-0-0) 순위표
  const crawledRecord = parseRecord(opponent.record);
  const hasCrawledRecord =
    crawledRecord.wins + crawledRecord.losses + crawledRecord.draws > 0;

  return {
    opponent: {
      name: {
        ko: koreanName ?? text?.nameKo ?? opponent.name,
        en: opponent.name,
      },
      // 백필 경로(sameAsExisting)에서 크롤 이미지가 비어도 기존 이미지를 유지
      imageUrl:
        opponent.imageUrl ||
        (sameAsExisting ? existing.opponent.imageUrl : athlete.imageUrl),
      country: ranked?.country ?? "",
      record: hasCrawledRecord
        ? crawledRecord
        : (ranked?.record ?? crawledRecord),
      fightingStyle: text?.fightingStyle ?? { ko: "", en: "" },
      age: ranked?.age,
      height: athlete.height,
      weight: athlete.weight,
      reach: athlete.reach,
    },
    date: event.date,
    location: event.location,
    event: event.name,
  };
};

/**
 * @description 확정 경기의 AI 승부 예측을 정한다. 이미 붙어 있거나 같은 경기의 기존 예측이 있으면 재사용,
 * 아니면 Gemini로 새로 생성. 스탯이 없거나 생성이 실패하면 null(카드는 예측 없이 표시).
 * @param fight - 프로필이 채워진 확정 경기
 * @param existing - DB에 저장된 기존 confirmedFight
 * @param koStats - 고석현 크롤 스탯
 * @returns 승부 예측 또는 null
 */
const resolvePrediction = async (
  fight: ConfirmedFight,
  existing: ConfirmedFight | null,
  koStats?: FighterStats
): Promise<ConfirmedFightPrediction | null> => {
  if (fight.aiPrediction) return fight.aiPrediction;
  if (
    isSameFight(existing, fight.opponent.name.en, fight.event) &&
    existing.aiPrediction
  ) {
    return existing.aiPrediction;
  }
  if (!koStats) return null;

  try {
    const analysis = await analyzeConfirmedFight(
      koStats,
      getKoFightMatrixRank(koStats),
      fight
    );
    return {
      winProbability: analysis.winProbability,
      fightAnalysis: analysis.fightAnalysis,
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    console.error("Confirmed fight prediction failed:", err);
    return null;
  }
};

/**
 * @description 크롤된 UFC 일정에서 고석현의 확정 경기를 자동 감지하고 AI 승부 예측까지 붙여 ConfirmedFight 생성.
 * 일정에 고석현 매치가 없으면 수동 오버라이드 경기로 예측만 만든다(프로필은 사람이 채운 값이라 보강하지 않음).
 * 둘 다 없으면 null.
 * @param events - 크롤된 UFC 이벤트 배열
 * @param options - 기존 확정 경기·수동 오버라이드·고석현 스탯·이름 사전
 * @returns 확정 경기 정보 또는 null
 */
export async function detectKoConfirmedFight(
  events: UfcEvent[],
  {
    existing = null,
    override = null,
    koStats,
    namesKo = {},
  }: DetectOptions = {}
): Promise<ConfirmedFight | null> {
  const fight =
    (await resolveFightProfile(events, existing, koStats, namesKo)) ?? override;
  if (!fight) return null;

  const aiPrediction = await resolvePrediction(fight, existing, koStats);
  return aiPrediction ? { ...fight, aiPrediction } : fight;
}
