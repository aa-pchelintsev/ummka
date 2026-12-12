import type { PatchUserRequestTimezone } from './PatchUserRequestTimezone.js';
export interface PatchUserRequest {
    firstName?: string;
    lastName?: string;
    nickname?: string;
    position?: string;
    locale?: PatchUserRequestLocaleEnum;
    timezone?: PatchUserRequestTimezone;
    notifyProps?: {
        [key: string]: string;
    };
}
export declare const PatchUserRequestLocaleEnum: {
    readonly Ru: 'ru';
    readonly En: 'en';
};
export type PatchUserRequestLocaleEnum = typeof PatchUserRequestLocaleEnum[keyof typeof PatchUserRequestLocaleEnum];
export declare function instanceOfPatchUserRequest(value: object): value is PatchUserRequest;
export declare function PatchUserRequestFromJSON(json: any): PatchUserRequest;
export declare function PatchUserRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): PatchUserRequest;
export declare function PatchUserRequestToJSON(json: any): PatchUserRequest;
export declare function PatchUserRequestToJSONTyped(value?: PatchUserRequest | null, ignoreDiscriminator?: boolean): any;
