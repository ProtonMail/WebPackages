/**
 * How the user signed in to the session, mirroring `SessionSource` in the
 * clients repo
 */
export const SessionSource = {
    Proton: 0,
    Saml: 1,
    Oauth: 2,
    Msp: 3,
} as const;
export type SessionSource = (typeof SessionSource)[keyof typeof SessionSource];

/** `value` as a source, Proton if it isn't one, as the clients repo reads it */
export const toSessionSource = (value: unknown): SessionSource =>
    Object.values(SessionSource).find((source) => source === value) ??
    SessionSource.Proton;
