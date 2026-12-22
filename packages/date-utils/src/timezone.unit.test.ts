import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    addDaysUTC,
    calendarDayOffset,
    dateFromZonedParts,
    deviceTodayAsUTCMidnight,
    formatUtcOffsetMinutes,
    fromWallMinutes,
    getGMTOffset,
    getHourInTimezone,
    getMinutesSinceMidnightInTimezone,
    getSlotDateFromTime,
    getStartOfZonedDay,
    getTimezoneCity,
    getTimezoneOffsetFromUtcMinutes,
    getTimezoneShortLabel,
    getToday,
    getWeekdayInTimezone,
    getYearInZone,
    getZonedParts,
    isNowWeekend,
    isToday,
    toDeviceLocalDay,
    toDeviceLocalMidnight,
    toWallMinutes,
} from "./timezone";

describe("timezone helpers", () => {
    describe("getGMTOffset", () => {
        it("returns a GMT offset string for a valid timezone", () => {
            expect(getGMTOffset(new Date("2026-01-15T00:00:00Z"), "UTC")).toBe(
                "GMT+0",
            );
        });

        it("returns a positive offset", () => {
            // Europe/Vilnius is EEST (UTC+3) during summer
            expect(
                getGMTOffset(
                    new Date("2026-07-01T00:00:00Z"),
                    "Europe/Vilnius",
                ),
            ).toBe("GMT+3");
        });

        it("returns a negative offset", () => {
            // America/New_York is EDT (UTC-4) during summer
            expect(
                getGMTOffset(
                    new Date("2026-07-01T00:00:00Z"),
                    "America/New_York",
                ),
            ).toBe("GMT-4");
        });

        it("reflects DST change: America/New_York is GMT-5 in winter and GMT-4 in summer", () => {
            expect(
                getGMTOffset(
                    new Date("2026-01-15T00:00:00Z"),
                    "America/New_York",
                ),
            ).toBe("GMT-5");
            expect(
                getGMTOffset(
                    new Date("2026-07-15T00:00:00Z"),
                    "America/New_York",
                ),
            ).toBe("GMT-4");
        });
    });

    describe("getSlotDateFromTime", () => {
        it("returns midnight for slot 0 in UTC", () => {
            const result = getSlotDateFromTime(
                0,
                "UTC",
                new Date("2026-06-16T12:00:00Z"),
            );
            expect(result.toISOString()).toBe("2026-06-16T00:00:00.000Z");
        });

        it("returns 1:00 AM for a 1-hour slot in UTC", () => {
            const result = getSlotDateFromTime(
                3_600_000,
                "UTC",
                new Date("2026-06-16T12:00:00Z"),
            );
            expect(result.toISOString()).toBe("2026-06-16T01:00:00.000Z");
        });

        it("accounts for a positive UTC offset (Pacific/Kiritimati, UTC+14)", () => {
            // refDate 2026-06-16T12:00:00Z = June 17 02:00 in Kiritimati
            // → midnight June 17 Kiritimati = 2026-06-16T10:00:00Z
            // → 1:00 AM Kiritimati = 2026-06-16T11:00:00Z
            const result = getSlotDateFromTime(
                3_600_000,
                "Pacific/Kiritimati",
                new Date("2026-06-16T12:00:00Z"),
            );
            expect(result.toISOString()).toBe("2026-06-16T11:00:00.000Z");
        });

        it("accounts for a negative UTC offset (America/Araguaina, UTC-3)", () => {
            // refDate 2026-06-16T12:00:00Z = June 16 09:00 in Araguaina
            // → midnight June 16 Araguaina = 2026-06-16T03:00:00Z
            // → 1:00 AM Araguaina = 2026-06-16T04:00:00Z
            const result = getSlotDateFromTime(
                3_600_000,
                "America/Araguaina",
                new Date("2026-06-16T12:00:00Z"),
            );
            expect(result.toISOString()).toBe("2026-06-16T04:00:00.000Z");
        });

        it("uses the calendar day of refDate in the target timezone, not the UTC day", () => {
            // 2026-06-16T23:00:00Z is June 16 UTC but already June 17 in Kiritimati (+14)
            // → midnight June 17 Kiritimati = 2026-06-16T10:00:00Z
            const result = getSlotDateFromTime(
                0,
                "Pacific/Kiritimati",
                new Date("2026-06-16T23:00:00Z"),
            );
            expect(result.toISOString()).toBe("2026-06-16T10:00:00.000Z");
        });
    });

    describe("formatUtcOffsetMinutes", () => {
        it("returns GMT+0 for zero minutes", () => {
            expect(formatUtcOffsetMinutes(0)).toBe("GMT+0");
        });

        it("formats a positive whole-hour offset", () => {
            expect(formatUtcOffsetMinutes(180)).toBe("GMT+3");
        });

        it("formats a negative whole-hour offset", () => {
            expect(formatUtcOffsetMinutes(-240)).toBe("GMT-4");
        });

        it("formats a positive non-whole-hour offset", () => {
            expect(formatUtcOffsetMinutes(330)).toBe("GMT+5:30");
        });

        it("formats a negative non-whole-hour offset", () => {
            expect(formatUtcOffsetMinutes(-210)).toBe("GMT-3:30");
        });

        it("pads single-digit remaining minutes", () => {
            expect(formatUtcOffsetMinutes(305)).toBe("GMT+5:05");
        });
    });

    describe("getTimezoneCity", () => {
        it("returns the city for a single-segment timezone path", () => {
            expect(getTimezoneCity("Europe/London")).toBe("London");
        });

        it("replaces underscores with spaces", () => {
            expect(getTimezoneCity("Asia/Ho_Chi_Minh")).toBe("Ho Chi Minh");
        });

        it("returns the last segment for a deep timezone path", () => {
            expect(getTimezoneCity("America/Argentina/La_Rioja")).toBe(
                "La Rioja",
            );
        });

        it("handles UTC with no slash", () => {
            expect(getTimezoneCity("UTC")).toBe("UTC");
        });
    });

    describe("getTimezoneShortLabel", () => {
        it("returns first 3 chars for a single-word city", () => {
            expect(getTimezoneShortLabel("Europe/London")).toBe("Lon");
        });

        it("returns acronym for a multi-word city", () => {
            expect(getTimezoneShortLabel("Asia/Ho_Chi_Minh")).toBe("HCM");
        });

        it("returns acronym for a two-word city in a deep path", () => {
            expect(getTimezoneShortLabel("America/Argentina/La_Rioja")).toBe(
                "LR",
            );
        });

        it("handles UTC with no slash", () => {
            expect(getTimezoneShortLabel("UTC")).toBe("UTC");
        });
    });

    describe("getZonedParts", () => {
        const locale = "en-US";

        it("decomposes a UTC instant into correct calendar parts", () => {
            const date = new Date("2026-05-12T15:30:45Z");
            const parts = getZonedParts(date, locale, "UTC");
            expect(parts).toEqual({
                year: 2026,
                month: 5,
                day: 12,
                hours: 15,
                minutes: 30,
                seconds: 45,
            });
        });

        it("reflects the wall clock in a timezone ahead of UTC", () => {
            // UTC 2026-05-12T22:00:00Z = May 13 07:00 in Asia/Tokyo (UTC+9)
            const date = new Date("2026-05-12T22:00:00Z");
            const parts = getZonedParts(date, locale, "Asia/Tokyo");
            expect(parts.year).toBe(2026);
            expect(parts.month).toBe(5);
            expect(parts.day).toBe(13);
            expect(parts.hours).toBe(7); // UTC+9
        });

        it("reflects the wall clock in a timezone behind UTC", () => {
            // UTC 2026-05-12T02:00:00Z = May 11 21:00 in America/New_York (UTC-5 in winter, but May = UTC-4)
            const date = new Date("2026-05-12T02:00:00Z");
            const parts = getZonedParts(date, locale, "America/New_York");
            expect(parts.year).toBe(2026);
            expect(parts.month).toBe(5);
            expect(parts.day).toBe(11);
            expect(parts.hours).toBe(22); // UTC-4 in May
        });

        it("normalises hour 24 to 0 at midnight", () => {
            // Some JS engines emit "24" for midnight; test the normalisation path
            // by picking a midnight UTC instant and checking hours is 0.
            const date = new Date("2026-05-12T00:00:00Z");
            const parts = getZonedParts(date, locale, "UTC");
            expect(parts.hours).toBe(0);
        });
    });

    describe("dateFromZonedParts", () => {
        const locale = "en-US";

        it("round-trips through getZonedParts in UTC", () => {
            const result = dateFromZonedParts(
                2026,
                5,
                12,
                15,
                30,
                locale,
                "UTC",
            );
            const parts = getZonedParts(result, locale, "UTC");
            expect(parts.year).toBe(2026);
            expect(parts.month).toBe(5);
            expect(parts.day).toBe(12);
            expect(parts.hours).toBe(15);
            expect(parts.minutes).toBe(30);
        });

        it("round-trips through getZonedParts in a positive-offset timezone", () => {
            const result = dateFromZonedParts(
                2026,
                5,
                13,
                8,
                0,
                locale,
                "Asia/Tokyo",
            );
            const parts = getZonedParts(result, locale, "Asia/Tokyo");
            expect(parts.year).toBe(2026);
            expect(parts.month).toBe(5);
            expect(parts.day).toBe(13);
            expect(parts.hours).toBe(8);
            expect(parts.minutes).toBe(0);
        });

        it("round-trips through getZonedParts in a negative-offset timezone", () => {
            const result = dateFromZonedParts(
                2026,
                5,
                11,
                22,
                0,
                locale,
                "America/New_York",
            );
            const parts = getZonedParts(result, locale, "America/New_York");
            expect(parts.year).toBe(2026);
            expect(parts.month).toBe(5);
            expect(parts.day).toBe(11);
            expect(parts.hours).toBe(22);
            expect(parts.minutes).toBe(0);
        });

        it("resolves correctly across a DST spring-forward boundary", () => {
            // America/New_York springs forward at 2026-03-08T02:00 local → 03:00
            // 02:30 doesn't exist; dateFromZonedParts should resolve to 03:30 (post-gap)
            const result = dateFromZonedParts(
                2026,
                3,
                8,
                2,
                30,
                locale,
                "America/New_York",
            );
            const parts = getZonedParts(result, locale, "America/New_York");
            // The requested wall-clock time falls in the gap, so the resolved hour
            // will be shifted into valid territory (03:30).
            expect(parts.day).toBe(8);
            expect(parts.minutes).toBe(30);
        });
    });

    describe("calendarDayOffset", () => {
        const locale = "en-US";

        it("returns 0 when both dates fall on the same calendar day", () => {
            const date = new Date("2026-05-12T10:00:00Z");
            const dateToCompare = new Date("2026-05-12T20:00:00Z");
            expect(calendarDayOffset(date, dateToCompare, locale, "UTC")).toBe(
                0,
            );
        });

        it("returns 1 when dateToCompare is one day ahead", () => {
            const date = new Date("2026-05-12T10:00:00Z");
            const dateToCompare = new Date("2026-05-13T10:00:00Z");
            expect(calendarDayOffset(date, dateToCompare, locale, "UTC")).toBe(
                1,
            );
        });

        it("returns a negative value when dateToCompare is before date", () => {
            const date = new Date("2026-05-12T10:00:00Z");
            const dateToCompare = new Date("2026-05-11T10:00:00Z");
            expect(calendarDayOffset(date, dateToCompare, locale, "UTC")).toBe(
                -1,
            );
        });

        it("returns the correct offset for multiple days apart", () => {
            const date = new Date("2026-05-10T10:00:00Z");
            const dateToCompare = new Date("2026-05-15T10:00:00Z");
            expect(calendarDayOffset(date, dateToCompare, locale, "UTC")).toBe(
                5,
            );
        });

        it("uses the timezone to determine the calendar day boundary", () => {
            // UTC 2026-05-12T23:00:00Z = May 12 in UTC, but May 12 19:00 in America/New_York (UTC-4)
            // UTC 2026-05-13T01:00:00Z = May 13 in UTC, but May 12 21:00 in America/New_York
            // In UTC: different days (offset = 1); in New York: same day (offset = 0)
            const date = new Date("2026-05-12T23:00:00Z");
            const dateToCompare = new Date("2026-05-13T01:00:00Z");
            expect(calendarDayOffset(date, dateToCompare, locale, "UTC")).toBe(
                1,
            );
            expect(
                calendarDayOffset(
                    date,
                    dateToCompare,
                    locale,
                    "America/New_York",
                ),
            ).toBe(0);
        });

        it("handles a timezone ahead of UTC crossing midnight", () => {
            // UTC 2026-05-12T22:00:00Z = May 13 07:00 in Asia/Tokyo (UTC+9)
            // UTC 2026-05-13T08:00:00Z = May 13 17:00 in Asia/Tokyo
            // Both are May 13 in Tokyo → offset = 0
            const date = new Date("2026-05-12T22:00:00Z");
            const dateToCompare = new Date("2026-05-13T08:00:00Z");
            expect(
                calendarDayOffset(date, dateToCompare, locale, "Asia/Tokyo"),
            ).toBe(0);
        });
    });

    describe("getToday", () => {
        const locale = "en-US";

        beforeEach(() => {
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it("returns the correct date in UTC", () => {
            vi.setSystemTime(new Date("2026-05-12T10:00:00Z"));
            const today = getToday(locale, "UTC");
            expect(today.getFullYear()).toBe(2026);
            expect(today.getMonth()).toBe(4); // May
            expect(today.getDate()).toBe(12);
        });

        it("returns the next day when the calendar timezone is ahead of UTC", () => {
            // UTC 2026-05-11T23:00:00Z = May 12 in UTC+14 (Pacific/Kiritimati)
            vi.setSystemTime(new Date("2026-05-11T23:00:00Z"));
            const today = getToday(locale, "Pacific/Kiritimati");
            expect(today.getFullYear()).toBe(2026);
            expect(today.getMonth()).toBe(4); // May
            expect(today.getDate()).toBe(12);
        });

        it("returns the previous day when the calendar timezone is behind UTC", () => {
            // UTC 2026-05-12T01:00:00Z = May 11 in UTC-12 (Etc/GMT+12)
            vi.setSystemTime(new Date("2026-05-12T01:00:00Z"));
            const today = getToday(locale, "Etc/GMT+12");
            expect(today.getFullYear()).toBe(2026);
            expect(today.getMonth()).toBe(4); // May
            expect(today.getDate()).toBe(11);
        });

        it("returns a Date whose local getters match the calendar-timezone day", () => {
            // UTC 2026-05-11T23:30:00Z = May 12 in Pacific/Kiritimati (+14)
            vi.setSystemTime(new Date("2026-05-11T23:30:00Z"));
            const today = getToday(locale, "Pacific/Kiritimati");
            // Local getters must return May 12 so isSameDay comparisons work correctly
            expect(today.getDate()).toBe(12);
        });
    });

    describe("isToday", () => {
        const locale = "en-US";

        beforeEach(() => {
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it("returns true for the current calendar date in UTC", () => {
            vi.setSystemTime(new Date("2026-05-12T10:00:00Z"));
            expect(
                isToday(new Date("2026-05-12T00:00:00Z"), locale, "UTC"),
            ).toBe(true);
        });

        it("returns false for a different calendar date", () => {
            vi.setSystemTime(new Date("2026-05-12T10:00:00Z"));
            expect(
                isToday(new Date("2026-05-11T00:00:00Z"), locale, "UTC"),
            ).toBe(false);
        });

        it("returns true when the same instant falls on today in the given timezone but not in UTC", () => {
            // UTC 2026-05-11T23:00:00Z = May 12 in UTC+14 (Pacific/Kiritimati)
            vi.setSystemTime(new Date("2026-05-11T23:00:00Z"));
            expect(
                isToday(
                    new Date("2026-05-11T23:00:00Z"),
                    locale,
                    "Pacific/Kiritimati",
                ),
            ).toBe(true);
        });

        it("returns false when comparing across a UTC day boundary that isn't today in the given timezone", () => {
            // "Now" is May 12 in Pacific/Kiritimati (UTC+14), but the compared date is still May 11 there
            vi.setSystemTime(new Date("2026-05-11T23:00:00Z"));
            expect(
                isToday(
                    new Date("2026-05-11T09:00:00Z"),
                    locale,
                    "Pacific/Kiritimati",
                ),
            ).toBe(false);
        });
    });

    describe("deviceTodayAsUTCMidnight", () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it("returns UTC midnight for the device-local calendar date", () => {
            vi.setSystemTime(new Date("2026-05-12T10:30:00Z"));
            const result = deviceTodayAsUTCMidnight();
            expect(result.toISOString()).toBe("2026-05-12T00:00:00.000Z");
        });
    });

    describe("toDeviceLocalMidnight", () => {
        it("converts a UTC midnight date to device-local midnight", () => {
            const utcMidnight = new Date("2026-05-12T00:00:00.000Z");
            const result = toDeviceLocalMidnight(utcMidnight);
            expect(result.getFullYear()).toBe(2026);
            expect(result.getMonth()).toBe(4); // May
            expect(result.getDate()).toBe(12);
            expect(result.getHours()).toBe(0);
            expect(result.getMinutes()).toBe(0);
            expect(result.getSeconds()).toBe(0);
        });
    });

    describe("toDeviceLocalDay", () => {
        it("returns the date unchanged when no timeZone is given", () => {
            const date = new Date("2026-05-12T02:00:00Z");
            expect(toDeviceLocalDay({ date, locale: "en-US" })).toBe(date);
        });

        it("returns the calendar day as a device-local date", () => {
            const result = toDeviceLocalDay({
                date: new Date("2026-05-12T12:00:00Z"),
                locale: "en-US",
                timeZone: "UTC",
            });
            expect(result.getFullYear()).toBe(2026);
            expect(result.getMonth()).toBe(4); // May
            expect(result.getDate()).toBe(12);
        });

        it("rolls back to the previous day when the timezone is behind UTC", () => {
            // 2026-05-12T02:00Z is still 2026-05-11 22:00 in America/New_York (EDT, UTC-4)
            const result = toDeviceLocalDay({
                date: new Date("2026-05-12T02:00:00Z"),
                locale: "en-US",
                timeZone: "America/New_York",
            });
            expect(result.getFullYear()).toBe(2026);
            expect(result.getMonth()).toBe(4); // May
            expect(result.getDate()).toBe(11);
        });

        it("rolls forward to the next day when the timezone is ahead of UTC", () => {
            // 2026-05-12T22:00Z is already 2026-05-13 01:00 in Europe/Vilnius (EEST, UTC+3)
            const result = toDeviceLocalDay({
                date: new Date("2026-05-12T22:00:00Z"),
                locale: "en-US",
                timeZone: "Europe/Vilnius",
            });
            expect(result.getFullYear()).toBe(2026);
            expect(result.getMonth()).toBe(4); // May
            expect(result.getDate()).toBe(13);
        });
    });

    describe("getHourInTimezone", () => {
        it("should return the expected hour in UTC", () => {
            const hours = getHourInTimezone({
                date: new Date(Date.UTC(2026, 2, 4, 12)),
                locale: "en-US",
                timeZone: "UTC",
            });
            expect(hours).toEqual(12);
        });

        it("should return the expected hour in another timezone", () => {
            const hours = getHourInTimezone({
                date: new Date(Date.UTC(2026, 2, 4, 12)),
                locale: "en-US",
                timeZone: "Europe/Paris",
            });
            expect(hours).toEqual(13);
        });

        it("should return 0 for midnight", () => {
            const hours = getHourInTimezone({
                date: new Date(Date.UTC(2026, 2, 4, 0)),
                locale: "en-US",
                timeZone: "UTC",
            });
            expect(hours).toEqual(0);
        });
    });

    describe("getMinutesSinceMidnightInTimezone", () => {
        it("should return 0 minutes for midnight", () => {
            expect(
                getMinutesSinceMidnightInTimezone({
                    date: new Date(Date.UTC(2026, 2, 4, 0, 0)),
                    locale: "en-US",
                    timeZone: "UTC",
                }),
            ).toEqual(0);
        });

        it("should returns expected minutes for a time in UTC", () => {
            expect(
                getMinutesSinceMidnightInTimezone({
                    date: new Date(Date.UTC(2026, 2, 4, 13, 37)),
                    locale: "en-US",
                    timeZone: "UTC",
                }),
            ).toEqual(13 * 60 + 37);
        });

        it("should return the expected minutes when the target timezone has an offset", () => {
            expect(
                getMinutesSinceMidnightInTimezone({
                    date: new Date(Date.UTC(2026, 2, 4, 23, 30)),
                    locale: "en-US",
                    timeZone: "Europe/Paris",
                }),
            ).toEqual(30); // 0 * 60 + 30
        });
    });

    describe("getWeekdayInTimezone", () => {
        it("should return the weekday in UTC (0 = Sunday ... 6 = Saturday)", () => {
            // 2026-03-04 is a Wednesday
            expect(
                getWeekdayInTimezone({
                    date: new Date(Date.UTC(2026, 2, 4, 12)),
                    locale: "en-US",
                    timeZone: "UTC",
                }),
            ).toEqual(3);
        });

        it("rolls forward to the next day when the zone crosses midnight", () => {
            // 2026-07-25 23:00 UTC is Saturday, but 01:00 the next day in Paris (Sunday)
            expect(
                getWeekdayInTimezone({
                    date: new Date(Date.UTC(2026, 6, 25, 23)),
                    locale: "en-US",
                    timeZone: "UTC",
                }),
            ).toEqual(6);
            expect(
                getWeekdayInTimezone({
                    date: new Date(Date.UTC(2026, 6, 25, 23)),
                    locale: "en-US",
                    timeZone: "Europe/Paris",
                }),
            ).toEqual(0);
        });

        it("rolls back to the previous day for negative-offset zones", () => {
            // 2026-07-26 02:00 UTC is Sunday, but 22:00 the previous day in New York (Saturday)
            expect(
                getWeekdayInTimezone({
                    date: new Date(Date.UTC(2026, 6, 26, 2)),
                    locale: "en-US",
                    timeZone: "America/New_York",
                }),
            ).toEqual(6);
        });
    });

    describe("isNowWeekend", () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        /** Jan 2024 starts on Monday, meaning that for the following tests
         * 01/01 -> Monday
         * 07/01 -> Sunday
         */
        it("should return true for Saturday (6)", () => {
            vi.setSystemTime(new Date("2024-01-06T10:00:00Z"));
            expect(
                isNowWeekend({
                    now: new Date(),
                    locale: "en-US",
                    timeZone: "UTC",
                }),
            ).toBe(true);
        });

        it("should return true for Sunday (0)", () => {
            vi.setSystemTime(new Date("2024-01-07T10:00:00Z"));
            expect(
                isNowWeekend({
                    now: new Date(),
                    locale: "en-US",
                    timeZone: "UTC",
                }),
            ).toBe(true);
        });

        it("should return false for Monday (1) through Friday (5)", () => {
            for (let day = 1; day <= 5; day++) {
                vi.setSystemTime(new Date(`2024-01-0${day}T10:00:00Z`));
                expect(
                    isNowWeekend({
                        now: new Date(),
                        locale: "en-US",
                        timeZone: "UTC",
                    }),
                ).toBe(false);
            }
        });
    });

    describe("addDaysUTC", () => {
        it("adds days within the same month", () => {
            expect(
                addDaysUTC(new Date("2024-03-10T00:00:00Z"), 5).toISOString(),
            ).toBe("2024-03-15T00:00:00.000Z");
        });

        it("returns the same day when adding 0 days", () => {
            expect(
                addDaysUTC(new Date("2024-03-10T00:00:00Z"), 0).toISOString(),
            ).toBe("2024-03-10T00:00:00.000Z");
        });

        it("subtracts days with a negative value", () => {
            expect(
                addDaysUTC(new Date("2024-03-10T00:00:00Z"), -10).toISOString(),
            ).toBe("2024-02-29T00:00:00.000Z");
        });

        it("rolls over month and year boundaries", () => {
            expect(
                addDaysUTC(new Date("2023-12-30T00:00:00Z"), 3).toISOString(),
            ).toBe("2024-01-02T00:00:00.000Z");
        });

        it("handles leap days", () => {
            expect(
                addDaysUTC(new Date("2024-02-28T00:00:00Z"), 2).toISOString(),
            ).toBe("2024-03-01T00:00:00.000Z");
            expect(
                addDaysUTC(new Date("2023-02-28T00:00:00Z"), 2).toISOString(),
            ).toBe("2023-03-02T00:00:00.000Z");
        });

        it("normalizes the result to UTC midnight, dropping the time part", () => {
            expect(
                addDaysUTC(
                    new Date("2024-03-10T15:45:30.123Z"),
                    1,
                ).toISOString(),
            ).toBe("2024-03-11T00:00:00.000Z");
        });

        it("always adds 24h steps, unaffected by DST transitions", () => {
            // 2024-03-31 is the EU DST switch; UTC arithmetic must ignore it
            expect(
                addDaysUTC(new Date("2024-03-30T00:00:00Z"), 2).toISOString(),
            ).toBe("2024-04-01T00:00:00.000Z");
        });

        it("does not mutate the input date", () => {
            const input = new Date("2024-03-10T12:00:00Z");
            addDaysUTC(input, 7);
            expect(input.toISOString()).toBe("2024-03-10T12:00:00.000Z");
        });
    });

    describe("getTimezoneOffsetFromUtcMinutes", () => {
        it("returns 0 for UTC", () => {
            expect(
                getTimezoneOffsetFromUtcMinutes(
                    new Date("2026-01-15T00:00:00Z"),
                    "en-US",
                    "UTC",
                ),
            ).toBe(0);
        });

        it("returns a positive offset ahead of UTC", () => {
            // Europe/Vilnius is EEST (UTC+3) during summer
            expect(
                getTimezoneOffsetFromUtcMinutes(
                    new Date("2026-07-01T00:00:00Z"),
                    "en-US",
                    "Europe/Vilnius",
                ),
            ).toBe(180);
        });

        it("returns a negative offset behind UTC", () => {
            // America/New_York is EDT (UTC-4) during summer
            expect(
                getTimezoneOffsetFromUtcMinutes(
                    new Date("2026-07-01T00:00:00Z"),
                    "en-US",
                    "America/New_York",
                ),
            ).toBe(-240);
        });

        it("reflects DST change: America/New_York is -300 in winter and -240 in summer", () => {
            expect(
                getTimezoneOffsetFromUtcMinutes(
                    new Date("2026-01-15T00:00:00Z"),
                    "en-US",
                    "America/New_York",
                ),
            ).toBe(-300);
            expect(
                getTimezoneOffsetFromUtcMinutes(
                    new Date("2026-07-15T00:00:00Z"),
                    "en-US",
                    "America/New_York",
                ),
            ).toBe(-240);
        });

        it("supports non-whole-hour offsets", () => {
            // Asia/Kolkata is UTC+5:30 year-round
            expect(
                getTimezoneOffsetFromUtcMinutes(
                    new Date("2026-03-10T12:00:00Z"),
                    "en-US",
                    "Asia/Kolkata",
                ),
            ).toBe(330);
        });
    });

    describe("getYearInZone", () => {
        it("reads the year in the given timezone", () => {
            const date = new Date(Date.UTC(2026, 11, 31, 23, 30));
            expect(getYearInZone(date, "UTC")).toBe(2026);
            expect(getYearInZone(date, "Europe/Zurich")).toBe(2027);
        });
    });

    describe("wall minutes", () => {
        const minutesOf = (dayKey: string, minutes = 0) =>
            Date.parse(`${dayKey}T00:00:00Z`) / 60_000 + minutes;
        const at = (dayKey: string, minutes: number, timeZone: string) =>
            fromWallMinutes(
                minutesOf(dayKey, minutes),
                "en-US",
                timeZone,
            ).toISOString();

        describe("toWallMinutes", () => {
            it("reads the wall clock of the zone as if it were UTC", () => {
                const date = new Date("2027-02-09T09:00:00Z");
                expect(toWallMinutes(date, "en-US", "UTC")).toBe(
                    minutesOf("2027-02-09", 540),
                );
                expect(toWallMinutes(date, "en-US", "Europe/Zurich")).toBe(
                    minutesOf("2027-02-09", 600),
                );
                expect(toWallMinutes(date, "en-US", "Asia/Kolkata")).toBe(
                    minutesOf("2027-02-09", 870),
                );
            });

            it("is on the next day when the zone is ahead", () => {
                expect(
                    toWallMinutes(
                        new Date("2027-02-08T11:30:00Z"),
                        "en-US",
                        "Pacific/Auckland",
                    ),
                ).toBe(minutesOf("2027-02-09", 30));
            });

            it("is the same for a Latin locale and one with another calendar", () => {
                const date = new Date("2027-02-09T09:00:00Z");
                // th-TH defaults to the Buddhist calendar (year 2570).
                expect(toWallMinutes(date, "en-US", "UTC")).toBe(
                    toWallMinutes(date, "th-TH", "UTC"),
                );
            });
        });

        describe("fromWallMinutes", () => {
            it("reads the wall clock of the zone", () => {
                expect(at("2027-02-09", 600, "UTC")).toBe(
                    "2027-02-09T10:00:00.000Z",
                );
                expect(at("2027-02-09", 600, "Europe/Zurich")).toBe(
                    "2027-02-09T09:00:00.000Z",
                );
                expect(at("2027-02-09", 600, "America/Los_Angeles")).toBe(
                    "2027-02-09T18:00:00.000Z",
                );
                expect(at("2027-02-09", 600, "Asia/Kolkata")).toBe(
                    "2027-02-09T04:30:00.000Z",
                );
            });

            it("rolls over to the next day", () => {
                expect(at("2027-02-09", 1440, "UTC")).toBe(
                    "2027-02-10T00:00:00.000Z",
                );
                expect(at("2027-12-31", 1440, "Europe/Zurich")).toBe(
                    "2027-12-31T23:00:00.000Z",
                );
            });

            it("round-trips with toWallMinutes", () => {
                const date = new Date("2027-02-09T09:15:00Z");
                expect(
                    fromWallMinutes(
                        toWallMinutes(date, "en-US", "Asia/Kolkata"),
                        "en-US",
                        "Asia/Kolkata",
                    ),
                ).toEqual(date);
            });

            describe("daylight saving time", () => {
                // Europe/Zurich, 2027-03-28: 02:00 CET becomes 03:00 CEST.
                it("uses the winter offset before the change in spring and the summer offset after it", () => {
                    expect(at("2027-03-28", 90, "Europe/Zurich")).toBe(
                        "2027-03-28T00:30:00.000Z",
                    );
                    expect(at("2027-03-28", 180, "Europe/Zurich")).toBe(
                        "2027-03-28T01:00:00.000Z",
                    );
                });

                it("puts a time skipped in spring after the gap in zones east of UTC", () => {
                    const skipped = fromWallMinutes(
                        minutesOf("2027-03-28", 150),
                        "en-US",
                        "Europe/Zurich",
                    ).getTime();
                    const after = fromWallMinutes(
                        minutesOf("2027-03-28", 180),
                        "en-US",
                        "Europe/Zurich",
                    ).getTime();
                    expect(skipped).toBeGreaterThanOrEqual(after);
                    expect(skipped).toBeLessThanOrEqual(after + 30 * 60_000);
                });

                it("ends the short day of the spring change at the right instant", () => {
                    expect(at("2027-03-28", 1440, "Europe/Zurich")).toBe(
                        "2027-03-28T22:00:00.000Z",
                    );
                });

                it("takes the second of a time repeated in autumn", () => {
                    // 2027-10-31: 03:00 CEST becomes 02:00 CET, so 02:30 exists twice.
                    expect(at("2027-10-31", 150, "Europe/Zurich")).toBe(
                        "2027-10-31T01:30:00.000Z",
                    );
                });
            });
        });

        describe("getStartOfZonedDay", () => {
            const start = (dayKey: string, timeZone: string, step = 30) =>
                getStartOfZonedDay(
                    dayKey,
                    "en-US",
                    timeZone,
                    step,
                ).toISOString();

            it("throws when the step is not positive", () => {
                for (const step of [0, -30, NaN]) {
                    expect(() =>
                        start("2026-09-06", "America/Santiago", step),
                    ).toThrow(RangeError);
                }
            });

            it("is midnight of the day in the zone", () => {
                expect(start("2027-02-09", "UTC")).toBe(
                    "2027-02-09T00:00:00.000Z",
                );
                expect(start("2027-02-09", "Europe/Zurich")).toBe(
                    "2027-02-08T23:00:00.000Z",
                );
            });

            it("starts the day with no midnight when the clocks have jumped", () => {
                // Santiago, 2026-09-06: 00:00 becomes 01:00.
                expect(start("2026-09-06", "America/Santiago")).toBe(
                    "2026-09-06T04:00:00.000Z",
                );
                expect(start("2026-09-07", "America/Santiago")).toBe(
                    "2026-09-07T03:00:00.000Z",
                );
            });

            it("finds the same start with another step, also past 3 hours of steps", () => {
                expect(start("2026-09-06", "America/Santiago", 15)).toBe(
                    "2026-09-06T04:00:00.000Z",
                );
                expect(start("2026-09-06", "America/Santiago", 60)).toBe(
                    "2026-09-06T04:00:00.000Z",
                );
            });
        });
    });
});
