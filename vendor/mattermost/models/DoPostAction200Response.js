export function instanceOfDoPostAction200Response(value) {
    if (!('status' in value) || value['status'] === undefined)
        return false;
    if ((!('triggerId' in value) && !('trigger_id' in value)) || (value['triggerId'] === undefined && value['trigger_id'] === undefined))
        return false;
    return true;
}
export function DoPostAction200ResponseFromJSON(json) {
    return DoPostAction200ResponseFromJSONTyped(json, false);
}
export function DoPostAction200ResponseFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    if (typeof json['status'] !== 'string') {
        throw new TypeError('Invalid DoPostAction200Response field status');
    }
    if (typeof json['trigger_id'] !== 'string') {
        throw new TypeError('Invalid DoPostAction200Response field trigger_id');
    }
    if (json['goto_location'] !== undefined && typeof json['goto_location'] !== 'string') {
        throw new TypeError('Invalid DoPostAction200Response field goto_location');
    }
    return {
        'status': json['status'],
        'triggerId': json['trigger_id'],
        'gotoLocation': json['goto_location'] == null ? undefined : json['goto_location'],
    };
}
export function DoPostAction200ResponseToJSON(json) {
    return DoPostAction200ResponseToJSONTyped(json, false);
}
export function DoPostAction200ResponseToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'status': value['status'],
        'trigger_id': value['triggerId'],
        'goto_location': value['gotoLocation'],
    };
}
