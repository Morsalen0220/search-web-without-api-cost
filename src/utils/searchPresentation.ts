import { SearchResult } from '../types.js';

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

const STOP_WORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'in', 'into', 'is', 'it',
    'latest', 'more', 'news', 'of', 'on', 'or', 'results', 'search', 'that', 'the', 'their', 'this',
    'to', 'today', 'top', 'update', 'updates', 'using', 'web', 'with'
]);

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

    const topSources = [...new Set(results.slice(0, 3).map((item) => item.source || item.hostname))];
    const topTerms = extractTopTerms(query, results);
    const categoryLine = groups.slice(0, 3).map((group) => group.label).join(', ');

    return {
        headline: `Top results for "${query}" are now organized into readable groups.`,
        overview: `Found ${results.length} cleaned result(s) from ${engines.join(', ')}. The strongest coverage comes from ${categoryLine || 'mixed sources'}.`,
        highlights: [
            topSources.length > 0 ? `Most visible sources: ${topSources.join(', ')}.` : 'Sources vary across the result set.',
            topTerms.length > 0 ? `Repeated themes: ${topTerms.join(', ')}.` : 'Themes are spread across multiple source types.',
            'Duplicates were removed and descriptions were cleaned for easier reading.',
        ],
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
