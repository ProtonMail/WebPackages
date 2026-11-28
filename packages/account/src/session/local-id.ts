export const stripLeadingSlash = (str: string) => str.replace(/^\/+/g, "");

export const getLocalIdPath = (u?: number) =>
    u === undefined ? undefined : `u/${u}`;

export const getValidLocalId = (localID = ""): number | undefined => {
    if (!localID) {
        return;
    }
    if (/^\d+$/.test(localID)) {
        const maybeLocalID = Number(localID);
        if (
            Number.isInteger(maybeLocalID) &&
            maybeLocalID >= 0 &&
            maybeLocalID <= 100000000
        ) {
            return maybeLocalID;
        }
    }
};

/**
 * Reads every leading `/u/<localId>` off `pathname`. The local id is the
 * first one's. A `/u` without a valid local id is dropped, and what follows it
 * kept.
 */
const parseLocalIdPathname = (pathname: string) => {
    let rest = stripLeadingSlash(pathname);
    let localId: number | undefined;
    for (
        let first = true;
        rest === "u" || rest.startsWith("u/");
        first = false
    ) {
        rest = stripLeadingSlash(rest.slice(1));
        const segment = rest.split("/", 1)[0] ?? "";
        const segmentLocalId = getValidLocalId(segment);
        if (segmentLocalId !== undefined) {
            rest = stripLeadingSlash(rest.slice(segment.length));
            if (first) {
                localId = segmentLocalId;
            }
        }
    }
    return { localId, pathname: `/${rest}` };
};

export const getLocalIdFromPathname = (pathname: string): number | undefined =>
    parseLocalIdPathname(pathname).localId;

export const getLocalIdBasename = (basename = "", localID?: number): string => {
    if (localID === undefined) {
        return basename;
    }
    return `/${[basename.replace(/^\/+|\/+$/g, ""), getLocalIdPath(localID)]
        .filter(Boolean)
        .join("/")}`;
};

export const getPathnameWithoutLocalId = (pathname: string): string =>
    parseLocalIdPathname(pathname).pathname;

export class LocalIdUrl {
    localId: number | undefined;
    url: URL;
    basename: string;

    constructor(localId: number | undefined, basename: string, url: URL) {
        this.url = url;
        this.localId = localId;
        this.basename = basename;
    }

    static fromUrl(url: URL) {
        const { localId, pathname } = parseLocalIdPathname(url.pathname);
        const result = new URL(url);
        result.pathname = pathname;
        return new LocalIdUrl(localId, getLocalIdBasename("", localId), result);
    }
}
