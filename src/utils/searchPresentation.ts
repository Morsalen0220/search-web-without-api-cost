import { SearchResult } from '../types.js';
import { fetchWebContent } from '../engines/web/index.js';

export interface DisplaySearchResult extends SearchResult {
    source: string;
    hostname: string;
}

export interface SearchSummary {
    headline: string;
    overview: string;
    highlights: string[];
}

export interface SearchGroup {
    id: string;
    label: string;
    count: number;
    items: DisplaySearchResult[];
}

export interface PresentedSearchResponse {
    results: DisplaySearchResult[];
    summary: SearchSummary;
    groups: SearchGroup[];
}

interface DeepEntityInsights {
    entities: string[];
    brands: string[];
}

const STOP_WORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'in', 'into', 'is', 'it',
    'latest', 'more', 'news', 'of', 'on', 'or', 'results', 'search', 'that', 'the', 'their', 'this',
    'to', 'today', 'top', 'update', 'updates', 'using', 'web', 'with', 'best', 'phones', 'phone', 'mobile',
    'mobiles', 'laptop', 'laptops', 'camera', 'cameras', 'review', 'reviews'
]);

const ENTITY_BLACKLIST = new Set([
    'Android', 'Apple', 'Best', 'Buying Guide', 'Guide', 'Latest', 'Mobile', 'News', 'Phone',
    'Phones', 'Review', 'Reviews', 'Smartphone', 'Smartphones', 'Top', 'Vs', 'World'
]);

const ENTITY_PART_BLACKLIST = new Set([
    'best', 'buy', 'guide', 'guides', 'latest', 'mobile', 'mobiles', 'phone', 'phones', 'pick', 'picks',
    'review', 'reviewed', 'reviews', 'smartphone', 'smartphones', 'tested', 'today', 'top'
]);

const KNOWN_BRANDS = [
    'Apple', 'Samsung', 'Google', 'OnePlus', 'Xiaomi', 'Redmi', 'Realme', 'Vivo', 'Oppo', 'Honor',
    'Motorola', 'Nothing', 'Nokia', 'Sony', 'Asus', 'Lenovo', 'Huawei', 'Infinix', 'Tecno', 'iPhone',
    'Pixel', 'Galaxy'
];

const CATEGORY_LABELS: Record<string, string> = {
    official: 'Official & Reference',
    news: 'News & Media',
    community: 'Community & Forums',
    developer: 'Developer & Technical',
    video: 'Video & Streaming',
    general: 'General Sources',
};

