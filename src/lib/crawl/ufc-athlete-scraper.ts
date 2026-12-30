import * as cheerio from "cheerio";

const CRAWLER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const PLACEHOLDER_IMAGE = "/images/fighter-placeholder.png";

/** UFC 선수 페이지에서 읽은 값. 페이지에 없는 항목은 비운다 */
interface UfcAthlete {
  imageUrl: string;
  /** "177.8cm" */
  height?: string;
  /** "77.1kg" */
  weight?: string;
  /** "180.3cm" */
  reach?: string;
  /** 페이지가 은퇴·계약 종료로 적은 선수 */
  isInactive: boolean;
}

/**
 * @description 선수 이름을 UFC 슬러그로 변환
 * @param name - 영문 파이터 이름 (예: "Phil Rowe")
 * @returns URL 슬러그 (예: "phil-rowe")
 */
function nameToSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

// 인치 표기("70.00", `5'10"`)를 cm로 바꾼다. 사람 치수가 아닌 값(빈칸 0.00 등)은 버린다
const toCm = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  const feet = value.match(/^(\d)'\s*(\d+(?:\.\d+)?)/);
  const inches = feet
    ? Number(feet[1]) * 12 + Number(feet[2])
    : parseFloat(value);
  return inches >= 55 && inches <= 95
    ? `${(inches * 2.54).toFixed(1)}cm`
    : undefined;
};

const toKg = (value: string | undefined): string | undefined => {
  const pounds = parseFloat(value ?? "");
  return pounds >= 100 && pounds <= 300
    ? `${(pounds * 0.45359237).toFixed(1)}kg`
    : undefined;
};

/**
 * @description UFC 선수 페이지 HTML에서 사진·신체 치수·활동 여부를 읽는다.
 * @param html - 선수 페이지 HTML
 * @returns 읽은 값. 사진이 없으면 placeholder
 */
export const parseUfcAthlete = (html: string): UfcAthlete => {
  const $ = cheerio.load(html);

  // UFC 선수 페이지의 히어로 이미지 (우선순위 순)
  const selectors = [
    "img.hero-profile__image",
    ".hero-profile__image-wrap img",
    ".hero-profile__image img",
    ".c-hero--full__image img",
    'img[alt*="headshot"]',
    ".field--name-thumbnail img",
  ];
  const imageUrl = selectors
    .map((selector) => $(selector).first().attr("src"))
    .find((src) => src?.startsWith("http"));

  const bio = new Map<string, string>();
  $(".c-bio__field").each((_, el) => {
    const label = $(el).find(".c-bio__label").first().text();
    const value = $(el).find(".c-bio__text").first().text();
    bio.set(label.trim().toLowerCase(), value.trim());
  });

  return {
    imageUrl: imageUrl ?? PLACEHOLDER_IMAGE,
    height: toCm(bio.get("height")),
    weight: toKg(bio.get("weight")),
    reach: toCm(bio.get("reach")),
    isInactive: /not fighting|retired|released|inactive/i.test(
      bio.get("status") ?? ""
    ),
  };
};

/**
 * @description UFC 선수 페이지에서 사진과 신체 치수를 스크레이핑.
 * www.ufc.com → kr.ufc.com 순서로 시도하고 사진이 있는 페이지를 쓴다.
 * @param fighterName - 영문 파이터 이름 (예: "Khamzat Chimaev")
 * @returns 읽은 값. 두 페이지 모두 실패하면 placeholder 사진만 담긴 값
 */
export async function scrapeUfcAthlete(
  fighterName: string
): Promise<UfcAthlete> {
  const slug = nameToSlug(fighterName);
  let best: UfcAthlete = { imageUrl: PLACEHOLDER_IMAGE, isInactive: false };

  // Vercel 함수 리전이 US라 www.ufc.com 우선 (kr.ufc.com은 한국 사이트라 US IP에 403)
  const urls = [
    `https://www.ufc.com/athlete/${slug}`,
    `https://kr.ufc.com/athlete/${slug}`,
  ];

  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: CRAWLER_HEADERS,
        redirect: "follow",
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;

      best = parseUfcAthlete(await res.text());
      if (best.imageUrl !== PLACEHOLDER_IMAGE) return best;
    } catch {
      // 다음 URL 시도
    }
  }

  return best;
}

/**
 * @description UFC 선수 페이지에서 프로필 헤드샷 URL만 가져온다.
 * @param fighterName - 영문 파이터 이름 (예: "Khamzat Chimaev")
 * @returns 헤드샷 이미지 절대 URL. 실패 시 `/images/fighter-placeholder.png` 반환
 */
export const scrapeUfcFighterImage = async (
  fighterName: string
): Promise<string> => (await scrapeUfcAthlete(fighterName)).imageUrl;
