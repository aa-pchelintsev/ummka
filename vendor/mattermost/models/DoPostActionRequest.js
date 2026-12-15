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
    return {
        'selected_option': value['selectedOption'],
    };
}
