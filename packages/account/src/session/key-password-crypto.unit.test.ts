import { describe, it, expect } from "vitest";
import {
    decryptData,
    generateKey,
    importKey,
} from "@protontech/crypto/subtle/aesGcm.ts";
import {
    decryptKeyPassword,
    encryptKeyPassword,
} from "./key-password-crypto.ts";

describe("session blob crypto", () => {
    it("decrypts what it encrypts", async () => {
        const key = await importKey(generateKey());

        const blob = await encryptKeyPassword(key, "key-password");

        expect(blob).not.toEqual(new TextEncoder().encode("key-password"));
        expect(await decryptKeyPassword(key, blob)).toBe("key-password");
    });

    it("binds the blob to the session with associated data", async () => {
        const key = await importKey(generateKey());
        const blob = await encryptKeyPassword(key, "key-password");

        await expect(decryptData(key, blob)).rejects.toThrow();
        expect(
            new TextDecoder().decode(
                await decryptData(
                    key,
                    blob,
                    new TextEncoder().encode("session"),
                ),
            ),
        ).toBe("key-password");
    });

    it("can't decrypt with another key", async () => {
        const blob = await encryptKeyPassword(
            await importKey(generateKey()),
            "key-password",
        );

        await expect(
            decryptKeyPassword(await importKey(generateKey()), blob),
        ).rejects.toThrow();
    });
});
