/** The session requests made from more than one place */
import type { ProtonFetch } from "@protontech/fetch/fetch.ts";

type Fetch = ProtonFetch["fetch"];

/**
 * Logs out the session `uid` only, not its parent or siblings, ignoring
 * failures. Pass `accessToken` while the session has no cookies yet, e.g. a
 * fork.
 */
export const revokeChildSession = async (
    fetch: Fetch,
    uid: string,
    accessToken?: string,
) => {
    await fetch(
        new Request("/core/v4/auth?Child=1", {
            method: "DELETE",
            headers:
                accessToken === undefined
                    ? { "x-pm-uid": uid }
                    : {
                          "x-pm-uid": uid,
                          Authorization: `Bearer ${accessToken}`,
                      },
        }),
    ).catch(() => {});
};

/** Asks for the session's client key. A 401 means the session is gone. */
export const requestClientKey = (
    fetch: Fetch,
    uid: string,
    init?: Parameters<Fetch>[1],
) =>
    fetch(
        new Request("/auth/v4/sessions/local/key", {
            method: "get",
            headers: { "x-pm-uid": uid },
        }),
        init,
    );
