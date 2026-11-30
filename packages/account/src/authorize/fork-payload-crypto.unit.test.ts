import { describe, it, expect } from "vitest";
import {
    encryptData,
    generateKey,
    importKey,
} from "@protontech/crypto/subtle/aesGcm.ts";
import { decryptForkPayload } from "./fork-payload-crypto.ts";

/** A fork's payload as account encrypts it, with "fork" as associated data */
const encryptPayload = async (key: CryptoKey, payload: unknown) =>
    (
        await encryptData(
            key,
            new TextEncoder().encode(JSON.stringify(payload)),
            new TextEncoder().encode("fork"),
        )
    ).toBase64();

describe("decryptForkPayload", () => {
    it.each([
        [
            "an offline payload's key password and offline key",
            {
                type: "offline",
                keyPassword: "key-password",
                offlineKeyPassword: "offline-key",
                offlineKeySalt: "offline-key-salt",
            },
            {
                keyPassword: "key-password",
                offlineKey: { key: "offline-key", salt: "offline-key-salt" },
            },
        ],
        [
            "a default payload's key password",
            { type: "default", keyPassword: "key-password" },
            { keyPassword: "key-password" },
        ],
        [
            "only the key password of an offline payload without a salt",
            {
                type: "offline",
                keyPassword: "key-password",
                offlineKeyPassword: "offline-key",
            },
            { keyPassword: "key-password" },
        ],
    ])("returns %s", async (_, payload, expected) => {
        const key = await importKey(generateKey());

        expect(
            await decryptForkPayload(
                key,
                await encryptPayload(key, payload),
                3,
            ),
        ).toStrictEqual(expected);
    });

    it("returns an empty key password when the payload has none", async () => {
        const key = await importKey(generateKey());

        expect(
            await decryptForkPayload(
                key,
                await encryptPayload(key, { type: "default" }),
                3,
            ),
        ).toMatchObject({ keyPassword: "" });
    });

    it("rejects payload versions other than 3", async () => {
        const key = await importKey(generateKey());
        const data = await encryptPayload(key, { keyPassword: "key-password" });

        await expect(decryptForkPayload(key, data, 1)).rejects.toThrow(
            "Unsupported payload version",
        );
    });

    it("rejects a payload encrypted with another key", async () => {
        const data = await encryptPayload(await importKey(generateKey()), {
            keyPassword: "key-password",
        });

        await expect(
            decryptForkPayload(await importKey(generateKey()), data, 3),
        ).rejects.toThrow();
    });
});
