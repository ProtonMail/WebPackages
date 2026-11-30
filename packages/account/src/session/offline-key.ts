/**
 * The offline key: account's Argon2 of the user's password, which forks bring
 * to apps that ask for it, saved encrypted with the session's client key
 */
import { decryptData, encryptData } from "@protontech/crypto/subtle/aesGcm.ts";

/**
 * Account's Argon2 of the user's password. Only sessions signed in with a
 * password have one, and only for apps that ask account for it.
 */
export interface OfflineKey {
    /** Base64. An app can encrypt its offline data with it, as Pass does */
    key: string;
    /** Argon2's salt, base64 */
    salt: string;
}

/** The offline key, encrypted with the client key, for restores online */
export interface OfflineKeyDto {
    salt: string;
    key: Uint8Array<ArrayBuffer>;
}

const offlineKeyAdditionalData = new TextEncoder().encode("offline-key");

export const encryptOfflineKey = async (
    offlineKey: OfflineKey,
    clientKey: CryptoKey,
): Promise<OfflineKeyDto> => ({
    salt: offlineKey.salt,
    key: await encryptData(
        clientKey,
        Uint8Array.fromBase64(offlineKey.key),
        offlineKeyAdditionalData,
    ),
});

export const decryptOfflineKey = async (
    dto: OfflineKeyDto,
    clientKey: CryptoKey,
): Promise<OfflineKey> => ({
    key: (
        await decryptData(clientKey, dto.key, offlineKeyAdditionalData)
    ).toBase64(),
    salt: dto.salt,
});
