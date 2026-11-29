import { computeSHA256 } from "@protontech/crypto/subtle/hash.ts";

/**
 * Creates a new fork secret and its SHA-256 for account: the fork challenge.
 * This client presents the secret when it pulls the fork, which lets it pull
 * the fork off account's site, e.g. on localhost or in a Tauri app. See
 * `AuthorizeClient.createAuthorizeUrl` for where the secret is kept.
 */
export const generateForkSecret = async () => {
    const forkSecret = crypto.getRandomValues(new Uint8Array(32)).toHex();
    // The API hashes the secret as it is sent, i.e. the hex string
    const forkChallenge = (
        await computeSHA256(new TextEncoder().encode(forkSecret))
    ).toHex();
    return { forkSecret, forkChallenge };
};
