/**
 * Sessions the clients repo saved as `ps-<localId>` in localStorage, and what
 * its own reader makes of them: `null` for no usable session, `"error"` for a
 * blob it can't decrypt.
 *
 * Generated with the clients repo at 6ca3f54ee28, from
 * packages/shared/lib/authentication/: v1 and v2 entries with
 * getEncryptedBlob, which wrote them, today's with getPersistedSessionData and
 * setPersistedSession, read with getPersistedSession(s) and
 * getDecryptedPersistedSessionBlob. Don't edit it by hand.
 */
export const clientKey = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=";

export const clientsSessions = [
    {
        description: "v1, 2020: sub-user flag only",
        storageKey: "ps-1",
        value: '{"UID":"uid-1","UserID":"user-1","blob":"U7Tx8CCDORBiaR87fhUAKhsDXANfMTk+Hd2jGxck16PQyLC3tcGizQqt9mP1T+9YV4hG2qq3zNJYpe/t8ptoDQ==","isSubUser":false}',
        expected: {
            legacySession: {
                localId: 1,
                uid: "uid-1",
                userId: "user-1",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 0,
                blob: "U7Tx8CCDORBiaR87fhUAKhsDXANfMTk+Hd2jGxck16PQyLC3tcGizQqt9mP1T+9YV4hG2qq3zNJYpe/t8ptoDQ==",
                payloadVersion: 1,
            },
            decrypted: {
                keyPassword: "key-password-1",
            },
        },
    },
    {
        description: "v1, 2022: a sub-user, not persistent, trusted",
        storageKey: "ps-2",
        value: '{"UID":"uid-2","UserID":"user-2","blob":"VqCWtK3IDI9otTnRqepjlXkQMYWXDHQB0Cko3+mN6Z2v8gEGF5pmy251FyR6mRS7iULNp79fbTApgzeQRqTA3g==","isSubUser":true,"persistent":false,"trusted":true}',
        expected: {
            legacySession: {
                localId: 2,
                uid: "uid-2",
                userId: "user-2",
                persistent: false,
                trusted: true,
                accessTypeMask: 1,
                source: 0,
                persistedAt: 0,
                blob: "VqCWtK3IDI9otTnRqepjlXkQMYWXDHQB0Cko3+mN6Z2v8gEGF5pmy251FyR6mRS7iULNp79fbTApgzeQRqTA3g==",
                payloadVersion: 1,
            },
            decrypted: {
                keyPassword: "key-password-2",
            },
        },
    },
    {
        description: "v2, 2024: isSelf, persistedAt",
        storageKey: "ps-3",
        value: '{"UID":"uid-3","UserID":"user-3","blob":"sMG250nO1rfUxbZBBVsqwmxdgOldz/jS/6DB4btaPreIdC9+26MZeTNbp5vRKPr5TUhoVlcwuKo45lnayAH7xw==","payloadVersion":2,"payloadType":"default","isSelf":true,"persistent":true,"trusted":false,"persistedAt":1723000000000}',
        expected: {
            legacySession: {
                localId: 3,
                uid: "uid-3",
                userId: "user-3",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 1723000000000,
                blob: "sMG250nO1rfUxbZBBVsqwmxdgOldz/jS/6DB4btaPreIdC9+26MZeTNbp5vRKPr5TUhoVlcwuKo45lnayAH7xw==",
                payloadVersion: 2,
            },
            decrypted: {
                keyPassword: "key-password-3",
            },
        },
    },
    {
        description: "v2, 2025: offline key, not self, SAML",
        storageKey: "ps-4",
        value: '{"UID":"uid-4","UserID":"user-4","blob":"o4PpRehVyY3ffpOqT20hcsdAgNQjaMFLcE5kUQE/hXM4o1Edks0erVhk8wCrGkZ4RS39miYxDv6MCl7ldSBahY495HukSBIv6ic0mS/+0+LQfG3XHzxCv69+JxzdxlzyJrls+cYqwuw=","payloadVersion":2,"payloadType":"offline","offlineKeySalt":"c2FsdA==","isSelf":false,"persistent":true,"trusted":false,"source":1,"persistedAt":1740000000000}',
        expected: {
            legacySession: {
                localId: 4,
                uid: "uid-4",
                userId: "user-4",
                persistent: true,
                trusted: false,
                accessTypeMask: 1,
                source: 1,
                persistedAt: 1740000000000,
                blob: "o4PpRehVyY3ffpOqT20hcsdAgNQjaMFLcE5kUQE/hXM4o1Edks0erVhk8wCrGkZ4RS39miYxDv6MCl7ldSBahY495HukSBIv6ic0mS/+0+LQfG3XHzxCv69+JxzdxlzyJrls+cYqwuw=",
                payloadVersion: 2,
                offlineKeySalt: "c2FsdA==",
            },
            decrypted: {
                keyPassword: "key-password-4",
                offlineKey: {
                    key: "b2ZmbGluZS1rZXk=",
                    salt: "c2FsdA==",
                },
            },
        },
    },
    {
        description: "v2, 2025-08: accessType 2",
        storageKey: "ps-5",
        value: '{"UID":"uid-5","UserID":"user-5","blob":"ZYpn6//qSDHgFAwWKn71sQJ4SyB/j1U97bBZmZ342+JahznRORNqH9rsuMHhbIbBvaqaDROS1Bc6DHN4J+Hn1Q==","payloadVersion":2,"payloadType":"default","accessType":2,"source":3,"persistedAt":1760000000000}',
        expected: {
            legacySession: {
                localId: 5,
                uid: "uid-5",
                userId: "user-5",
                persistent: true,
                trusted: false,
                accessTypeMask: 2,
                source: 3,
                persistedAt: 1760000000000,
                blob: "ZYpn6//qSDHgFAwWKn71sQJ4SyB/j1U97bBZmZ342+JahznRORNqH9rsuMHhbIbBvaqaDROS1Bc6DHN4J+Hn1Q==",
                payloadVersion: 2,
            },
            decrypted: {
                keyPassword: "key-password-5",
            },
        },
    },
    {
        description: "v2, 2025-08: accessType 3",
        storageKey: "ps-6",
        value: '{"UID":"uid-6","UserID":"user-6","blob":"/GqaRu5MGYRrmyUCiVXKBzf1d/xYXU5fprqkC5gYxaMXBhY8TWbCe68jCs+P372agdwIhRDWdUZ77KMlEQGYsg==","payloadVersion":2,"payloadType":"default","accessType":3,"source":0,"persistedAt":1760000000000}',
        expected: {
            legacySession: {
                localId: 6,
                uid: "uid-6",
                userId: "user-6",
                persistent: true,
                trusted: false,
                accessTypeMask: 4,
                source: 0,
                persistedAt: 1760000000000,
                blob: "/GqaRu5MGYRrmyUCiVXKBzf1d/xYXU5fprqkC5gYxaMXBhY8TWbCe68jCs+P372agdwIhRDWdUZ77KMlEQGYsg==",
                payloadVersion: 2,
            },
            decrypted: {
                keyPassword: "key-password-6",
            },
        },
    },
    {
        description: "v2, 2025-08: accessType 7",
        storageKey: "ps-7",
        value: '{"UID":"uid-7","UserID":"user-7","blob":"5dQC1Ul+iEZvdPOo95Tnzac/MgBRbOmoE02Tvr8iDfIXkMykpyjjC184mAn9d/gpYHqq1xWh/Y+yqSdptV8saA==","payloadVersion":2,"payloadType":"default","accessType":7,"source":0,"persistedAt":1760000000000}',
        expected: {
            legacySession: {
                localId: 7,
                uid: "uid-7",
                userId: "user-7",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 1760000000000,
                blob: "5dQC1Ul+iEZvdPOo95Tnzac/MgBRbOmoE02Tvr8iDfIXkMykpyjjC184mAn9d/gpYHqq1xWh/Y+yqSdptV8saA==",
                payloadVersion: 2,
            },
            decrypted: {
                keyPassword: "key-password-7",
            },
        },
    },
    {
        description:
            "v2: a key password with a byte above 0x7F, as a binary string",
        storageKey: "ps-8",
        value: '{"UID":"uid-8","UserID":"user-8","blob":"H+yiXiUwOD5BIGXgRnlseUimHLQu4y/EyN+qYOI8aEglpYoQ/f0I/nNjoWlRJQtfDqvqHgIJdGntWw==","payloadVersion":2}',
        expected: {
            legacySession: {
                localId: 8,
                uid: "uid-8",
                userId: "user-8",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 0,
                blob: "H+yiXiUwOD5BIGXgRnlseUimHLQu4y/EyN+qYOI8aEglpYoQ/f0I/nNjoWlRJQtfDqvqHgIJdGntWw==",
                payloadVersion: 2,
            },
            decrypted: {
                keyPassword: "pässword",
            },
        },
    },
    {
        description: "v2: an offline salt, but no offline key in the blob",
        storageKey: "ps-9",
        value: '{"UID":"uid-9","UserID":"user-9","blob":"2NsRixb8YSFG+FoRb1dfSQFQ3FPYG86GZNdfRcDoOm8H0ezJ7QQCZjqTvn/wTPePWjym6RuVvxR9yxn/5uEKMA==","payloadVersion":2,"payloadType":"offline","offlineKeySalt":"c2FsdA=="}',
        expected: {
            legacySession: {
                localId: 9,
                uid: "uid-9",
                userId: "user-9",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 0,
                blob: "2NsRixb8YSFG+FoRb1dfSQFQ3FPYG86GZNdfRcDoOm8H0ezJ7QQCZjqTvn/wTPePWjym6RuVvxR9yxn/5uEKMA==",
                payloadVersion: 2,
                offlineKeySalt: "c2FsdA==",
            },
            decrypted: {
                keyPassword: "key-password-9",
            },
        },
    },
    {
        description: "v2: accessTypeMask wins over isSubUser",
        storageKey: "ps-10",
        value: '{"UID":"uid-10","UserID":"user-10","blob":"+xZQqAc5wLBu6PsuM9NBa0WcHCwf8R2cjrKWd28DYQUfrr5fnN+hK16SyZ+6h9nJNZMhW/YzCjJNzpHUF03z9fI=","payloadVersion":2,"accessTypeMask":4,"isSubUser":true}',
        expected: {
            legacySession: {
                localId: 10,
                uid: "uid-10",
                userId: "user-10",
                persistent: true,
                trusted: false,
                accessTypeMask: 4,
                source: 0,
                persistedAt: 0,
                blob: "+xZQqAc5wLBu6PsuM9NBa0WcHCwf8R2cjrKWd28DYQUfrr5fnN+hK16SyZ+6h9nJNZMhW/YzCjJNzpHUF03z9fI=",
                payloadVersion: 2,
            },
            decrypted: {
                keyPassword: "key-password-10",
            },
        },
    },
    {
        description: "v3, today: as the clients repo writes it",
        storageKey: "ps-11",
        value: '{"UserID":"user-11","UID":"uid-11","accessTypeMask":0,"persistent":true,"trusted":false,"source":0,"payloadVersion":3,"payloadType":"default","blob":"HU7hlOKRsyK6enEw1po3+wEMxRsmoan0tQRp165Aj8zG8tAalVqKQD+o2NxK+/38/jff3/min6spZmWuoA==","persistedAt":1790000000000,"accessType":0}',
        expected: {
            legacySession: {
                localId: 11,
                uid: "uid-11",
                userId: "user-11",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 1790000000000,
                blob: "HU7hlOKRsyK6enEw1po3+wEMxRsmoan0tQRp165Aj8zG8tAalVqKQD+o2NxK+/38/jff3/min6spZmWuoA==",
                payloadVersion: 3,
            },
            decrypted: {
                keyPassword: "key-password-11",
            },
        },
    },
    {
        description: "v3, today: offline key, admin and delegated access, SAML",
        storageKey: "ps-12",
        value: '{"UserID":"user-12","UID":"uid-12","accessTypeMask":3,"persistent":false,"trusted":true,"source":1,"payloadVersion":3,"payloadType":"offline","offlineKeySalt":"c2FsdA==","blob":"hqAjR4k4tHyY4rZD/ZoQlMx0N/4Z4LN9XkE6BllGj0ZlV7OwL8IKm61/gOT31SdEHebrmoV/sj7PuVzgwZkgEjl5Rj47/ZLOCYKXqW9letM5lq8La3JPvY4s/u/xpX7qrNLUMvg=","persistedAt":1790000000000,"accessType":1}',
        expected: {
            legacySession: {
                localId: 12,
                uid: "uid-12",
                userId: "user-12",
                persistent: false,
                trusted: true,
                accessTypeMask: 3,
                source: 1,
                persistedAt: 1790000000000,
                blob: "hqAjR4k4tHyY4rZD/ZoQlMx0N/4Z4LN9XkE6BllGj0ZlV7OwL8IKm61/gOT31SdEHebrmoV/sj7PuVzgwZkgEjl5Rj47/ZLOCYKXqW9letM5lq8La3JPvY4s/u/xpX7qrNLUMvg=",
                payloadVersion: 3,
                offlineKeySalt: "c2FsdA==",
            },
            decrypted: {
                keyPassword: "key-password-12",
                offlineKey: {
                    key: "b2ZmbGluZS1rZXk=",
                    salt: "c2FsdA==",
                },
            },
        },
    },
    {
        description: "v3, today: a non-ASCII key password, as UTF-8",
        storageKey: "ps-13",
        value: '{"UserID":"user-13","UID":"uid-13","accessTypeMask":0,"persistent":true,"trusted":false,"source":0,"payloadVersion":3,"payloadType":"default","blob":"cBX1WgydyjooLYzKuO4c40ZjkW+JW8ones5YH2KE9Bgrrpmp8XmP+USlsmple8HG45FsDtGxq+Vcqn0Z","persistedAt":1790000000000,"accessType":0}',
        expected: {
            legacySession: {
                localId: 13,
                uid: "uid-13",
                userId: "user-13",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 1790000000000,
                blob: "cBX1WgydyjooLYzKuO4c40ZjkW+JW8ones5YH2KE9Bgrrpmp8XmP+USlsmple8HG45FsDtGxq+Vcqn0Z",
                payloadVersion: 3,
            },
            decrypted: {
                keyPassword: "pässwörd ✓",
            },
        },
    },
    {
        description: "v3: an offline key in the blob, but no salt",
        storageKey: "ps-14",
        value: '{"UID":"uid-14","UserID":"user-14","blob":"Xl55izX02kPgPkFQBRmZ260EXZyzQ454sg2/IT6J3f+Shzz4VdI087j88vyEUkX2wELbCskRHdJdHaj+mrEz1g9jPYH0c7BtJ8NiwD4x3K7zG2OTa215P+8340Wm2sUb41ybIcs=","payloadVersion":3}',
        expected: {
            legacySession: {
                localId: 14,
                uid: "uid-14",
                userId: "user-14",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 0,
                blob: "Xl55izX02kPgPkFQBRmZ260EXZyzQ454sg2/IT6J3f+Shzz4VdI087j88vyEUkX2wELbCskRHdJdHaj+mrEz1g9jPYH0c7BtJ8NiwD4x3K7zG2OTa215P+8340Wm2sUb41ybIcs=",
                payloadVersion: 3,
            },
            decrypted: {
                keyPassword: "key-password-14",
            },
        },
    },
    {
        description: "v3: no key password in the blob",
        storageKey: "ps-15",
        value: '{"UID":"uid-15","UserID":"user-15","blob":"faniJG1hpmONkjqUjnIMk5BJ1xQRaqVBkLxStYdW","payloadVersion":3}',
        expected: {
            legacySession: {
                localId: 15,
                uid: "uid-15",
                userId: "user-15",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 0,
                blob: "faniJG1hpmONkjqUjnIMk5BJ1xQRaqVBkLxStYdW",
                payloadVersion: 3,
            },
            decrypted: {
                keyPassword: "",
            },
        },
    },
    {
        description: "v2 by its payloadVersion, but encrypted as v3",
        storageKey: "ps-16",
        value: '{"UID":"uid-16","UserID":"user-16","blob":"H1bIl0YycUre4w7SmQiLs4r+Q78u+Jt/n6B1Zsib/X4vksBgj19R2TB1ZaRYIHpEeX35kWdryAdAaEbcpg==","payloadVersion":2}',
        expected: {
            legacySession: {
                localId: 16,
                uid: "uid-16",
                userId: "user-16",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 0,
                blob: "H1bIl0YycUre4w7SmQiLs4r+Q78u+Jt/n6B1Zsib/X4vksBgj19R2TB1ZaRYIHpEeX35kWdryAdAaEbcpg==",
                payloadVersion: 2,
            },
            decrypted: "error",
        },
    },
    {
        description: "a blob that isn't base64",
        storageKey: "ps-17",
        value: '{"UID":"uid-17","UserID":"user-17","blob":"!","payloadVersion":3}',
        expected: {
            legacySession: {
                localId: 17,
                uid: "uid-17",
                userId: "user-17",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                persistedAt: 0,
                blob: "!",
                payloadVersion: 3,
            },
            decrypted: "error",
        },
    },
    {
        description: "not JSON",
        storageKey: "ps-18",
        value: "{",
        expected: null,
    },
    {
        description: "JSON null",
        storageKey: "ps-19",
        value: "null",
        expected: null,
    },
    {
        description: "no UID",
        storageKey: "ps-20",
        value: '{"UserID":"user-20","blob":"vXdOP7TZBBZZ2lhUPBaU7WxwaWc0zWzTETdSn1qOa92INhvh+o9iZSHJVXh0vSTd","payloadVersion":3}',
        expected: null,
    },
    {
        description: "no UserID",
        storageKey: "ps-21",
        value: '{"UID":"uid-21","blob":"CfBBGjuYoMjfWnw96GkLP0x4aBVvykTXljXnu7piRJTYCQGQMEyejWV9ZQ93ps2t","payloadVersion":3}',
        expected: null,
    },
    {
        description: "no blob",
        storageKey: "ps-22",
        value: '{"UID":"uid-22","UserID":"user-22","payloadVersion":3}',
        expected: null,
    },
    {
        description: "a key that isn't a local id",
        storageKey: "ps-abc",
        value: '{"UID":"uid-23","UserID":"user-23","blob":"aB4Mtxl9koi5HEEJbDBWmrtZUGsNRjylZwH4LMqS67k/sHMTlcfNmiP+KrbGidWK"}',
        expected: null,
    },
    {
        description: "not a session",
        storageKey: "llid",
        value: "11",
        expected: null,
    },
] as const;

/** The local ids getPersistedSessions lists */
export const listedLocalIds = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 20, 21, 22,
];
