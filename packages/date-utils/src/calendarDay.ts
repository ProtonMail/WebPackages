import { MS_PER_DAY } from "./constants.ts";

/** A day of the calendar, with no time zone. `month` is 1 to 12. */
export interface CalendarDay {
    year: number;
    month: number;
    day: number;
}

/** The day `days` after `day` (before when negative). Handles month and year boundaries and leap days. */
export const addDays = (
    { year, month, day }: CalendarDay,
    days: number,
): CalendarDay => {
    const date = new Date(Date.UTC(year, month - 1, day + days));
    return {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
    };
};

/** The day before `day`. */
export const previousDay = (day: CalendarDay): CalendarDay => addDays(day, -1);

/**
 * The number of days from 1970-01-01 to `day` (negative before). Subtract two
 * of them to count the days between two days.
 */
export const dayNumber = ({ year, month, day }: CalendarDay): number =>
    Date.UTC(year, month - 1, day) / MS_PER_DAY;
