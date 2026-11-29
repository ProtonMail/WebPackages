import { importKey } from "@protontech/crypto/subtle/aesGcm.ts";
import type { ProtonFetch } from "@protontech/fetch/fetch.ts";
import { ServiceType } from "@protontech/fetch/policy.ts";
import { decryptForkPayload, type ForkPayload } from "./fork-payload-crypto.ts";
import {
    type SignOutSession,
    serializeSignOutSessions,
} from "./signout-parameters.ts";

export type { SignOutSession } from "./signout-parameters.ts";
import { getRootDomain } from "@protontech/web-utils/url.ts";
import { generateForkSecret } from "./fork-secret.ts";
import type { SessionAccessTypeMask } from "../session/access-type.ts";
import {
    type SessionSource,
    toSessionSource,
} from "../session/session-source.ts";
import type { SaveSessionParams } from "../session/session-persistence.ts";
import { revokeChildSession } from "../session/session-requests.ts";

export const AccountAuthorizeVersion = 2;

export const AccountAuthorizeType = {
    switch: "1",
    signup: "2",
    login: "3",
};

export const AccountAuthorizeQueryParameters = {
    App: "app",
    State: "state",
    Version: "v",
    LocalID: "u",
    ForkType: "t",
    PayloadVersion: "pv",
    Reason: "reason",
    RedirectUrl: "redirectUrl",
    Email: "email",
    ForkChallenge: "forkChallenge",
    PayloadType: "pt",
    SignOutType: "type",
    ClearDeviceRecovery: "clear-recovery",
    UnauthenticatedReturnUrl: "uru",
};

/** The only fork payload version {@link AuthorizeClient.pullFork} decrypts */
const forkPayloadVersion = 3;

export interface AuthorizeParametersOptions {
    app: `proton-${string}`;
    state?: string;
    forkType?: keyof typeof AccountAuthorizeType;
    reason?: "signout" | ResumeIntent["reason"];
    redirectUrl?: string;
    localId?: number;
    email?: string;
    /** Signed out at account */
    sessions?: SignOutSession[];
    /** Account revokes `sessions` too, as the app has only revoked its own */
    signOutAll?: boolean;
    /** Account deletes its device recovery data of `sessions`' users */
    clearDeviceRecovery?: boolean;
    /**
     * Binds the fork to a fork secret, see
     * {@link AuthorizeClient.createAuthorizeUrl}
     */
    forkChallenge?: string;
    /** Asks account for the offline key, see {@link AuthorizeClientOptions} */
    offlineKey?: boolean;
    /**
     * Where account sends the user, on the app, when no account is signed in
     * there
     */
    signedOutPath?: `/${string}`;
}

/** Why the app sends the user to account, which forks a session back to it */
export type AuthorizeIntent =
    /**
     * Signs in with an account signed in at account: the only one without
     * asking, otherwise the one the user picks there. Without one, the user
     * signs in.
     */
    | { type: "sign-in" }
    /** Lets the user pick an account, or sign in to another one */
    | { type: "switch" }
    /** Signs in to another account */
    | { type: "add-account" }
    /** Creates an account */
    | { type: "sign-up" }
    /**
     * Signs `sessions` out at account, then lets the user pick an account.
     * With `all`, account revokes them too, for every account, and with
     * `clearDeviceRecovery` it deletes its device recovery data of their
     * users.
     */
    | {
          type: "sign-out";
          sessions: SignOutSession[];
          all?: boolean;
          clearDeviceRecovery?: boolean;
      }
    /**
     * The API no longer accepts the session `localId`: account forks it again
     * if it still has it, otherwise the user signs in again, as `email` if
     * known
     */
    | { type: "reauthorize"; localId: number; email?: string };

/**
 * `session.get`'s own: resumes the session `localId` at account if it's still
 * there, otherwise lets account decide, picking the account with `email` if
 * it's signed in
 */
export interface ResumeIntent {
    type: "resume";
    localId?: number;
    reason?: "expired" | "not-found" | "corrupted";
    email?: string;
    /** See `GetSessionOptions.signedOutPath` */
    signedOutPath?: `/${string}`;
}

type IntentParameters = Omit<
    AuthorizeParametersOptions,
    "app" | "redirectUrl" | "state" | "forkChallenge" | "offlineKey"
>;

