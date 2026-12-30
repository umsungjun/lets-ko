export interface NewsArticle {
  title: string;
  link: string;
  source: string;
  pubDate: string;
}

export const SEARCH_QUERY = "고석현";
const MAX_RESULTS = 9;

/**
 * @description Google 뉴스 RSS에서 고석현 기사를 읽는다. 실패하면 빈 배열.
 * @param limit - 최대 기사 수. RSS는 최신순이 아니라서 지목한 상대를 찾을 때는 넉넉히 읽는다
 * @returns 기사 목록 (RSS 순서)
 */
export async function fetchNews(limit = MAX_RESULTS): Promise<NewsArticle[]> {
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(SEARCH_QUERY)}&hl=ko&gl=KR&ceid=KR:ko`;

    const res = await fetch(url, { next: { revalidate: 86400 } });

    if (!res.ok) {
      return [];
    }

    const xml = await res.text();
    const articles: NewsArticle[] = [];

    const itemRegex = /<item>([\s\S]*?)<\/item>/g;
    let match;

    while ((match = itemRegex.exec(xml)) !== null && articles.length < limit) {
      const itemXml = match[1];

      const title = itemXml.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "";
      const link = itemXml.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? "";
      const source =
        itemXml.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] ?? "";
      const pubDate =
        itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? "";

      if (title && link) {
        articles.push({
          title: decodeHtmlEntities(title),
          link,
          source: decodeHtmlEntities(source),
          pubDate,
        });
      }
    }

    return articles;
  } catch {
    return [];
  }
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}
