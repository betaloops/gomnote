import { expect, it } from "vitest";
import { refusedSwitches } from "../../src/electron/main/launch-switches.js";

const mac = { platform: "darwin", installed: true } as const;

it("the installed app on macOS takes no switches, with one dash or two", () => {
  expect(refusedSwitches(["/A/App"], mac)).toEqual([]);
  expect(refusedSwitches(["/A/App", "--remote-debugging-port=1", "file", "-gpu-launcher=x"], mac)).toEqual([
    "--remote-debugging-port=1",
    "-gpu-launcher=x",
  ]);
});

it("run from source, or on Windows, it takes them", () => {
  const argv = ["/A/App", "--force-device-scale-factor=2"];
  expect(refusedSwitches(argv, { ...mac, installed: false })).toEqual([]);
  expect(refusedSwitches(argv, { ...mac, platform: "win32" })).toEqual([]);
});