const getIntentParameters = (
    intent: AuthorizeIntent | ResumeIntent,
): IntentParameters => {
    switch (intent.type) {
        case "sign-in":
            return {};
        case "switch":
            return { forkType: "switch" };
        case "add-account":
            return { forkType: "login" };
        case "sign-up":
            return { forkType: "signup" };
        case "sign-out":
            return {
                forkType: "switch",
                reason: "signout",
                sessions: intent.sessions,
                signOutAll: intent.all,
                clearDeviceRecovery: intent.clearDeviceRecovery,
            };
        case "reauthorize":
            return {
                localId: intent.localId,
                reason: "expired",
                email: intent.email,
            };
        case "resume":
            return {
                localId: intent.localId,
                reason: intent.reason,
                email: intent.email,
                signedOutPath: intent.signedOutPath,
            };
    }
};

export class AuthorizeParameters {
    #options: AuthorizeParametersOptions;

    constructor(options: AuthorizeParametersOptions) {
        this.#options = options;
    }

    serialize() {
        const searchParams = new URLSearchParams();
        const options = this.#options;

        searchParams.append(AccountAuthorizeQueryParameters.App, options.app);

        if (options.state !== undefined) {
            searchParams.append(
                AccountAuthorizeQueryParameters.State,
                options.state,
            );
        }
        searchParams.append(
            AccountAuthorizeQueryParameters.Version,
            `${AccountAuthorizeVersion}`,
        );

        if (options.localId !== undefined) {
            searchParams.append(
                AccountAuthorizeQueryParameters.LocalID,
                `${options.localId}`,
            );
        }

        const forkType = (() => {
            if (options.forkType !== undefined) {
                return AccountAuthorizeType[options.forkType];
            }
        })();
        if (forkType !== undefined) {
            searchParams.append(
                AccountAuthorizeQueryParameters.ForkType,
                forkType,
            );
        }
        searchParams.append(
            AccountAuthorizeQueryParameters.PayloadVersion,
            `${forkPayloadVersion}`,
        );
        if (options.reason !== undefined) {
            searchParams.append(
                AccountAuthorizeQueryParameters.Reason,
                options.reason,
            );
        }
        if (options.redirectUrl) {
            searchParams.append(
                AccountAuthorizeQueryParameters.RedirectUrl,
                options.redirectUrl,
            );
        }
        if (options.email !== undefined) {
            searchParams.append(
                AccountAuthorizeQueryParameters.Email,
                options.email,
            );
        }
        if (options.forkChallenge !== undefined) {
            searchParams.append(
                AccountAuthorizeQueryParameters.ForkChallenge,
                options.forkChallenge,
            );
        }
        if (options.offlineKey) {
            searchParams.append(
                AccountAuthorizeQueryParameters.PayloadType,
                "offline",
            );
        }
        if (options.signOutAll) {
            searchParams.append(
                AccountAuthorizeQueryParameters.SignOutType,
                "all",
            );
        }
        if (options.clearDeviceRecovery) {
            searchParams.append(
                AccountAuthorizeQueryParameters.ClearDeviceRecovery,
                "true",
            );
        }
        if (options.signedOutPath !== undefined) {
            searchParams.append(
                AccountAuthorizeQueryParameters.UnauthenticatedReturnUrl,
                options.signedOutPath,
            );
        }
        const hashParams = new URLSearchParams();
        if (options.sessions !== undefined && options.sessions.length > 0) {
            hashParams.append(
                "sessions",
                serializeSignOutSessions(options.sessions),
            );
        }

        // Not `hashParams.size`, which Safari only has since 17
        const hash = hashParams.toString();
        return `?${searchParams.toString()}${hash ? `#${hash}` : ""}`;
    }
}

const generateStateKey = () =>
    crypto
        .getRandomValues(new Uint8Array(32))
        .toBase64({ alphabet: "base64url", omitPadding: true });

// Not `authorize-`, which held the bare data: those entries, from a sign-in
// that was in progress when the app was updated, are ignored instead of
// misread.
const getAuthorizeStateKey = (key: string) => `authorize-state-${key}`;

interface AuthorizeStateDto<T> {
    data: T | null;
    forkSecret?: string;
}

/**
 * What this tab keeps for a fork it requested, under the fork's state: the
 * app's data, and the fork secret if the fork is bound to one. Every fork
 * request writes a new one.
 *
 * It stays until the session is set up ({@link AuthorizeState.remove}), so
 * that after a transient error the fork can still be pulled on reload.
 */
