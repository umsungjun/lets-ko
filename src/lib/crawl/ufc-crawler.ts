import { extractNameFromImageUrl } from "@/lib/fighter-name-utils";
import type { FightHistoryEntry, FighterStats } from "@/types/fighter";

import * as cheerio from "cheerio";

import { crawlKoProfile } from "./fightmatrix-crawler";

// Vercel 함수 리전이 US라 www.ufc.com 사용 (kr.ufc.com은 한국 사이트라 US IP에 403).
// 영문 페이지가 반환되지만 아래 파서가 영/한 라벨을 모두 처리하므로 무관.
const KO_ATHLETE_SLUG = "seokhyeon-ko";
const UFC_ATHLETE_URL = `https://www.ufc.com/athlete/${KO_ATHLETE_SLUG}`;
/** 전적 목록을 읽는 최대 쪽수. 한 쪽에 세 경기 */
const MAX_RESULT_PAGES = 5;
const CRAWLER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
};

interface UfcStatsCrawlResult {
  stats: FighterStats;
  /** 전적 파싱이 끊긴 단계·스킵 건수. 문제가 없으면 undefined. DB에는 저장하지 않고 크롤 응답으로만 내보낸다 */
  fightHistoryIssue?: string;
}

interface ResultCards {
  fights: FightHistoryEntry[];
  /** 카드 전체 수. 0이면 목록이 끝났거나 마크업이 바뀐 것 */
  total: number;
  /** 고석현 코너를 찾지 못해 버린 카드 수. 전부 버려졌다면 파서가 마크업 변경을 따라가지 못한 것이다 */
  skipped: number;
  /** 상대 이름을 읽지 못해 버린 카드 수 */
  unnamed: number;
}

/**
 * @description UFC 선수 페이지의 경기 카드 목록에서 고석현 전적을 읽는다.
 * @param html - 경기 카드가 담긴 HTML 조각
 * @returns 읽은 경기와 버린 카드 수
 */
export const parseResultCards = (html: string): ResultCards => {
  const $ = cheerio.load(html);
  const cards = $(".c-card-event--athlete-results");
  const result: ResultCards = {
    fights: [],
    total: cards.length,
    skipped: 0,
    unnamed: 0,
  };

  cards.each((_, el) => {
    // 코너 div(red/blue)에 해당 선수의 프로필 링크와 헤드샷이 함께 들어있어, 승패·상대 이름의 판정 기준이 된다
    const corners = $(el).find(
      ".c-card-event--athlete-results__red-image, .c-card-event--athlete-results__blue-image"
    );
    const koLink = `a[href*="${KO_ATHLETE_SLUG}"]`;
    const koCorner = corners
      .filter((_, c) => $(c).find(koLink).length > 0)
      .first();
    const opponentCorner = corners
      .filter((_, c) => $(c).find(koLink).length === 0)
      .first();

    // 상대 이름: headline <a>에는 성만 담기므로(예: "Rowe") 코너 헤드샷 파일명에서 풀네임을 복원
    let opponentSurname = "";
    $(el)
      .find(".c-card-event--athlete-results__headline a")
      .each((_, link) => {
        const href = $(link).attr("href") || "";
        if (!href.includes(KO_ATHLETE_SLUG)) {
          opponentSurname = $(link).text().trim();
        }
      });
    const opponent = extractNameFromImageUrl(
      opponentCorner.find("img").first().attr("src"),
      opponentSurname
    );

    if (!opponent) {
      result.unnamed += 1;
      return;
    }

    // 마크업이 바뀌어 고석현 코너를 못 찾으면 승패를 알 수 없으므로 이 경기를 버린다. __plaque로 폴백하면 안 된다. plaque는 승자 코너에만 렌더돼 클래스가 항상 win이라 전패를 전승으로 기록한다(2026-09 실제 발생)
    if (koCorner.length === 0) {
      result.skipped += 1;
      return;
    }

    // 결과 상세 (라운드, 시간, 메소드) — label/text 쌍으로 파싱
    let round = 0;
    let time = "";
    let method = "";
    $(el)
      .find(".c-card-event--athlete-results__result")
      .each((_, resultEl) => {
        const label = $(resultEl)
          .find(".c-card-event--athlete-results__result-label")
          .text()
          .trim()
          .toLowerCase();
        const value = $(resultEl)
          .find(".c-card-event--athlete-results__result-text")
          .text()
          .trim();
        if (
          label.includes("round") ||
          label.includes("일주") ||
          label.includes("라운드")
        ) {
          round = parseInt(value) || 0;
        } else if (label.includes("time") || label.includes("시간")) {
          time = value;
        } else if (
          label.includes("method") ||
          label.includes("메소드") ||
          label.includes("방법")
        ) {
          method = value;
        }
      });

    result.fights.push({
      date: $(el).find(".c-card-event--athlete-results__date").text().trim(),
      event: "",
      opponent,
      // 승패: 고석현 코너 div의 win/loss 클래스로 판정. draw는 두 클래스가 모두 없을 때
      result: koCorner.hasClass("win")
        ? "win"
        : koCorner.hasClass("loss")
          ? "loss"
          : "draw",
      method,
      round,
      time,
    });
  });

  return result;
};

