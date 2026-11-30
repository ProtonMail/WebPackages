import { decryptData } from "@protontech/crypto/subtle/aesGcm.ts";
import type { OfflineKey } from "../session/offline-key.ts";

export interface ForkPayload {
    keyPassword: string;
    /** In offline payloads, which account sends when asked, see `AuthorizeClientOptions.offlineKey` */
    offlineKey?: OfflineKey;
}

/** Decrypts a fork's payload, which only version 3 can */
export const decryptForkPayload = async (
    key: CryptoKey,
    data: string,
    payloadVersion: number,
): Promise<ForkPayload> => {
    if (payloadVersion !== 3) {
        throw new Error("Unsupported payload version");
    }
    const value = await decryptData(
        key,
        Uint8Array.fromBase64(data),
        new TextEncoder().encode("fork"),
    );
    const {
        type,
        keyPassword = "",
        offlineKeyPassword,
        offlineKeySalt,
    } = JSON.parse(new TextDecoder().decode(value)) as {
        type?: string;
        keyPassword?: string;
        offlineKeyPassword?: string;
        offlineKeySalt?: string;
    };
    if (type === "offline" && offlineKeyPassword && offlineKeySalt) {
        return {
            keyPassword,
            offlineKey: { key: offlineKeyPassword, salt: offlineKeySalt },
        };
    }
    return { keyPassword };
};