export class AuthorizeState<T> {
    data: T | null;
    /**
     * Proves this tab requested the fork, see
     * {@link AuthorizeClient.createAuthorizeUrl}. Pass it to
     * {@link AuthorizeClient.pullFork}.
     */
    forkSecret: string | undefined;

    constructor(data: T | null, forkSecret?: string) {
        this.data = data;
        this.forkSecret = forkSecret;
    }

    /** Keeps this state in this tab, and returns its key: the fork's state. */
    write() {
        const key = generateStateKey();
        const dto: AuthorizeStateDto<T> = {
            data: this.data,
            forkSecret: this.forkSecret,
        };
        // The fork secret is stored in plain text on purpose, unlike
        // secure-session-storage.ts: sessionStorage may be written to disk for
        // session restore, but the secret is single-use and worthless once the
        // fork is pulled or has expired (10 minutes). The selector and payload
        // key it protects are in the callback URL, and so in the history,
        // anyway. States of forks that never come back to /login stay until
        // the tab is closed.
        sessionStorage.setItem(getAuthorizeStateKey(key), JSON.stringify(dto));
        return key;
    }

    static read<T>(key: string): AuthorizeState<T> {
        try {
            const json = sessionStorage.getItem(getAuthorizeStateKey(key));
            if (!json) {
                return new AuthorizeState<T>(null);
            }
            const dto = JSON.parse(json) as Partial<
                AuthorizeStateDto<T>
            > | null;
            return new AuthorizeState<T>(
                dto?.data ?? null,
                typeof dto?.forkSecret === "string"
                    ? dto.forkSecret
                    : undefined,
            );
        } catch {
            return new AuthorizeState<T>(null);
        }
    }

    /** Forgets the state kept under `key`, once it's no longer needed. */
    static remove(key: string) {
        try {
            sessionStorage.removeItem(getAuthorizeStateKey(key));
        } catch {
            // Nothing to forget without sessionStorage
        }
    }
}

export const AuthorizeCallbackQueryParameters = {
    State: "state",
    Base64Key: "sk",
    Persistent: "p",
    Trusted: "tr",
    Selector: "selector",
    PayloadVersion: "pv",
    Source: "source",
};

interface AuthorizeCallbackParametersDto {
    state: string;
    selector: string;
    key: Uint8Array<ArrayBuffer>;
    persistent: boolean;
    trusted: boolean;
    /** Only 3 can be decrypted */
    payloadVersion: number;
    source: SessionSource;
}

export class AuthorizeCallbackParameters {
    dto: AuthorizeCallbackParametersDto;

    constructor(dto: AuthorizeCallbackParametersDto) {
        this.dto = dto;
    }

    static parse(searchParams: URLSearchParams) {
        try {
            const selector =
                searchParams.get(AuthorizeCallbackQueryParameters.Selector) ??
                "";
            const state =
                searchParams.get(AuthorizeCallbackQueryParameters.State) ?? "";
            const base64StringKey =
                searchParams.get(AuthorizeCallbackQueryParameters.Base64Key) ??
                "";
            const persistent =
                searchParams.get(AuthorizeCallbackQueryParameters.Persistent) ??
                "";
            const trusted =
                searchParams.get(AuthorizeCallbackQueryParameters.Trusted) ??
                "";
            const payloadVersion =
                searchParams.get(
                    AuthorizeCallbackQueryParameters.PayloadVersion,
                ) ?? "";

            const key = base64StringKey.length
                ? Uint8Array.fromBase64(base64StringKey, {
                      alphabet: "base64url",
                  })
                : undefined;

            if (!selector || !key) {
                return null;
            }

            return new AuthorizeCallbackParameters({
                state,
                selector,
                key,
                persistent: persistent === "1",
                trusted: trusted === "1",
                payloadVersion: payloadVersion === "3" ? 3 : 1,
                source: toSessionSource(
                    Number(
                        searchParams.get(
                            AuthorizeCallbackQueryParameters.Source,
                        ),
                    ),
                ),
            });
        } catch {
            return null;
        }
    }
}

interface GetForkSelectorDto {
    Payload: string;
    LocalID: number;
    UID: string;
    AccessToken: string;
    RefreshToken: string;
    ExpiresIn: number;
    TokenType: string;
    UserID: string;
    Scopes: string[];
    AccessType: SessionAccessTypeMask;
}

/** The UID comes from `x-pm-uid` */
interface PostCookiesDto {
    ResponseType: "token";
    GrantType: "refresh_token";
    RefreshToken: string;
    Persistent: number;
}

