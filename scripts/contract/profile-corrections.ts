import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/user.go#L83-L109
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/user.go#L97-L124
export function correctUserProfile(source: Fields): Fields {
  const fields = object(source.properties, "User properties");
  const missing = {
    position: { type: "string" },
    is_bot: { type: "boolean" },
    remote_id: { type: "string" },
    bot_description: { type: "string" },
  };
  if (
    source.type !== "object" ||
    object(fields.username, "User.username").type !== "string" ||
    object(fields.last_picture_update, "User.last_picture_update").format !==
      "int64" ||
    Object.keys(missing).some((name) => Object.hasOwn(fields, name))
  )
    throw Error("Review the User profile correction against the pinned source");
  return { ...source, properties: { ...fields, ...missing } };
}

// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/user.go#L383-L427
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/user.go#L562-L607
export function correctProfileImage(source: Fields): Fields {
  const responses = object(source.responses, "profile image responses");
  const success = object(responses["200"], "profile image success");
  if (
    source.operationId !== "GetProfileImage" ||
    success.description !== "User's profile image" ||
    Object.hasOwn(success, "content")
  )
    throw Error("Review the profile image response against the pinned source");
  return {
    ...source,
    responses: {
      ...responses,
      "200": {
        ...success,
        content: {
          "image/png": { schema: { type: "string", format: "binary" } },
        },
      },
    },
  };
}

// The server's User.Timezone is a string map in both releases.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/shared/timezones/timezones.go#L22-L30
// https://github.com/mattermost/mattermost/blob/v12.1.0/api/v4/source/definitions.yaml#L3182-L3195
export function correctProfileTimezone(source: Fields, newer: Fields): Fields {
  const fields = object(source.properties, "Timezone properties");
  const mode = object(
    fields.useAutomaticTimezone,
    "Timezone.useAutomaticTimezone",
  );
  const schemas = object(
    object(newer.components, "components").schemas,
    "schemas",
  );
  const corrected = {
    ...source,
    properties: {
      ...fields,
      useAutomaticTimezone: { ...mode, type: "string" },
    },
  };
  if (
    source.type !== "object" ||
    mode.type !== "boolean" ||
    object(fields.manualTimezone, "Timezone.manualTimezone").type !==
      "string" ||
    object(fields.automaticTimezone, "Timezone.automaticTimezone").type !==
      "string" ||
    !isDeepStrictEqual(corrected, schemas.Timezone)
  ) {
    throw Error("Review the Timezone correction against both pinned sources");
  }
  return corrected;
}

// Both successful branches emit this boolean. The older server does not implement the operation.
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/shared_channel.go#L319-L358
export function correctDmCapability(
  source: Fields,
  baseline: Fields,
  path: string,
) {
  const result = structuredClone(source);
  const success = object(
    object(result.responses, "DM capability responses")["200"],
    "DM capability success",
  );
  const schema = object(
    object(
      object(success.content, "DM capability content")["application/json"],
      "DM capability JSON",
    ).schema,
    "DM capability schema",
  );
  const properties = object(schema.properties, "DM capability properties");
  if (
    Object.hasOwn(baseline, path) ||
    result.operationId !== "CanUserDirectMessage" ||
    schema.type !== "object" ||
    Object.hasOwn(schema, "required") ||
    !isDeepStrictEqual(Object.keys(properties), ["can_dm"]) ||
    object(properties.can_dm, "can_dm").type !== "boolean"
  )
    throw Error("Review the pinned DM capability response");
  schema.required = ["can_dm"];
  return result;
}

const ownProfileFields = ["first_name", "last_name", "nickname", "position"];
const timezoneFields = [
  "useAutomaticTimezone",
  "automaticTimezone",
  "manualTimezone",
];

// User.Patch replaces the complete string map, including plugin-defined keys.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/user.go#L650-L652
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/user.go#L725-L727
// User.Patch also replaces the timezone map in both releases.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/user.go#L653-L659
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/user.go#L728-L734
// Both pinned handlers return HTTP 409 for attributes managed by a login provider.
// v12 also returns 409 for fields locked by policy.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/user.go#L1328-L1405
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/user.go#L1574-L1634
export function correctOwnProfilePatch(
  source: Fields,
  newer: Fields,
  path: string,
): Fields {
  const other = object(object(newer[path], path).put, "newer PatchUser");
  const responses = object(source.responses, "PatchUser responses");
  const requestBody = object(source.requestBody, "PatchUser request body");
  const json = object(
    object(requestBody.content, "PatchUser content")["application/json"],
    "PatchUser JSON",
  );
  const schema = object(json.schema, "PatchUser schema");
  const fields = object(schema.properties, "PatchUser fields");
  const parameters = source.parameters;
  if (
    source.operationId !== "PatchUser" ||
    !isDeepStrictEqual(source, other) ||
    Object.hasOwn(responses, "409") ||
    schema.type !== "object" ||
    !isDeepStrictEqual(fields.notify_props, {
      $ref: "#/components/schemas/UserNotifyProps",
    }) ||
    !ownProfileFields.every(
      (name) => object(fields[name], name).type === "string",
    ) ||
    object(fields.locale, "locale").type !== "string" ||
    !isDeepStrictEqual(fields.timezone, {
      $ref: "#/components/schemas/Timezone",
    }) ||
    !Array.isArray(parameters) ||
    parameters.length !== 1 ||
    object(parameters[0], "PatchUser parameter").name !== "user_id"
  )
    throw Error("Review PatchUser against both pinned sources");
  const owner = object(parameters[0], "PatchUser owner");
  return {
    ...source,
    parameters: [{ ...owner, schema: { type: "string", enum: ["me"] } }],
    requestBody: {
      ...requestBody,
      content: {
        "application/json": {
          ...json,
          schema: {
            ...schema,
            minProperties: 1,
            additionalProperties: false,
            properties: {
              ...Object.fromEntries(
                ownProfileFields.map((name) => [name, fields[name]]),
              ),
              locale: { type: "string", enum: ["ru", "en"] },
              timezone: {
                type: "object",
                additionalProperties: false,
                required: timezoneFields,
                properties: {
                  useAutomaticTimezone: {
                    type: "string",
                    enum: ["true", "false"],
                  },
                  automaticTimezone: { type: "string" },
                  manualTimezone: { type: "string" },
                },
              },
              notify_props: {
                type: "object",
                additionalProperties: { type: "string" },
              },
            },
          },
        },
      },
    },
    responses: {
      ...responses,
      "409": {
        description:
          "A login provider or profile policy manages a changed field",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/AppError" },
          },
        },
      },
    },
  };
}
