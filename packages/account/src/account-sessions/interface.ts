import type { SessionAccessTypeMask } from "../session/access-type.ts";

/** The access type is read from `auth/v4/sessions/local`, not from the cookie. */
export interface StoredSessionDto {
    localId: number;
}

export interface LocalSessionResponseDto {
    UID: string;
    Username?: string;
    DisplayName: string;
    LocalID: number;
    UserID: string;
    PrimaryEmail?: string;
    AccessType: SessionAccessTypeMask;
}

export interface LocalSessionsResponseDto {
    Sessions: LocalSessionResponseDto[];
}