/**
 * @description UFC 선수 페이지의 Drupal AJAX로 전적을 읽는다. 한 번에 세 경기만 주므로 새 경기가 나오지 않을 때까지 다음 쪽을 읽는다.
 * @param pageHtml - 선수 페이지 HTML. 전적 목록의 식별 값이 들어 있다
 * @returns 최근 경기가 먼저 오는 전적과 끊긴 단계 메시지. 실패해도 던지지 않는다
 */
const crawlFightHistory = async (
  pageHtml: string
): Promise<{ fights: FightHistoryEntry[]; issues: string[] }> => {
  const fights: FightHistoryEntry[] = [];
  const issues: string[] = [];
  const viewDomId = pageHtml.match(/view_dom_id":"([a-f0-9]+)"/)?.[1] || "";
  const viewArgs =
    pageHtml.match(/view_args":"([^"]+)"/)?.[1]?.replace(/\\\//g, "/") || "";
  if (!viewDomId || !viewArgs) {
    return { fights, issues: ["페이지에 view_dom_id·view_args 없음"] };
  }

  // 모든 쪽을 합쳐 10초. 크롤 전체 예산이 60초다
  const signal = AbortSignal.timeout(10000);
  try {
    for (let page = 0; page < MAX_RESULT_PAGES; page += 1) {
      const params = new URLSearchParams({
        view_name: "athlete_results",
        view_display_id: "entity_view_1",
        view_args: viewArgs,
        view_path: `/node/${viewArgs.split("/")[0]}`,
        view_dom_id: viewDomId,
        pager_element: "0",
        page: String(page),
        _drupal_ajax: "1",
        _wrapper_format: "drupal_ajax",
      });
      const res = await fetch(`https://www.ufc.com/views/ajax?${params}`, {
        headers: {
          ...CRAWLER_HEADERS,
          Accept: "application/json",
          "X-Requested-With": "XMLHttpRequest",
        },
        signal,
      });
      if (!res.ok) {
        issues.push(`전적 ${page + 1}쪽 HTTP ${res.status}`);
        break;
      }

      const commands = (await res.json()) as Array<{
        command: string;
        data?: string;
      }>;
      const cards = parseResultCards(
        commands.find((c) => c.command === "insert" && c.data)?.data ?? ""
      );
      // 다음 쪽이 비어 있으면 목록이 끝난 것이고, 첫 쪽이 비어 있으면 문제다
      if (page === 0 && cards.total === 0) issues.push("전적 카드 0건");
      if (cards.skipped > 0) {
        issues.push(`고석현 코너 판별 실패 ${cards.skipped}건`);
      }
      if (cards.unnamed > 0) {
        issues.push(`상대 이름 추출 실패 ${cards.unnamed}건`);
      }

      const added = cards.fights.filter(
        (fight) =>
          !fights.some(
            (known) =>
              known.date === fight.date && known.opponent === fight.opponent
          )
      );
      if (added.length === 0) break;
      fights.push(...added);
    }
  } catch (err) {
    // 전적 실패는 non-blocking. 스탯·전적 숫자는 그대로 저장한다
    issues.push(
      `전적 요청 실패: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (issues.length > 0) {
    console.error(
      `Fight history: ${issues.join(", ")}. 저장된 경기 ${fights.length}건`
    );
  }
  return { fights, issues };
};

/**
 * @description UFC 선수 페이지에서 고석현 전적·스탯·전적 히스토리를 크롤한다.
 * @returns 스탯과 전적 히스토리 진단 메시지
 * @throws 페이지 요청 실패 또는 전적(W-L-D)을 읽지 못하면
 */
export async function crawlUfcStats(): Promise<UfcStatsCrawlResult> {
  const response = await fetch(UFC_ATHLETE_URL, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(`UFC crawl failed with status: ${response.status}`);
  }

  const html = await response.text();
  const $ = cheerio.load(html);

  // Parse record - search broadly for W-L-D pattern in hero/header area
  let recordMatch: RegExpMatchArray | null = null;

  // Try specific selectors first, then fall back to broader search
  const recordSelectors = [
    ".hero-profile__stat-text",
    ".c-hero--full__headline",
    ".l-masthead__headline",
    '[class*="record"]',
    '[class*="hero"]',
  ];

  for (const selector of recordSelectors) {
    const text = $(selector).text().trim();
    recordMatch = text.match(/(\d+)-(\d+)-(\d+)/);
    if (recordMatch) break;
  }

  // Last resort: search full page text for W-L-D pattern near "(W-L-D)"
  if (!recordMatch) {
    const bodyText = $("body").text();
    recordMatch = bodyText.match(/(\d+)-(\d+)-(\d+)\s*\(W-L-D\)/);
  }

  if (!recordMatch) {
    throw new Error(
      "Could not parse fighter record from UFC page. Site structure may have changed."
    );
  }

  const record = {
    wins: parseInt(recordMatch[1]),
    losses: parseInt(recordMatch[2]),
    draws: parseInt(recordMatch[3]),
  };

  // Parse stats from the page
  const stats: Partial<FighterStats> = {
    record,
    knockouts: 0,
    strikeAccuracy: 0,
    strikesLandedPerMin: 0,
    strikeDefense: 0,
    takedownAccuracy: 0,
    takedownDefense: 0,
    height: "",
    weight: "",
    reach: "",
    fightHistory: [],
  };

  // Try to extract knockout count
  $(".c-overlap__stats-text, .c-stat-compare__number").each((_, el) => {
    const text = $(el).text().trim();
    const label = $(el).parent().text().toLowerCase();
    if (label.includes("ko") || label.includes("tko")) {
      const num = parseInt(text);
      if (!isNaN(num)) stats.knockouts = num;
    }
  });

  // Extract accuracy percentages
  $(
    ".c-overlap__stats-value, .e-chart-circle__percent, .c-stat-compare__number"
  ).each((_, el) => {
    const text = $(el).text().trim().replace("%", "");
    const val = parseInt(text);
    if (isNaN(val)) return;

    const context = $(el).parent().text().toLowerCase();
    if (context.includes("str. acc") || context.includes("타격 정확도")) {
      stats.strikeAccuracy = val;
    } else if (
      context.includes("td acc") ||
      context.includes("테이크다운 정확도")
    ) {
      stats.takedownAccuracy = val;
    } else if (context.includes("str. def") || context.includes("타격 방어")) {
      stats.strikeDefense = val;
    } else if (
      context.includes("td def") ||
      context.includes("테이크다운 방어")
    ) {
      stats.takedownDefense = val;
    }
  });

  // Extract physical stats
  $(".c-bio__field, .c-bio__info").each((_, el) => {
    const label = $(el).find(".c-bio__label").text().trim().toLowerCase();
    const value = $(el).find(".c-bio__text").text().trim();
    if (label.includes("height") || label.includes("신장")) {
      stats.height = value;
    } else if (label.includes("weight") || label.includes("체중")) {
      stats.weight = value;
    } else if (label.includes("reach") || label.includes("리치")) {
      stats.reach = value;
    }
  });

  // 비었으면 크롤 라우트가 직전에 성공한 전적을 이어 쓰고, 그마저 없으면 확인한 전적만 남는다
  const history = await crawlFightHistory(html);
  stats.fightHistory = history.fights;

  // Fetch external rankings (failures are non-blocking)
  const { ranking } = await crawlKoProfile();
  if (ranking) stats.externalRankings = [ranking];

  return {
    stats: stats as FighterStats,
    fightHistoryIssue: history.issues.join(", ") || undefined,
  };
}
