export function instanceOfDoPostActionRequest(value) {
    return true;
}
export function DoPostActionRequestFromJSON(json) {
    return DoPostActionRequestFromJSONTyped(json, false);
}
export function DoPostActionRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'selectedOption': json['selected_option'] == null ? undefined : json['selected_option'],
    };
}
export function DoPostActionRequestToJSON(json) {
    return DoPostActionRequestToJSONTyped(json, false);
}
export function DoPostActionRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    const fields = ['selectedOption',];
    if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) {
        throw new TypeError('Invalid DoPostActionRequest model');
    }
    value = { 'selectedOption': value['selectedOption'], };
    if (value['selectedOption'] !== undefined && (typeof value['selectedOption'] !== 'string' || value['selectedOption'].length < 1)) {
        throw new TypeError('Invalid DoPostActionRequest field selectedOption');
    }
    return {
        'selected_option': value['selectedOption'],
    };
}
