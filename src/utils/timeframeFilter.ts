import { SearchResult } from '../types.js';

export interface TimeframeFilterResult {
    results: SearchResult[];
    timeframeMonths: number;
    cutoffDate: string | null;
    datedResultCount: number;
    undatedResultCount: number;
    filteredOutCount: number;
}

const MONTHS: Record<string, number> = {
    january: 0,
    february: 1,
    march: 2,
    april: 3,
    may: 4,
    june: 5,
    july: 6,
    august: 7,
    september: 8,
    october: 9,
    november: 10,
    december: 11,
    jan: 0,
    feb: 1,
    mar: 2,
    apr: 3,
    jun: 5,
    jul: 6,
    aug: 7,
    sep: 8,
    sept: 8,
    oct: 9,
    nov: 10,
    dec: 11,
};

function isValidDateParts(year: number, month: number, day: number): boolean {
    if (year < 2000 || year > 2100 || month < 0 || month > 11 || day < 1 || day > 31) {
        return false;
    }

    const date = new Date(Date.UTC(year, month, day));
    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month &&
        date.getUTCDate() === day
    );
}

function toUtcDate(year: number, month: number, day: number): Date | null {
    if (!isValidDateParts(year, month, day)) {
        return null;
    }
    return new Date(Date.UTC(year, month, day));
}

function extractDateFromText(text: string): Date | null {
    const normalized = text.replace(/_/g, ' ');

    const isoMatch = normalized.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
    if (isoMatch) {
        return toUtcDate(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    }

    const monthNameMatch = normalized.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2}),?\s+(20\d{2})\b/i);
    if (monthNameMatch) {
        const month = MONTHS[monthNameMatch[1].toLowerCase()];
        return toUtcDate(Number(monthNameMatch[3]), month, Number(monthNameMatch[2]));
    }

    const reverseMonthMatch = normalized.match(/\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(20\d{2})\b/i);
    if (reverseMonthMatch) {
        const month = MONTHS[reverseMonthMatch[2].toLowerCase()];
        return toUtcDate(Number(reverseMonthMatch[3]), month, Number(reverseMonthMatch[1]));
    }

    return null;
}

function extractResultDate(result: SearchResult): Date | null {
    const candidates = [
        result.title,
        result.description,
        result.url,
    ];

    for (const candidate of candidates) {
        const date = extractDateFromText(candidate);
        if (date) {
            return date;
        }
    }

    return null;
}

function subtractMonths(date: Date, months: number): Date {
    const next = new Date(date.getTime());
    next.setUTCMonth(next.getUTCMonth() - months);
    return next;
}

export function filterResultsByTimeframe(
    results: SearchResult[],
    timeframeMonths: number,
    now: Date = new Date(),
): TimeframeFilterResult {
    if (timeframeMonths <= 0) {
        return {
            results,
            timeframeMonths: 0,
            cutoffDate: null,
            datedResultCount: 0,
            undatedResultCount: results.length,
            filteredOutCount: 0,
        };
    }

    const cutoff = subtractMonths(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())), timeframeMonths);
    const kept: SearchResult[] = [];
    let datedResultCount = 0;
    let undatedResultCount = 0;
    let filteredOutCount = 0;

    for (const result of results) {
        const extractedDate = extractResultDate(result);
        if (!extractedDate) {
          undatedResultCount += 1;
          kept.push(result);
          continue;
        }

        datedResultCount += 1;
        if (extractedDate >= cutoff) {
            kept.push(result);
        } else {
            filteredOutCount += 1;
        }
    }

    return {
        results: kept,
        timeframeMonths,
        cutoffDate: cutoff.toISOString().slice(0, 10),
        datedResultCount,
        undatedResultCount,
        filteredOutCount,
    };
}
