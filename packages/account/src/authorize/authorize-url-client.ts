import type { AuthorizeClient, AuthorizeIntent } from "./authorize-client.ts";

/**
 * Sending the user to account, to switch, add an account, sign up or sign
 * out
 */
export class AuthorizeUrlClient {
    #authorizeClient: AuthorizeClient;

    constructor({ authorizeClient }: { authorizeClient: AuthorizeClient }) {
        this.#authorizeClient = authorizeClient;
    }

    /**
     * Returns where to send the user for `intent`: navigate to it in this
     * tab. `data` is kept in this tab, and `session.get` returns it with the
     * session. Off account's site, so is the fork secret the fork is bound to.
     */
    createUrl<T>(intent: AuthorizeIntent, data?: T): Promise<URL> {
        return this.#authorizeClient.createAuthorizeUrl(intent, data ?? null);
    }

    /**
     * Like `createUrl`, for links (`href`), which may be opened in another
     * tab: the fork isn't bound to a fork secret, and nothing is kept in this
     * tab. Prefer `createUrl` when navigating in this tab, e.g. on a plain
     * click.
     */
    getLink(intent: AuthorizeIntent): URL {
        return this.#authorizeClient.getAuthorizeLink(intent);
    }
}
