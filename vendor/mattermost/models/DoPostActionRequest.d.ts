export interface DoPostActionRequest {
    selectedOption?: string;
    cookie?: string;
}
export declare function instanceOfDoPostActionRequest(value: object): value is DoPostActionRequest;
export declare function DoPostActionRequestFromJSON(json: any): DoPostActionRequest;
export declare function DoPostActionRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): DoPostActionRequest;
export declare function DoPostActionRequestToJSON(json: any): DoPostActionRequest;
export declare function DoPostActionRequestToJSONTyped(value?: DoPostActionRequest | null, ignoreDiscriminator?: boolean): any;
