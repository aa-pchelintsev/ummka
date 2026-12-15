export interface DoPostAction200Response {
    status: string;
    triggerId: string;
    gotoLocation?: string;
}
export declare function instanceOfDoPostAction200Response(value: object): value is DoPostAction200Response;
export declare function DoPostAction200ResponseFromJSON(json: any): DoPostAction200Response;
export declare function DoPostAction200ResponseFromJSONTyped(json: any, ignoreDiscriminator: boolean): DoPostAction200Response;
export declare function DoPostAction200ResponseToJSON(json: any): DoPostAction200Response;
export declare function DoPostAction200ResponseToJSONTyped(value?: DoPostAction200Response | null, ignoreDiscriminator?: boolean): any;
