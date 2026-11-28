import { decryptData } from "@protontech/crypto/subtle/aesGcm.ts";

export interface PayloadResult {
    keyPassword: string;
}

/** Decrypts a fork's payload, which only version 3 can */
export const decryptPayload = async (
    key: CryptoKey,
    data: string,
    payloadVersion: number,
): Promise<PayloadResult> => {
    if (payloadVersion !== 3) {
        throw new Error("Unsupported payload version");
    }
    const value = await decryptData(
        key,
        Uint8Array.fromBase64(data),
        new TextEncoder().encode("fork"),
    );
    // Offline payloads also carry an offline key, which nothing uses
    const payload = JSON.parse(new TextDecoder().decode(value)) as {
        keyPassword?: string;
    };
    return { keyPassword: payload.keyPassword ?? "" };
};
