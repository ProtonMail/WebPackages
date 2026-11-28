import { parseErrorBody } from "@protontech/fetch/errors.ts";
import {
    type SessionPersistence,
    type Session,
    SessionAuthError,
    SessionErrorCode,
    SessionError,
} from "../session/session-persistence.ts";
import {
    type AuthorizeCallbackParameters,
    type AuthorizeClient,
    type PulledFork,
    type ResumeIntent,
    AuthorizeState,
    AuthorizeUnprocessableError,
    AuthorizeError,
} from "../authorize/authorize-client.ts";
import type { AccountSessionsCookie } from "../account-sessions/account-sessions-cookie.ts";

/** What `session.get` rejects with, the error it couldn't handle as its cause */
export class GetSessionError extends Error {
    private constructor(message: string, cause: unknown) {
        super(message, { cause });
        this.name = "GetSessionError";
    }

    static from(error: unknown): GetSessionError {
        if (
            (error instanceof SessionError &&
                error.code === SessionErrorCode.Network) ||
            error instanceof AuthorizeError
        ) {
            if (error.status === 0) {
                return new GetSessionError("Network error: no response", error);
            }
            const description = parseErrorBody(error.json).message;
            const message = `Network error (${error.status})${description ? `\n${description}` : ""}`;
            return new GetSessionError(message, error);
        }
        return new GetSessionError("Couldn't get the session", error);
    }
}
export interface AuthenticatedResult<T> {
    type: "authenticated";
    session: Session;
    /**
     * What `session.get` was given when it requested the fork, if this session
     * comes from one
     */
    data: T | null;
}

export interface UnauthorizedResult {
    type: "unauthorized";
    /** Where to send the user to get a session: navigate to it in this tab */
    authorizeUrl: URL;
}

export type GetSessionResult<T> = AuthenticatedResult<T> | UnauthorizedResult;

export interface GetSessionOptions<T> {
    url: URL;
    /** The session to get, e.g. from the URL. The last used one otherwise. */
    localId?: number;
    /**
     * The address of the account to get, e.g. from `?email=`, for account to
     * pick. Without `localId`, the user goes to account rather than to the
     * last used session, which may be another account.
     */
    email?: string;
    /**
     * Kept in this tab if the user has to go through account, and returned
     * with the session once back
     */
    data?: T;
    /**
     * A page of this app, e.g. a guest page, where account sends the user
     * instead of its sign-in page when no account is signed in there
     */
    signedOutPath?: `/${string}`;
}

const getResumeReason = (code: SessionErrorCode): ResumeIntent["reason"] => {
    if (code === SessionErrorCode.SessionExpired) {
        return "expired";
    } else if (code === SessionErrorCode.SessionNotFound) {
        return "not-found";
    } else if (code === SessionErrorCode.Decryption) {
        return "corrupted";
    }
    return undefined;
};

/** Whether `existing` gives what the fork would: the fork adds nothing */
const isSameSession = (existing: Session, { session }: PulledFork) =>
    existing.userId === session.userId &&
    existing.accessTypeMask === session.accessTypeMask &&
    existing.source === session.source &&
    existing.persistent === session.persistent &&
    existing.trusted === session.trusted &&
    existing.keyPassword === session.keyPassword;

export class SessionResolver {
    #authorizeClient: AuthorizeClient;
    #sessionPersistence: SessionPersistence;
    #accountSessionsCookie: AccountSessionsCookie;
    #fallback: "saved-sessions" | "last-used";
    #pendingSessions = new Map<string, Promise<GetSessionResult<unknown>>>();