export class AuthorizeError extends Error {
    /** The API's response status, 0 without a response */
    status: number;
    json: unknown;

    constructor(status: number, json: unknown, options?: ErrorOptions) {
        super("Something went wrong authorizing the user", options);
        this.name = "AuthorizeError";
        this.status = status;
        this.json = json;
    }
}

export class AuthorizeUnprocessableError extends AuthorizeError {}

/** A 4xx won't work on a retry: the user goes through account again */
const getAuthorizeError = (status: number, json: unknown) =>
    status >= 400 && status < 500
        ? new AuthorizeUnprocessableError(status, json)
        : new AuthorizeError(status, json);

/** For a request that got no response, e.g. offline */
const throwNoResponse = (cause: unknown): never => {
    throw new AuthorizeError(0, null, { cause });
};

/** A fork pulled by {@link AuthorizeClient.pullFork} */
export interface PulledFork {
    session: SaveSessionParams;
    accessToken: string;
    refreshToken: string;
}

export interface AuthorizeClientOptions {
    fetch: ProtonFetch["fetch"];
    /** The app account forks sessions to */
    app: `proton-${string}`;
    /** Where account is, e.g. `https://account.proton.me` */
    accountUrl: URL;
    /**
     * Where account sends the user back with the fork, if not the default:
     * to its path, or to `/login` if that's `/`. Off account's site, e.g. on
     * localhost or in a Tauri app, forks are bound to a fork secret.
     */
    redirectUrl?: URL;
    /**
     * Asks account for the offline key of sessions signed in with a password,
     * which it then adds to their forks, for `Session.offlineKey`
     */
    offlineKey?: boolean;
}

export class AuthorizeClient {
    #fetch: ProtonFetch["fetch"];
    #app: `proton-${string}`;
    #accountUrl: URL;
    #redirectUrl: URL | undefined;
    #bindsForks: boolean;
    #offlineKey: boolean;

    constructor({
        fetch,
        app,
        accountUrl,
        redirectUrl,
        offlineKey = false,
    }: AuthorizeClientOptions) {
        this.#fetch = fetch;
        this.#app = app;
        this.#accountUrl = accountUrl;
        this.#redirectUrl = redirectUrl;
        this.#offlineKey = offlineKey;
        // Off account's site, e.g. on localhost or in a Tauri app, the app may
        // need the fork secret to pull the fork. On account's site it doesn't.
        this.#bindsForks =
            redirectUrl !== undefined &&
            !(
                redirectUrl.protocol === "https:" &&
                getRootDomain(redirectUrl.hostname) ===
                    getRootDomain(accountUrl.hostname)
            );
    }

    parseCallbackUrl(url: URL) {
        // Where account sends the fork, see `getRedirectForkUrl` in the clients repo
        const callbackPath =
            this.#redirectUrl && this.#redirectUrl.pathname !== "/"
                ? this.#redirectUrl.pathname
                : "/login";
        if (url.pathname === callbackPath) {
            const hashParameters = new URLSearchParams(url.hash.slice(1));
            return AuthorizeCallbackParameters.parse(hashParameters);
        }
        return null;
    }

