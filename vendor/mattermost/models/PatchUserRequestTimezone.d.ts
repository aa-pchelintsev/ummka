export interface PatchUserRequestTimezone {
    useAutomaticTimezone: PatchUserRequestTimezoneUseAutomaticTimezoneEnum;
    automaticTimezone: string;
    manualTimezone: string;
}
export declare const PatchUserRequestTimezoneUseAutomaticTimezoneEnum: {
    readonly True: 'true';
    readonly False: 'false';
};
export type PatchUserRequestTimezoneUseAutomaticTimezoneEnum = typeof PatchUserRequestTimezoneUseAutomaticTimezoneEnum[keyof typeof PatchUserRequestTimezoneUseAutomaticTimezoneEnum];
export declare function instanceOfPatchUserRequestTimezone(value: object): value is PatchUserRequestTimezone;
export declare function PatchUserRequestTimezoneFromJSON(json: any): PatchUserRequestTimezone;
export declare function PatchUserRequestTimezoneFromJSONTyped(json: any, ignoreDiscriminator: boolean): PatchUserRequestTimezone;
export declare function PatchUserRequestTimezoneToJSON(json: any): PatchUserRequestTimezone;
export declare function PatchUserRequestTimezoneToJSONTyped(value?: PatchUserRequestTimezone | null, ignoreDiscriminator?: boolean): any;