function decodeHtmlEntities(text: string): string {
    return text
        .replace(/&amp;/g, '&')
        .replace(/&#x27;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ');
}

function stripHtml(text: string): string {
    return text.replace(/<[^>]*>/g, ' ');
}

function cleanText(text: string): string {
    return decodeHtmlEntities(stripHtml(text)).replace(/\s+/g, ' ').trim();
}

function normalizeHostname(rawUrl: string): string {
    try {
        return new URL(rawUrl).hostname.replace(/^www\./, '');
    } catch {
        return '';
    }
}

function normalizeUrl(rawUrl: string): string {
    try {
        const url = new URL(rawUrl);
        url.hash = '';
        if (url.pathname.endsWith('/')) {
            url.pathname = url.pathname.slice(0, -1);
        }
        return url.toString();
    } catch {
        return rawUrl.trim();
    }
}

function categorizeResult(item: DisplaySearchResult): keyof typeof CATEGORY_LABELS {
    const host = item.hostname;

    if (host.endsWith('.gov') || host.endsWith('.edu') || host.includes('wikipedia') || host.includes('britannica')) {
        return 'official';
    }

    if (
        host.includes('news') ||
        host.includes('tribune') ||
        host.includes('star') ||
        host.includes('aljazeera') ||
        host.includes('reuters') ||
        host.includes('apnews') ||
        host.includes('prothomalo') ||
        host.includes('bbc') ||
        host.includes('cnn')
    ) {
        return 'news';
    }

    if (
        host.includes('reddit') ||
        host.includes('forum') ||
        host.includes('linux.do') ||
        host.includes('quora')
    ) {
        return 'community';
    }

    if (
        host.includes('github') ||
        host.includes('stackoverflow') ||
        host.includes('csdn') ||
        host.includes('juejin') ||
        host.includes('developer')
    ) {
        return 'developer';
    }

    if (host.includes('youtube') || host.includes('vimeo')) {
        return 'video';
    }

    return 'general';
}

function extractTopTerms(query: string, results: DisplaySearchResult[]): string[] {
    const queryTerms = new Set(cleanText(query).toLowerCase().split(/\s+/).filter(Boolean));
    const counts = new Map<string, number>();

    for (const item of results) {
        const text = `${item.title} ${item.description}`.toLowerCase();
        for (const token of text.split(/[^a-z0-9]+/i)) {
            if (token.length < 4 || STOP_WORDS.has(token) || queryTerms.has(token)) {
                continue;
            }
            counts.set(token, (counts.get(token) ?? 0) + 1);
        }
    }

    return [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([term]) => term);
}

function titleCase(term: string): string {
    return term.charAt(0).toUpperCase() + term.slice(1);
}

function formatList(items: string[], conjunction: 'and' | 'or' = 'and'): string {
    const cleanItems = items.filter(Boolean);
    if (cleanItems.length === 0) return '';
    if (cleanItems.length === 1) return cleanItems[0];
    if (cleanItems.length === 2) return `${cleanItems[0]} ${conjunction} ${cleanItems[1]}`;
    return `${cleanItems.slice(0, -1).join(', ')}, ${conjunction} ${cleanItems.at(-1)}`;
}

function getQueryIntent(query: string): 'news' | 'howto' | 'compare' | 'general' {
    const normalized = query.toLowerCase();

    if (/\b(news|latest|today|update|updates|headline|headlines)\b/.test(normalized)) {
        return 'news';
    }

    if (/\b(how|guide|tutorial|install|setup|fix|configure)\b/.test(normalized)) {
        return 'howto';
    }

    if (/\b(vs|versus|compare|comparison|best)\b/.test(normalized)) {
        return 'compare';
    }

    return 'general';
}

function isListStyleQuery(query: string): boolean {
    return /\b(top|best|under|budget|ranked|ranking|list|vs|versus)\b/i.test(query) || /\b\d+\b/.test(query);
}

function normalizeEntity(entity: string): string {
    return entity
        .replace(/^(a|an|the)\s+/i, '')
        .replace(/\b(is|are|was|were|remains|remain|offers|beats|wins|uses|running|with|for|from|that)\b.*$/i, '')
        .replace(/[.!?].*$/, '')
        .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9+]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function isUsableEntity(entity: string): boolean {
    const words = entity.split(/\s+/);
    if (words.length < 1 || words.length > 5) {
        return false;
    }

    if (ENTITY_BLACKLIST.has(entity)) {
        return false;
    }

    if (/[.!?]/.test(entity)) {
        return false;
    }

    const blockedPartCount = words.filter((word) => ENTITY_PART_BLACKLIST.has(word.toLowerCase())).length;
    if (blockedPartCount > 0) {
        return false;
    }

    const hasBrand = words.some((word) => KNOWN_BRANDS.includes(word));
    const hasModelLikeSignal = /\d/.test(entity) || /\b(Pro|Plus|Ultra|Max|Mini|Edge|Note|Fold|Flip)\b/.test(entity);
    if (!hasBrand && !hasModelLikeSignal) {
        return false;
    }

    return true;
}

function extractEntitiesFromText(text: string): string[] {
    const normalizedText = cleanText(text);
    const candidates = new Set<string>();

    const brandPattern = new RegExp(`\\b(?:${KNOWN_BRANDS.join('|')})\\s+[A-Za-z0-9+.-]+(?:\\s+[A-Za-z0-9+.-]+){0,3}`, 'g');
    for (const match of normalizedText.matchAll(brandPattern)) {
        const entity = normalizeEntity(match[0]);
        if (entity && isUsableEntity(entity)) {
            candidates.add(entity);
        }
    }

    const titleSegments = normalizedText.split(/\s[-|:]\s|,\s|\s\/\s/);
    for (const segment of titleSegments) {
        const entity = normalizeEntity(segment);
        const words = entity.split(/\s+/);
        const hasSignal = /\d/.test(entity) || words.some((word) => KNOWN_BRANDS.includes(word));
        if (
            hasSignal &&
            words.length >= 2 &&
            words.length <= 5 &&
            isUsableEntity(entity)
        ) {
            candidates.add(entity);
        }
    }

    return [...candidates];
}

function extractTopBrands(results: DisplaySearchResult[]): string[] {
    const counts = new Map<string, number>();

    for (const item of results) {
        const text = `${item.title} ${item.description}`;
        for (const brand of KNOWN_BRANDS) {
            const pattern = new RegExp(`\\b${brand}\\b`, 'i');
            if (pattern.test(text)) {
                counts.set(brand, (counts.get(brand) ?? 0) + 1);
            }
        }
    }

    return [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([brand]) => brand);
}

function extractTopEntities(query: string, results: DisplaySearchResult[]): string[] {
    const queryTerms = new Set(cleanText(query).toLowerCase().split(/\s+/).filter(Boolean));
    const scores = new Map<string, number>();

    for (const item of results) {
        const text = `${item.title} ${item.description}`;
        for (const entity of extractEntitiesFromText(text)) {
            const normalized = entity.toLowerCase();
            if (queryTerms.has(normalized) || normalized.length < 4) {
                continue;
            }

            let score = scores.get(entity) ?? 0;
            score += item.title.includes(entity) ? 3 : 1;
            if (/\d/.test(entity)) {
                score += 2;
            }
            if (KNOWN_BRANDS.some((brand) => entity.startsWith(brand) || entity.includes(` ${brand} `))) {
                score += 2;
            }
            scores.set(entity, score);
        }
    }

    return [...scores.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([entity]) => entity);
}

function scoreEntities(query: string, texts: string[]): string[] {
    const queryTerms = new Set(cleanText(query).toLowerCase().split(/\s+/).filter(Boolean));
    const scores = new Map<string, number>();

    for (const text of texts) {
        for (const entity of extractEntitiesFromText(text)) {
            const normalized = entity.toLowerCase();
            if (queryTerms.has(normalized) || normalized.length < 4) {
                continue;
            }

            let score = scores.get(entity) ?? 0;
            score += 2;
            if (/\d/.test(entity)) {
                score += 3;
            }
            if (KNOWN_BRANDS.some((brand) => entity.startsWith(brand) || entity.includes(` ${brand} `))) {
                score += 2;
            }
            scores.set(entity, score);
        }
    }

    return [...scores.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([entity]) => entity);
}

function scoreBrands(texts: string[]): string[] {
    const counts = new Map<string, number>();

    for (const text of texts) {
        for (const brand of KNOWN_BRANDS) {
            const pattern = new RegExp(`\\b${brand}\\b`, 'i');
            if (pattern.test(text)) {
                counts.set(brand, (counts.get(brand) ?? 0) + 1);
            }
        }
    }

    return [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([brand]) => brand);
}

function getLeadSourceLine(intent: ReturnType<typeof getQueryIntent>, topSources: string[], topGroup?: SearchGroup): string {
    const formattedSources = formatList(topSources.slice(0, 4));
    const groupLabel = topGroup?.label.toLowerCase() ?? 'mixed sources';

    if (!formattedSources) {
        return `The result set leans toward ${groupLabel}.`;
    }

    if (intent === 'news') {
        return `Most of the visible coverage comes from ${formattedSources}.`;
    }

    if (intent === 'howto') {
        return `The clearest guidance appears to come from ${formattedSources}.`;
    }

    if (intent === 'compare') {
        return `The comparison-style results are led by ${formattedSources}.`;
    }

    return `The top results are led by ${formattedSources}.`;
}

function getIntentOverview(intent: ReturnType<typeof getQueryIntent>, query: string, resultCount: number, topGroup?: SearchGroup): string {
    const groupLabel = topGroup?.label.toLowerCase() ?? 'mixed sources';

    if (intent === 'news') {
        return `For "${query}", the strongest results are current-information sources, with ${resultCount} cleaned links mostly clustered around ${groupLabel}.`;
    }

    if (intent === 'howto') {
        return `For "${query}", the results are leaning toward practical guidance and reference material, with ${resultCount} cleaned links grouped around ${groupLabel}.`;
    }

    if (intent === 'compare') {
        return `For "${query}", the results look comparison-heavy, with ${resultCount} cleaned links gathered mostly from ${groupLabel}.`;
    }

    return `For "${query}", the result set is now reduced to ${resultCount} cleaned links and arranged around the most relevant source types.`;
}

function buildSummary(query: string, engines: string[], results: DisplaySearchResult[], groups: SearchGroup[]): SearchSummary {
    if (results.length === 0) {
        return {
            headline: `No clear results found for "${query}".`,
            overview: 'Try a different keyword, broader topic, or another search engine.',
            highlights: [
                'No usable results were returned.',
                `Searched using ${engines.join(', ')}.`,
            ],
        };
    }

    const intent = getQueryIntent(query);
    const topGroup = groups[0];
    const topSources = [...new Set(results.slice(0, 3).map((item) => item.source || item.hostname))];
    const topTerms = extractTopTerms(query, results);
    const topEntities = extractTopEntities(query, results);
    const topBrands = extractTopBrands(results);
    const categoryLine = formatList(groups.slice(0, 3).map((group) => group.label));
    const enginesLine = formatList(engines.map((engine) => titleCase(engine)));
    const leadSourceLine = getLeadSourceLine(intent, topSources, topGroup);
    const intentOverview = getIntentOverview(intent, query, results.length, topGroup);
    const repeatedThemes = topTerms.length > 0 ? topTerms.map(titleCase) : [];
    const highlightLines = [
        leadSourceLine,
        repeatedThemes.length > 0
            ? `The repeated terms across titles and snippets point to ${formatList(repeatedThemes, 'and')}.`
            : `The coverage is spread across ${categoryLine || 'several source types'} rather than one repeated theme.`,
        topGroup
            ? `${topGroup.label} appears to be the dominant bucket, with ${topGroup.count} of the top cleaned results.`
            : 'No single source category dominates the result set.',
    ];

    if (isListStyleQuery(query) && topEntities.length > 0) {
        return {
            headline: `For "${query}", these names show up most often in the top results: ${formatList(topEntities)}.`,
            overview: `${intentOverview} Across the visible pages, the strongest repeated names point to ${formatList(topEntities.slice(0, 3))}. Search coverage came through ${enginesLine}.`,
            highlights: [
                `Likely top picks from the result set: ${formatList(topEntities)}.`,
                repeatedThemes.length > 0
                    ? `Common decision themes include ${formatList(repeatedThemes, 'and')}.`
                    : leadSourceLine,
                topGroup
                    ? `${topGroup.label} still dominates the page mix, with ${topGroup.count} cleaned results in that bucket.`
                    : 'The result set remains spread across several source types.',
            ],
        };
    }

    if (isListStyleQuery(query) && topBrands.length > 0) {
        return {
            headline: `For "${query}", the strongest repeated brands in the top results are ${formatList(topBrands)}.`,
            overview: `${intentOverview} The result set is mostly ranking pages, and the names repeated most consistently are ${formatList(topBrands.slice(0, 3))}. Search coverage came through ${enginesLine}.`,
            highlights: [
                `Brand names mentioned most often: ${formatList(topBrands)}.`,
                repeatedThemes.length > 0
                    ? `Common decision themes include ${formatList(repeatedThemes, 'and')}.`
                    : leadSourceLine,
                topGroup
                    ? `${topGroup.label} still dominates the page mix, with ${topGroup.count} cleaned results in that bucket.`
                    : 'The result set remains spread across several source types.',
            ],
        };
    }

    return {
        headline: `Here is the clearest non-AI reading of the top results for "${query}".`,
        overview: `${intentOverview} Search coverage came through ${enginesLine}.`,
        highlights: highlightLines,
    };
}

export function presentSearchResults(query: string, engines: string[], results: SearchResult[]): PresentedSearchResponse {
    const seen = new Set<string>();
    const cleaned: DisplaySearchResult[] = [];

    for (const item of results) {
        const normalizedUrl = normalizeUrl(item.url);
        if (!normalizedUrl || seen.has(normalizedUrl)) {
            continue;
        }
        seen.add(normalizedUrl);

        const hostname = normalizeHostname(normalizedUrl);
        cleaned.push({
            ...item,
            url: normalizedUrl,
            title: cleanText(item.title),
            description: cleanText(item.description),
            source: cleanText(item.source) || hostname,
            hostname,
        });
    }

    const grouped = new Map<string, DisplaySearchResult[]>();
    for (const item of cleaned) {
        const category = categorizeResult(item);
        const bucket = grouped.get(category) ?? [];
        bucket.push(item);
        grouped.set(category, bucket);
    }

    const groups: SearchGroup[] = [...grouped.entries()]
        .map(([id, items]) => ({
            id,
            label: CATEGORY_LABELS[id] ?? CATEGORY_LABELS.general,
            count: items.length,
            items,
        }))
        .sort((a, b) => b.count - a.count);

    return {
        results: cleaned,
        groups,
        summary: buildSummary(query, engines, cleaned, groups),
    };
}

export async function enhanceListStyleSummary(query: string, response: PresentedSearchResponse): Promise<PresentedSearchResponse> {
    if (!isListStyleQuery(query) || response.results.length === 0) {
        return response;
    }

    const texts: string[] = [];
    for (const item of response.results.slice(0, 3)) {
        try {
            const fetched = await fetchWebContent(item.url, 12000);
            texts.push(fetched.title);
            texts.push(fetched.content);
        } catch {
            // Ignore individual fetch failures and fall back to search snippets.
        }
    }

    if (texts.length === 0) {
        return response;
    }

    const deepEntities = scoreEntities(query, texts);
    const deepBrands = scoreBrands(texts);
    const topGroup = response.groups[0];

    if (deepEntities.length > 0) {
        response.summary = {
            headline: `For "${query}", the top pages most often point to ${formatList(deepEntities)}.`,
            overview: `After reading the leading result pages, the names that appear most consistently are ${formatList(deepEntities.slice(0, 3))}. This is a stronger signal than snippets alone.`,
            highlights: [
                `Likely picks mentioned across the ranking pages: ${formatList(deepEntities)}.`,
                deepBrands.length > 0
                    ? `The most repeated brands across those pages are ${formatList(deepBrands)}.`
                    : response.summary.highlights[1],
                topGroup
                    ? `${topGroup.label} still dominates the result mix, with ${topGroup.count} cleaned results in that bucket.`
                    : response.summary.highlights[2],
            ],
        };
        return response;
    }

    if (deepBrands.length > 0) {
        response.summary = {
            headline: `For "${query}", the top pages repeat these brands most often: ${formatList(deepBrands)}.`,
            overview: `After checking the leading result pages, the strongest repeated brand signals are ${formatList(deepBrands.slice(0, 3))}. The pages are still mostly comparison-style ranking articles.`,
            highlights: [
                `Most repeated brands across the fetched pages: ${formatList(deepBrands)}.`,
                response.summary.highlights[1],
                response.summary.highlights[2],
            ],
        };
    }

    return response;
}
