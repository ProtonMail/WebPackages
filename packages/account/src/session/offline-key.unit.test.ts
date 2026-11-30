import { describe, it, expect } from "vitest";
import { generateKey, importKey } from "@protontech/crypto/subtle/aesGcm.ts";
import { decryptOfflineKey, encryptOfflineKey } from "./offline-key.ts";

describe("encryptOfflineKey", () => {
    it("encrypts the offline key with the client key, which decrypts it", async () => {
        const clientKey = await importKey(generateKey());
        const offlineKey = { key: generateKey().toBase64(), salt: "salt" };

        const dto = await encryptOfflineKey(offlineKey, clientKey);

        expect(dto.salt).toBe("salt");
        expect(dto.key).not.toEqual(Uint8Array.fromBase64(offlineKey.key));
        expect(await decryptOfflineKey(dto, clientKey)).toEqual(offlineKey);
    });
});
