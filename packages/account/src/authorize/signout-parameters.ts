/** A session to sign out at account, which matches it by both */
export interface SignOutSession {
    localId: number;
    userId: string;
}

/** The `#sessions` hash, as account reads it: `[{ l, id }]` */
export const serializeSignOutSessions = (sessions: SignOutSession[]) => {
    return new TextEncoder()
        .encode(
            JSON.stringify(
                sessions.map(({ localId, userId }) => ({
                    l: localId,
                    id: userId,
                })),
            ),
        )
        .toBase64({ alphabet: "base64url", omitPadding: true });
};
