import * as Schema from "effect/Schema";

export const AssistantMode = Schema.Literals(["watch", "guide", "control", "collaborate"]);
export type AssistantMode = typeof AssistantMode.Type;

const identifier = Schema.String.check(Schema.isMaxLength(200));
const coordinate = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }));
export const WindowStep = Schema.Struct({
  action: Schema.Literals([
    "done",
    "wait",
    "point",
    "click",
    "doubleClick",
    "scrollUp",
    "scrollDown",
    "type",
    "tab",
    "enter",
    "escape",
  ]),
  x: coordinate,
  y: coordinate,
  text: Schema.String.check(Schema.isMaxLength(160)),
  note: Schema.String.check(Schema.isMaxLength(500)),
});
export type WindowStep = typeof WindowStep.Type;

export const WindowAssistantRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("connect"),
    label: Schema.String.check(Schema.isMaxLength(2048)),
  }),
  Schema.Struct({ kind: Schema.Literals(["pause", "disconnect"]), session: identifier }),
  Schema.Struct({
    kind: Schema.Literal("analyze"),
    session: identifier,
    mode: AssistantMode,
    model: identifier,
    goal: Schema.String.check(Schema.isMaxLength(2000)),
    image: Schema.String.check(
      Schema.isMaxLength(3000000),
      Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/),
    ),
    width: Schema.Int,
    height: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("approve"),
    session: identifier,
    proposal: identifier,
    point: Schema.optionalKey(Schema.Struct({ x: coordinate, y: coordinate })),
  }),
]);
export type WindowAssistantRequest = typeof WindowAssistantRequest.Type;

export const WindowAssistantResponse = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ready"),
    session: Schema.String,
    models: Schema.Array(Schema.String),
    control: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("step"),
    step: WindowStep,
    proposal: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literals(["ok", "stopped", "offline", "invalid", "stale", "unavailable"]),
  }),
]);
export type WindowAssistantResponse = typeof WindowAssistantResponse.Type;
