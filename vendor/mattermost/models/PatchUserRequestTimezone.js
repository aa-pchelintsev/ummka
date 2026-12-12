export const PatchUserRequestTimezoneUseAutomaticTimezoneEnum = {
    True: 'true',
    False: 'false',
};
export function instanceOfPatchUserRequestTimezone(value) {
    if (!('useAutomaticTimezone' in value) || value['useAutomaticTimezone'] === undefined)
        return false;
    if (!('automaticTimezone' in value) || value['automaticTimezone'] === undefined)
        return false;
    if (!('manualTimezone' in value) || value['manualTimezone'] === undefined)
        return false;
    return true;
}
export function PatchUserRequestTimezoneFromJSON(json) {
    return PatchUserRequestTimezoneFromJSONTyped(json, false);
}
export function PatchUserRequestTimezoneFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'useAutomaticTimezone': json['useAutomaticTimezone'],
        'automaticTimezone': json['automaticTimezone'],
        'manualTimezone': json['manualTimezone'],
    };
}
export function PatchUserRequestTimezoneToJSON(json) {
    return PatchUserRequestTimezoneToJSONTyped(json, false);
}
export function PatchUserRequestTimezoneToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'useAutomaticTimezone': value['useAutomaticTimezone'],
        'automaticTimezone': value['automaticTimezone'],
        'manualTimezone': value['manualTimezone'],
    };
}