    #getAuthorizeUrl(
        parameters: IntentParameters &
            Pick<AuthorizeParametersOptions, "state" | "forkChallenge">,
    ) {
        const authorizeParameters = new AuthorizeParameters({
            ...parameters,
            app: this.#app,
            redirectUrl: this.#redirectUrl?.toString(),
            offlineKey: this.#offlineKey,
        });
        return new URL(
            `/authorize${authorizeParameters.serialize()}`,
            this.#accountUrl,
        );
    }

    /**
     * Requests a fork for this tab to pull: navigate to the URL in this tab.
     * `data` is kept in this tab, in a new {@link AuthorizeState} whose key is
     * the fork's state, and `session.get` returns it.
     *
     * When account sends the fork off its site, see `redirectUrl`, the fork is
     * bound to a new fork secret: account only gets its SHA-256, the secret is
     * kept with `data`, and `session.get` presents it when it pulls the fork.
     * If the secret can't be created, the fork is left unbound rather than
     * failing the sign-in. If nothing can be kept in this tab, the same goes
     * for `data`.
     */
    async createAuthorizeUrl<T>(
        intent: AuthorizeIntent | ResumeIntent,
        data: T | null = null,
    ): Promise<URL> {
        const fork = this.#bindsForks
            ? await generateForkSecret().catch(() => undefined)
            : undefined;
        let state: string;
        try {
            state = new AuthorizeState(data, fork?.forkSecret).write();
        } catch {
            return this.#getAuthorizeUrl(getIntentParameters(intent));
        }
        return this.#getAuthorizeUrl({
            ...getIntentParameters(intent),
            state,
            forkChallenge: fork?.forkChallenge,
        });
    }

    /**
     * Like {@link AuthorizeClient.createAuthorizeUrl}, for links that may be
     * opened in another tab, which wouldn't have the fork secret: the fork
     * isn't bound, and nothing is kept in this tab.
     */
    getAuthorizeLink(intent: AuthorizeIntent): URL {
        return this.#getAuthorizeUrl(getIntentParameters(intent));
    }

    /**
     * Pulls the fork, whose session can't be used until
     * {@link AuthorizeClient.setForkCookies}, or is dropped with
     * {@link AuthorizeClient.revokeFork}. `forkSecret` proves this client
     * requested the fork, when it's bound to one (see
     * {@link AuthorizeClient.createAuthorizeUrl}): pass
     * {@link AuthorizeState.forkSecret} of the callback's state, and
     * {@link AuthorizeState.remove} it once the session is saved.
     */
    async pullFork(
        authorizeCallbackParameters: AuthorizeCallbackParameters,
        forkSecret?: string,
    ): Promise<PulledFork> {
        const getForkResponse = await this.#fetch(
            new Request(
                `/auth/v4/sessions/forks/${authorizeCallbackParameters.dto.selector}`,
                {
                    method: "get",
                    headers: forkSecret
                        ? { "x-pm-fork-secret": forkSecret }
                        : undefined,
                },
            ),
            { policy: { service: ServiceType.Interactive } },
        ).catch(throwNoResponse);
        const getForkSelectorDto = (await getForkResponse
            .json()
            .catch(() => {})) as GetForkSelectorDto | undefined;
        if (
            getForkResponse.status !== 200 ||
            typeof getForkSelectorDto?.UID !== "string"
        ) {
            throw getAuthorizeError(getForkResponse.status, getForkSelectorDto);
        }

        let payloadResult: ForkPayload;
        try {
            payloadResult = await decryptForkPayload(
                await importKey(authorizeCallbackParameters.dto.key),
                getForkSelectorDto.Payload,
                authorizeCallbackParameters.dto.payloadVersion,
            );
        } catch {
            throw new AuthorizeUnprocessableError(
                getForkResponse.status,
                getForkSelectorDto,
            );
        }

        return {
            session: {
                localId: getForkSelectorDto.LocalID,
                userId: getForkSelectorDto.UserID,
                uid: getForkSelectorDto.UID,
                persistent: authorizeCallbackParameters.dto.persistent,
                trusted: authorizeCallbackParameters.dto.trusted,
                accessTypeMask: getForkSelectorDto.AccessType,
                source: authorizeCallbackParameters.dto.source,
                keyPassword: payloadResult.keyPassword,
                // Only for apps that asked for it, which then keep it
                ...(this.#offlineKey &&
                    payloadResult.offlineKey && {
                        offlineKey: payloadResult.offlineKey,
                    }),
            },
            accessToken: getForkSelectorDto.AccessToken,
            refreshToken: getForkSelectorDto.RefreshToken,
        };
    }

    /** Sets the auth cookies of the fork's session, so that it can be used */
    async setForkCookies({ session, accessToken, refreshToken }: PulledFork) {
        const cookiesData: PostCookiesDto = {
            ResponseType: "token",
            GrantType: "refresh_token",
            RefreshToken: refreshToken,
            Persistent: Number(session.persistent),
        };
        const postCookiesResponse = await this.#fetch(
            new Request(`/core/v4/auth/cookies`, {
                method: "POST",
                body: JSON.stringify(cookiesData),
                headers: {
                    "x-pm-uid": session.uid,
                    Authorization: `Bearer ${accessToken}`,
                    "content-type": "application/json",
                },
            }),
            { policy: { service: ServiceType.Interactive } },
        ).catch(throwNoResponse);
        if (postCookiesResponse.status !== 200) {
            throw getAuthorizeError(postCookiesResponse.status, {});
        }
    }

    /** Logs out the fork's session only, when it isn't needed after all */
    async revokeFork({ session, accessToken }: PulledFork) {
        await revokeChildSession(this.#fetch, session.uid, accessToken);
    }
}
