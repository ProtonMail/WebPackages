import { importClientKey } from "./client-key.ts";
import type { OfflineKey } from "./offline-key.ts";
import type { SessionDbDto, SessionStore } from "./session-store.ts";
import type { Session } from "./session-persistence.ts";

export const toSession = (
    { data, meta }: SessionDbDto,
    keyPassword: string,
    clientKey: string,
    offlineKey: OfflineKey | undefined,
): Session => ({
    localId: data.localId,
    uid: data.uid,
    userId: data.userId,
    persistent: data.persistent,
    trusted: data.trusted,
    accessTypeMask: data.accessTypeMask,
    source: data.source,
    keyPassword,
    clientKey,
    persistedAt: meta.persistedAt,
    ...(offlineKey && { offlineKey }),
});

/** The session `sessionStore` saved as `sessionDbDto`, decrypted with its client key */
export const decryptSession = async (
    sessionStore: SessionStore,
    sessionDbDto: SessionDbDto,
    clientKey: string,
): Promise<Session> => {
    const { keyPassword, offlineKey } = await sessionStore.decryptSecrets(
        await importClientKey(clientKey),
        sessionDbDto.data,
    );
    return toSession(sessionDbDto, keyPassword, clientKey, offlineKey);
};
