import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// Both pins omit the body and document only StatusOK. Published posts
// resolve the integration by ID. Personal replies require an action cookie.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/integration_action.go#L44-L47
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/integration_action.go#L126-L129
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/integration_action.go#L24-L75
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/integration_action.go#L446-L450
export function correctPostAction(operation: Fields, newer: Fields) {
  const id = "DoPostAction";
  // v12 additionally reports errors from the upstream integration.
  const allResponses = object(newer.responses, id);
  const {
    "429": limited,
    "502": failed,
    "503": unavailable,
    ...common
  } = allResponses;
  const responses = object(operation.responses, id);
  const success = object(responses["200"], id);
  const json = object(object(success.content, id)["application/json"], id);
  if (
    !limited ||
    !failed ||
    !unavailable ||
    !isDeepStrictEqual(operation, { ...newer, responses: common }) ||
    Object.hasOwn(operation, "requestBody") ||
    !isDeepStrictEqual(json.schema, {
      $ref: "#/components/schemas/StatusOK",
    })
  )
    throw new Error("Review the pinned DoPostAction contract");
  return {
    ...operation,
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            additionalProperties: false,
            "x-typescript-fetch-closed-string-body": true,
            properties: {
              selected_option: { type: "string", minLength: 1 },
              cookie: { type: "string", minLength: 1 },
            },
          },
        },
      },
    },
    responses: {
      ...allResponses,
      "200": {
        ...success,
        content: {
          "application/json": {
            schema: {
              type: "object",
              "x-typescript-fetch-check-string-fields": true,
              required: ["status", "trigger_id"],
              properties: {
                status: { type: "string" },
                trigger_id: { type: "string" },
                goto_location: { type: "string" },
              },
            },
          },
        },
      },
    },
  };
}
