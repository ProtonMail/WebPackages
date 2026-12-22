# @protontech/date-utils

## 0.1.12

### Patch Changes

- 9e495b6: Add `MINUTES_PER_DAY` and `MS_PER_MINUTE` to `constants`; `parseDayKey`, `toDayKey`, `addDaysToDayKey` and `daysBetweenDayKeys` in a new `dayKey` module, to work on days written `YYYY-MM-DD`; and `toWallMinutes`, `fromWallMinutes` and `getStartOfZonedDay` in `timezone`, to work on the wall clock of a time zone in minutes.

## 0.1.11

### Patch Changes

- 91f8ecd: `getLocalizedMonthNames` takes an optional second argument, `Intl.DateTimeFormatOptions`, to choose the month format, for example `{ month: "short" }`. It still returns long names by default.

## 0.1.10

### Patch Changes

- 2f86c93: Add `MS_PER_DAY` to `constants.ts`, and `addDays`, `previousDay` and `dayNumber` to `calendarDay.ts`. They do calendar-day arithmetic on a plain `{ year, month, day }` (`month` is 1 to 12), with no time zone involved.

## 0.1.9

### Patch Changes

- 4494c06: `parseDate` now parses short month names that end with a dot (for example "déc." or "Dez."), with or without the dot.

## 0.1.8

### Patch Changes

- c6f22c8: Export function that will be needed for NGC

## 0.1.7

### Patch Changes

- fc6e92b: Allow passing date formatting options to some helper functions and add getYearInZone helper

## 0.1.6

### Patch Changes

- 4c6a254: Add getTimezoneCity and formatUtcOffsetMinutes helpers

## 0.1.5

### Patch Changes

- 7f2873e: Remove AM/PM formatting function and use default format
- 0edc61a: Add get timezone offset from UTC in minutes

## 0.1.4

### Patch Changes

- 7808454: Add addDaysUTC helper

## 0.1.3

### Patch Changes

- 5810faa: Default locale to English when Intl does not support it

## 0.1.2

### Patch Changes

- adefd3b: Add toDeviceLocalDay helper

## 0.1.1

### Patch Changes

- 5e6c4c9: Make formatAMPM more robust

## 0.1.0

### Minor Changes

- c49d5e5: feat: add isSameMinute helper function

## 0.0.3

### Patch Changes

- cbdc95e: Add isDateWithinRange helper

## 0.0.2

### Patch Changes

- 742cfc4: Add timezone helpers
- 742cfc4: Add format date helpers
- 742cfc4: Add helpers for month and weekday names
