/**
 * The installed app on macOS takes no command line switches. Chromium has some that hand the app over to another program
 * (`--remote-debugging-port` drives its windows, `--renderer-cmd-prefix` starts a program under it), with the microphone
 * permission the user gave to this app. No fuse covers them (scripts/fuses.mjs). Nothing starts the installed app with a switch.
 * Not on Windows: there the microphone permission is one for all desktop programs, and Windows itself may add arguments.
 */
export function refusedSwitches(argv: string[], o: { platform: NodeJS.Platform; installed: boolean }): string[] {
  if (o.platform !== "darwin" || !o.installed) return [];
  return argv.slice(1).filter((a) => a.startsWith("-")); // Chromium takes "-x" for "--x"
}
