import { PatchUserRequestTimezoneFromJSON, PatchUserRequestTimezoneToJSON, } from './PatchUserRequestTimezone.js';
export const PatchUserRequestLocaleEnum = {
    Ru: 'ru',
    En: 'en',
};
export function instanceOfPatchUserRequest(value) {
    return true;
}
export function PatchUserRequestFromJSON(json) {
    return PatchUserRequestFromJSONTyped(json, false);
}
export function PatchUserRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'firstName': json['first_name'] == null ? undefined : json['first_name'],
        'lastName': json['last_name'] == null ? undefined : json['last_name'],
        'nickname': json['nickname'] == null ? undefined : json['nickname'],
        'position': json['position'] == null ? undefined : json['position'],
        'locale': json['locale'] == null ? undefined : json['locale'],
        'timezone': json['timezone'] == null ? undefined : PatchUserRequestTimezoneFromJSON(json['timezone']),
        'notifyProps': json['notify_props'] == null ? undefined : json['notify_props'],
    };
}
export function PatchUserRequestToJSON(json) {
    return PatchUserRequestToJSONTyped(json, false);
}
export function PatchUserRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'first_name': value['firstName'],
        'last_name': value['lastName'],
        'nickname': value['nickname'],
        'position': value['position'],
        'locale': value['locale'],
        'timezone': PatchUserRequestTimezoneToJSON(value['timezone']),
        'notify_props': value['notifyProps'],
    };
}
