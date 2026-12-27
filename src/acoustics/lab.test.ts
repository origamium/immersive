import { expect, it } from "vitest";
import { initialSetup, inputOf } from "./lab";

it("falls back to a microphone and a channel that exist", () => {
  const setup = { ...initialSetup, input: "ur12", channel: 2 },
    phone = { id: "phone", name: "iPhone", kind: "builtin", channels: 1 },
    ur12 = { id: "ur12", name: "UR12", kind: "usb", channels: 2 };
  const of = (...inputs: object[]) =>
    inputOf({
      setup,
      inputs: inputs as Parameters<typeof inputOf>[0]["inputs"],
    });
  expect(of(phone, ur12)).toEqual({ input: ur12, channel: 2 });
  // Unplugged.
  expect(of(phone)).toEqual({ input: phone, channel: 1 });
  expect(of()).toEqual({ input: undefined, channel: 1 });
});
