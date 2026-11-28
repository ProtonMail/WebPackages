import { importClientKey } from "./client-key.ts";
import { decryptKeyPassword } from "./key-password-crypto.ts";
import { decryptOfflineKey, type OfflineKey } from "./offline-key.ts";
import type { SessionDbDto } from "./session-db.ts";
import type { Session } from "./session-persistence.ts";

export const toSession = (
    { data }: SessionDbDto,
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
    ...(offlineKey && { offlineKey }),
});

/** The session in `sessionDbDto`, decrypted with its client key */
export const decryptSession = async (
    sessionDbDto: SessionDbDto,
    clientKey: string,
): Promise<Session> => {
    const key = await importClientKey(clientKey);
    const keyPassword = await decryptKeyPassword(
        key,
        sessionDbDto.data.payload,
    );
    const offlineKey =
        sessionDbDto.data.offlineKey &&
        (await decryptOfflineKey(sessionDbDto.data.offlineKey, key));
    return toSession(sessionDbDto, keyPassword, clientKey, offlineKey);
};
