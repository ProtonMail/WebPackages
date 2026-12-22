import { describe, expect, it } from "vitest";

import {
    addDaysToDayKey,
    daysBetweenDayKeys,
    parseDayKey,
    toDayKey,
} from "./dayKey.ts";

describe("dayKey", () => {
    it("parses a day key as UTC midnight", () => {
        expect(parseDayKey("2027-02-09").toISOString()).toBe(
            "2027-02-09T00:00:00.000Z",
        );
    });

    it("formats the UTC day of a date, whatever the time of day", () => {
        expect(toDayKey(new Date("2027-02-09T23:59:59Z"))).toBe("2027-02-09");
        expect(toDayKey(new Date("2027-02-10T00:00:00Z"))).toBe("2027-02-10");
    });

    it("round-trips", () => {
        expect(toDayKey(parseDayKey("2024-02-29"))).toBe("2024-02-29");
    });

    describe("addDaysToDayKey", () => {
        it("adds and subtracts days across month, year and leap day", () => {
            expect(addDaysToDayKey("2027-01-31", 1)).toBe("2027-02-01");
            expect(addDaysToDayKey("2027-01-01", -1)).toBe("2026-12-31");
            expect(addDaysToDayKey("2024-02-28", 1)).toBe("2024-02-29");
            expect(addDaysToDayKey("2027-02-09", 0)).toBe("2027-02-09");
        });
    });

    describe("daysBetweenDayKeys", () => {
        it("counts days forward, backward and none", () => {
            expect(daysBetweenDayKeys("2027-02-09", "2027-02-12")).toBe(3);
            expect(daysBetweenDayKeys("2027-02-12", "2027-02-09")).toBe(-3);
            expect(daysBetweenDayKeys("2027-02-09", "2027-02-09")).toBe(0);
        });

        it("counts across a year and a leap day", () => {
            expect(daysBetweenDayKeys("2026-12-31", "2027-01-01")).toBe(1);
            expect(daysBetweenDayKeys("2024-02-28", "2024-03-01")).toBe(2);
        });
    });
});
