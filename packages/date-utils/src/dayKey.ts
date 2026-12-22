import { MS_PER_DAY } from "./constants.ts";

// A day key is a day as a `YYYY-MM-DD` string, with no time zone: the way
// all-day events store their dates, at UTC midnight.

/** UTC midnight of `dayKey`. */
export const parseDayKey = (dayKey: string): Date =>
    new Date(`${dayKey}T00:00:00Z`);

/** The `YYYY-MM-DD` of the UTC day `date` is in. */
export const toDayKey = (date: Date): string => date.toISOString().slice(0, 10);

/** The day `days` after `dayKey` (before when negative). */
export const addDaysToDayKey = (dayKey: string, days: number): string =>
    toDayKey(new Date(parseDayKey(dayKey).getTime() + days * MS_PER_DAY));

/** The number of days from `from` to `to` (negative when `to` is earlier). */
export const daysBetweenDayKeys = (from: string, to: string): number =>
    Math.round(
        (parseDayKey(to).getTime() - parseDayKey(from).getTime()) / MS_PER_DAY,
    );