    constructor({
        authorizeClient,
        sessionPersistence,
        accountSessionsCookie,
        fallback = "saved-sessions",
    }: {
        authorizeClient: AuthorizeClient;
        sessionPersistence: SessionPersistence;
        /** Reads the local ids of the sessions account has */
        accountSessionsCookie: AccountSessionsCookie;
        /**
         * What `resolve` falls back to: every saved session account has, by
         * default, or only the last used one, as the clients repo does
         */
        fallback?: "saved-sessions" | "last-used";
    }) {
        this.#authorizeClient = authorizeClient;
        this.#sessionPersistence = sessionPersistence;
        this.#accountSessionsCookie = accountSessionsCookie;
        this.#fallback = fallback;
    }

    /**
     * The session to use for `fork`. A fork may land on a local id that
     * already has a session. If it's the same session as the fork's, it's
     * kept, so that its UID and client key don't change, gaining the fork's
     * offline key if that's new, and the fork is revoked. Otherwise, e.g.
     * another user's or one from before a password change, it's revoked and
     * replaced. Either way, neither stays alive on the server once this app
     * forgets it.
     */
    async #adoptFork(fork: PulledFork): Promise<Session> {
        const existing = await this.#sessionPersistence.checkSession(
            fork.session.localId,
        );
        if (existing && isSameSession(existing, fork)) {
            await this.#authorizeClient.revokeFork(fork);
            const { offlineKey } = fork.session;
            const session =
                offlineKey && offlineKey.key !== existing.offlineKey?.key
                    ? await this.#sessionPersistence.setOfflineKey(
                          existing,
                          offlineKey,
                      )
                    : existing;
            await this.#sessionPersistence.setActiveSession(session);
            return session;
        }
        try {
            await this.#authorizeClient.setForkCookies(fork);
            // Revokes the session it replaces
            return await this.#sessionPersistence.saveSession(fork.session);
        } catch (error) {
            // A reload pulls the fork again, as a new session
            await this.#authorizeClient.revokeFork(fork);
            throw error;
        }
    }

    async #handleCallback<T>({
        authorizeCallbackParameters,
        localId,
        signedOutPath,
    }: Pick<GetSessionOptions<T>, "localId" | "signedOutPath"> & {
        authorizeCallbackParameters: AuthorizeCallbackParameters;
    }): Promise<GetSessionResult<T>> {
        const { state } = authorizeCallbackParameters.dto;
        const authorizeState = AuthorizeState.read<T>(state);
        try {
            const fork = await this.#authorizeClient.pullFork(
                authorizeCallbackParameters,
                authorizeState.forkSecret,
            );
            const session = await this.#adoptFork(fork);
            // Kept until now: after a transient error the fork can still be
            // pulled on reload, with the fork secret
            AuthorizeState.remove(state);
            return {
                type: "authenticated",
                session,
                data: authorizeState.data,
            };
        } catch (error) {
            if (
                error instanceof AuthorizeUnprocessableError ||
                error instanceof SessionAuthError
            ) {
                // The new fork gets its own state, carrying the data over
                const authorizeUrl =
                    await this.#authorizeClient.createAuthorizeUrl(
                        { type: "resume", localId, signedOutPath },
                        authorizeState.data,
                    );
                AuthorizeState.remove(state);
                return { type: "unauthorized", authorizeUrl };
            }
            throw GetSessionError.from(error);
        }
    }

    /**
     * A local id that can't be resumed is forked from account if account still
     * has it. Otherwise it's like no local id at all: the stored sessions
     * account has are tried, this tab's first, then the last used first, so
     * that it's never a session account no longer has. If none can be resumed,
     * account is asked for the first one that failed.
     *
     * With the `last-used` fallback, as the clients repo: no local id is the
     * last used one, and the only session tried instead of another is the
     * last used one.
     */
    async #restoreFirstWorkingSession(
        requestedLocalId: number | undefined,
    ): Promise<Session> {
        const lastUsedOnly = this.#fallback === "last-used";
        const lastUsedLocalId = lastUsedOnly
            ? await this.#sessionPersistence.getLastUsedLocalId()
            : undefined;
        const localId = requestedLocalId ?? lastUsedLocalId;
        const accountLocalIds = this.#accountSessionsCookie.listLocalIds();
        // Without the cookie it's not known which sessions account has
        const accountHas = (id: number) =>
            !accountLocalIds || accountLocalIds.includes(id);
        let firstError: SessionAuthError | undefined;
        if (localId !== undefined) {
            try {
                return await this.#sessionPersistence.restoreSession(localId);
            } catch (error) {
                if (
                    !(error instanceof SessionAuthError) ||
                    accountHas(localId)
                ) {
                    throw error;
                }
                firstError = error;
            }
        }
        const storedLocalIds = lastUsedOnly
            ? [lastUsedLocalId].filter((id) => id !== undefined)
            : await this.#sessionPersistence.listSavedLocalIds();
        // Not the one tried above, e.g. the last used one without a local id
        const otherLocalIds = storedLocalIds.filter(
            (id) => id !== localId && accountHas(id),
        );
        for (const storedLocalId of otherLocalIds) {
            try {
                return await this.#sessionPersistence.restoreSession(
                    storedLocalId,
                );
            } catch (error) {
                if (!(error instanceof SessionAuthError)) {
                    throw error;
                }
                firstError ??= error;
            }
        }
        throw (
            firstError ??
            new SessionAuthError({ code: SessionErrorCode.SessionNotFound })
        );
    }

    async #restoreOrAuthorize<T>({
        localId,
        email,
        data,
        signedOutPath,
    }: Omit<GetSessionOptions<T>, "url">): Promise<GetSessionResult<T>> {
        // The last used session may be another account
        if (localId === undefined && email !== undefined) {
            const authorizeUrl = await this.#authorizeClient.createAuthorizeUrl(
                { type: "resume", email, signedOutPath },
                data,
            );
            return { type: "unauthorized", authorizeUrl };
        }
        try {
            const session = await this.#restoreFirstWorkingSession(localId);
            return { type: "authenticated", session, data: null };
        } catch (error: unknown) {
            if (error instanceof SessionAuthError) {
                const authorizeUrl =
                    await this.#authorizeClient.createAuthorizeUrl(
                        {
                            type: "resume",
                            localId: localId ?? error.localId,
                            reason: getResumeReason(error.code),
                            email,
                            signedOutPath,
                        },
                        data,
                    );
                return { type: "unauthorized", authorizeUrl };
            }
            throw GetSessionError.from(error);
        }
    }

    /**
     * A call for the same URL, local id and email while one runs gets its
     * result: a fork can be pulled once, so a second call, e.g. from a React
     * effect under StrictMode, would fail its pull and send the user to
     * account.
     */
    resolve<T = null>(
        parameters: GetSessionOptions<T>,
    ): Promise<GetSessionResult<T>> {
        const { url, localId, email } = parameters;
        const key = JSON.stringify([url.href, localId, email]);
        let pending = this.#pendingSessions.get(key);
        if (!pending) {
            pending = this.#resolve(parameters).finally(() =>
                this.#pendingSessions.delete(key),
            );
            this.#pendingSessions.set(key, pending);
        }
        // The same app code made both calls, with the same data type
        return pending as Promise<GetSessionResult<T>>;
    }

    async #resolve<T>({
        url,
        localId,
        email,
        data,
        signedOutPath,
    }: GetSessionOptions<T>): Promise<GetSessionResult<T>> {
        const authorizeCallbackParameters =
            this.#authorizeClient.parseCallbackUrl(url);

        const result: GetSessionResult<T> = authorizeCallbackParameters
            ? await this.#handleCallback({
                  authorizeCallbackParameters,
                  localId,
                  signedOutPath,
              })
            : await this.#restoreOrAuthorize({
                  localId,
                  email,
                  data,
                  signedOutPath,
              });
        if (result.type === "authenticated") {
            // Browsers such as Safari and Brave cap cookie lifetimes
            this.#accountSessionsCookie.extendLifetime();
        }
        return result;
    }
}
