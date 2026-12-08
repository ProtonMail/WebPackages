import { describe, it, expect } from "vitest";
import { addDays, dayNumber, previousDay } from "./calendarDay.ts";

const day = (year: number, month: number, d: number) => ({
    year,
    month,
    day: d,
});

describe("calendarDay", () => {
    describe("previousDay", () => {
        it("returns the day before within a month", () => {
            expect(previousDay(day(2026, 5, 15))).toEqual(day(2026, 5, 14));
        });

        it("crosses a month boundary", () => {
            expect(previousDay(day(2026, 3, 1))).toEqual(day(2026, 2, 28));
        });

        it("crosses a year boundary", () => {
            expect(previousDay(day(2026, 1, 1))).toEqual(day(2025, 12, 31));
        });

        it("returns the leap day after a leap year's 1 March", () => {
            expect(previousDay(day(2024, 3, 1))).toEqual(day(2024, 2, 29));
        });
    });

    describe("addDays", () => {
        it("returns the same day for 0", () => {
            expect(addDays(day(2026, 5, 15), 0)).toEqual(day(2026, 5, 15));
        });

        it("adds days within a month", () => {
            expect(addDays(day(2026, 5, 15), 3)).toEqual(day(2026, 5, 18));
        });

        it("crosses a month boundary forward", () => {
            expect(addDays(day(2026, 1, 31), 1)).toEqual(day(2026, 2, 1));
        });

        it("crosses a year boundary forward", () => {
            expect(addDays(day(2025, 12, 31), 1)).toEqual(day(2026, 1, 1));
        });

        it("crosses a year boundary backward", () => {
            expect(addDays(day(2026, 1, 1), -1)).toEqual(day(2025, 12, 31));
        });

        it("goes through the leap day of a leap year", () => {
            expect(addDays(day(2024, 2, 28), 1)).toEqual(day(2024, 2, 29));
            expect(addDays(day(2024, 2, 28), 2)).toEqual(day(2024, 3, 1));
        });

        it("skips the 29th of February in a non-leap year", () => {
            expect(addDays(day(2026, 2, 28), 1)).toEqual(day(2026, 3, 1));
        });

        it("treats 1900 as a non-leap year and 2000 as a leap year", () => {
            expect(addDays(day(1900, 2, 28), 1)).toEqual(day(1900, 3, 1));
            expect(addDays(day(2000, 2, 28), 1)).toEqual(day(2000, 2, 29));
        });

        it("adds a whole year of days", () => {
            expect(addDays(day(2026, 1, 1), 365)).toEqual(day(2027, 1, 1));
            expect(addDays(day(2024, 1, 1), 366)).toEqual(day(2025, 1, 1));
        });
    });

    describe("dayNumber", () => {
        it("is 0 on 1970-01-01", () => {
            expect(dayNumber(day(1970, 1, 1))).toBe(0);
        });

        it("is negative before 1970-01-01", () => {
            expect(dayNumber(day(1969, 12, 31))).toBe(-1);
        });

        it("increases by 1 from one day to the next", () => {
            expect(
                dayNumber(day(2026, 3, 1)) - dayNumber(day(2026, 2, 28)),
            ).toBe(1);
        });

        it("counts the leap day", () => {
            expect(
                dayNumber(day(2024, 3, 1)) - dayNumber(day(2024, 2, 28)),
            ).toBe(2);
        });

        it("counts the days across a year boundary", () => {
            expect(
                dayNumber(day(2026, 1, 1)) - dayNumber(day(2025, 12, 31)),
            ).toBe(1);
            expect(
                dayNumber(day(2025, 1, 1)) - dayNumber(day(2024, 1, 1)),
            ).toBe(366);
        });
    });
});
