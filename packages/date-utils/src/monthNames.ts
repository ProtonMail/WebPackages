import { getDateTimeFormatter } from "./formatDate.ts";

/**
 * Names of the 12 months, January first, in the given locale.
 *
 * `options` are passed to `Intl.DateTimeFormat`. `month` defaults to `"long"`,
 * use `{ month: "short" }` for abbreviated names.
 */
export const getLocalizedMonthNames = (
    locale: string,
    options: Intl.DateTimeFormatOptions = {},
): string[] => {
    const formatter = getDateTimeFormatter({
        month: "long",
        ...options,
        locale,
    });
    return Array.from({ length: 12 }, (_, i) =>
        formatter.format(new Date(2000, i, 1)),
    );
};
