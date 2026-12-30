import { fighterNameKey } from "@/lib/fighter-name-utils";
import type { ExternalRanking } from "@/types/fighter";
import type { FightMatrixFighter } from "@/types/prediction";

import * as cheerio from "cheerio";

const SITE_URL = "https://www.fightmatrix.com";
const RANKINGS_URL = `${SITE_URL}/mma-ranks/welterweight/`;
const PAGE_SIZE = 25;
/** 고석현의 FightMatrix 선수 번호 */
export const KO_FIGHTMATRIX_ID = "185137";
const KO_PROFILE_URL = `${SITE_URL}/fighter-profile/Seok%20Hyeon%20Ko/${KO_FIGHTMATRIX_ID}/`;

const CRAWLER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

const fetchHtml = async (url: string): Promise<string | null> => {
  try {
    const res = await fetch(url, {
      headers: CRAWLER_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
};

// 프로필 주소 끝의 번호. 이름 표기가 바뀌어도 같은 선수인지 가릴 수 있다
const profileId = (href: string | undefined): string | undefined =>
  href?.match(/\/fighter-profile\/.*\/(\d+)\/?$/)?.[1];

// "Last Fight: 10/31/2026 [UFC] vs [#40 WW] Randy Brown" 한 줄을 읽는다
const parseFightLine = (
  line: string | undefined
): { date: string; org: string; opponent: string } | undefined => {
  const m = line?.match(
    /(\d{1,2})\/(\d{1,2})\/(\d{4})\s*\[([^\]]+)\]\s*vs\s*(?:\[[^\]]*\]\s*)?(.*)$/
  );
  if (!m) return undefined;
  const [, month, day, year, org, opponent] = m;
  return {
    date: `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`,
    org,
    opponent: opponent.trim(),
  };
};

/**
 * @description FightMatrix 순위표 한 쪽을 읽는다. 번호·이름·순위·전적이 다 있는 줄만 돌려준다.
 * @param html - 순위표 HTML
 * @returns 순위표에 나온 선수 목록
 */
export const parseFightMatrixRankings = (
  html: string
): FightMatrixFighter[] => {
  const $ = cheerio.load(html);

  return $('tr[class^="rankRow"]')
    .toArray()
    .flatMap((el): FightMatrixFighter[] => {
      const row = $(el);
      const link = row.find("a.sherLink[name]").first();
      const id = profileId(link.attr("href"));
      const name = link.attr("name")?.trim();
      const rank = parseInt(
        row.find("td.tdRank, td.tdRankAlt").first().text(),
        10
      );
      const record = row.text().match(/(\d+)-(\d+)-(\d+)/);
      if (!id || !name || !rank || !record) return [];

      const lines = row
        .find("table td")
        .toArray()
        .map((td) => $(td).text().replace(/\s+/g, " ").trim());
      const countryCode = row.find('img[src*="/flag/"]').first().attr("alt");
      // 소속과 최근 다섯 경기는 마우스를 올릴 때 뜨는 도움말 값에만 있다
      const tooltip = row.attr("onmouseover") ?? "";
      const results = tooltip.match(/'rec','([^']*)'/)?.[1].split("|") ?? [];

      return [
        {
          id,
          name,
          rank,
          record: { wins: +record[1], losses: +record[2], draws: +record[3] },
          age: Number(link.text().match(/\((\d+)\)/)?.[1]) || undefined,
          country: /^[A-Z]{2}$/.test(countryCode ?? "")
            ? (regionNames.of(countryCode!) ?? "")
            : "",
          gym: tooltip.match(/'stat','(?:\\'|[^'|])*\|((?:\\'|[^'|])*)\|/)?.[1],
          recentResults: results.filter((r) => /[A-Z]/.test(r)),
          lastFight: parseFightLine(
            lines.find((line) => line.startsWith("Last Fight:"))
          ),
          nextFight: parseFightLine(
            lines.find((line) => line.startsWith("Next Fight:"))
          ),
        },
      ];
    });
};

/**
 * @description 고석현 순위 둘레의 FightMatrix 웰터급 순위표를 크롤한다. 위로 두 쪽, 아래로 한 쪽까지 네 쪽(100명)을 읽는다.
 * @param koRank - 마지막으로 확인한 고석현 순위
 * @returns 순위 오름차순 선수 목록 (고석현 포함)
 * @throws 한 명도 읽지 못하면. 빈 목록으로 넘기면 AI가 기억으로 상대를 지어낸다(2026년 내내 그랬음)
 */
export const crawlFightMatrixRankings = async (
  koRank: number
): Promise<FightMatrixFighter[]> => {
  const koPage = Math.ceil(koRank / PAGE_SIZE);
  const pages = [koPage - 2, koPage - 1, koPage, koPage + 1].filter(
    (page) => page >= 1
  );
  const htmls = await Promise.all(
    pages.map((page) => fetchHtml(`${RANKINGS_URL}?PageNum=${page}`))
  );

  // 순위가 바뀌는 순간에 읽으면 한 선수가 두 쪽에 걸칠 수 있다
  const byId = new Map<string, FightMatrixFighter>();
  for (const html of htmls) {
    for (const fighter of html ? parseFightMatrixRankings(html) : []) {
      byId.set(fighter.id, fighter);
    }
  }
  if (byId.size === 0) {
    const failed = htmls.filter((html) => html === null).length;
    throw new Error(
      `FightMatrix 순위표에서 선수를 읽지 못함 (${pages.length}쪽 중 요청 실패 ${failed}쪽)`
    );
  }
  return [...byId.values()].sort((a, b) => a.rank - b.rank);
};

interface KoFightMatrixProfile {
  ranking?: ExternalRanking;
  /** 맞붙은 상대의 FightMatrix 번호 */
  facedIds: string[];
}

/**
 * @description 고석현 FightMatrix 프로필에서 현재 순위와 맞붙은 상대를 읽는다.
 * @param html - 프로필 HTML
 * @returns 순위(없으면 undefined)와 상대 번호 목록
 */
export const parseKoProfile = (html: string): KoFightMatrixProfile => {
  const $ = cheerio.load(html);
  const rank = $('a[href*="/mma-ranks/"]')
    .toArray()
    .map((el) =>
      $(el)
        .text()
        .trim()
        .match(/^#(\d+)\s+(.+)$/)
    )
    .find(Boolean);
  const facedIds = $('a[href*="/fighter-profile/"]')
    .toArray()
    .map((el) => profileId($(el).attr("href")))
    .filter((id): id is string => !!id && id !== KO_FIGHTMATRIX_ID);

  return {
    ranking: rank
      ? {
          site: "FightMatrix",
          rank: parseInt(rank[1], 10),
          division: rank[2].trim(),
          url: KO_PROFILE_URL,
          icon: `${SITE_URL}/favicon.ico`,
        }
      : undefined,
    facedIds: [...new Set(facedIds)],
  };
};

/**
 * @description 고석현 FightMatrix 프로필을 크롤한다. 실패해도 던지지 않는다.
 * @returns 현재 순위와 맞붙은 상대 번호. 못 읽으면 순위 없음·빈 목록
 */
export const crawlKoProfile = async (): Promise<KoFightMatrixProfile> => {
  const html = await fetchHtml(KO_PROFILE_URL);
  return html ? parseKoProfile(html) : { facedIds: [] };
};

/**
 * @description 순위표에서 이름이 같은 선수를 찾는다.
 * @param fighters - 순위표 선수 목록
 * @param name - 영문 이름
 * @returns 찾은 선수 또는 undefined
 */
export const findRankedFighter = (
  fighters: FightMatrixFighter[],
  name: string
): FightMatrixFighter | undefined => {
  const key = fighterNameKey(name);
  return fighters.find((fighter) => fighterNameKey(fighter.name) === key);
};
