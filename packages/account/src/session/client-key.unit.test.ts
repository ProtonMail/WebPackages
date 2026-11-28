import { describe, it, expect } from "vitest";
import { generateClientKey, getClientKey } from "./client-key.ts";
import { decryptBlob, encryptBlob } from "./session-blob-crypto.ts";

describe("client key", () => {
    it("serializes a new 32 byte key as base64", async () => {
        const { serializedData } = await generateClientKey();

        expect(Uint8Array.fromBase64(serializedData)).toHaveLength(32);
    });

    it("generates a new key every time", async () => {
        const [first, second] = await Promise.all([
            generateClientKey(),
            generateClientKey(),
        ]);

        expect(first.serializedData).not.toBe(second.serializedData);
    });

    it("imports the serialized key as the same key, as the API returns it", async () => {
        const { serializedData, key } = await generateClientKey();
        const blob = await encryptBlob(key, "key-password");

        expect(
            await decryptBlob(await getClientKey(serializedData), blob),
        ).toBe("key-password");
    });
});
