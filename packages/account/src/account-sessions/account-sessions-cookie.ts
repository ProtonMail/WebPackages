import type { CookieStorage } from "@protontech/web-utils/cookie-storage.ts";

const cookieName = "iaas";

/**
 * Only the local id is read back: the access type comes from
 * `auth/v4/sessions/local`. Account still writes `{ l, a }` for clients that
 * read it from here.
 */
const fromItem = (value: unknown): number | undefined => {
    if (Number.isInteger(value)) {
        return value as number;
    }
    if (
        typeof value === "object" &&
        value !== null &&
        "l" in value &&
        Number.isInteger(value.l)
    ) {
        return value.l as number;
    }
};

const from = (value: string | undefined): number[] | undefined => {
    try {
        if (!value) {
            return;
        }
        const str = new TextDecoder().decode(
            Uint8Array.fromBase64(value, { alphabet: "base64url" }),
        );
        const parsedValue: unknown = JSON.parse(str);
        if (!Array.isArray(parsedValue)) {
            return;
        }
        const parsedArray = parsedValue
            .map(fromItem)
            .filter((localId) => localId !== undefined);
        if (parsedArray.length) {
            return parsedArray;
        }
    } catch {
        return;
    }
};

/** Account's `iaas` cookie: the local ids of the sessions it has signed in */
export class AccountSessionsCookie {
    #cookieStorage: CookieStorage;
    #domain: string;

    constructor({
        cookieStorage,
        domain,
    }: {
        cookieStorage: CookieStorage;
        domain: string;
    }) {
        this.#cookieStorage = cookieStorage;
        this.#domain = domain;
    }

    #write(cookieValue: string) {
        this.#cookieStorage.setCookie({
            cookieName,
            cookieValue,
            cookieDomain: this.#domain,
            path: "/",
            expirationDate: "max",
        });
    }

    /**
     * The local ids of the sessions account has. `undefined` without a
     * readable cookie: then which ones it has isn't known.
     */
    listLocalIds(): number[] | undefined {
        return from(this.#cookieStorage.getCookie(cookieName));
    }

    /**
     * Writes the cookie again as it is: browsers such as Safari and Brave cap
     * cookie lifetimes, e.g. at 7 days, so account's list would expire
     */
    extendLifetime() {
        const cookieValue = this.#cookieStorage.getCookie(cookieName);
        if (cookieValue) {
            this.#write(cookieValue);
        }
    }
}
