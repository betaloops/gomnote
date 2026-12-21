# 0011. Meeting detection: ask, never record on its own

**Context.** Recording starts with a manual button. Users often forget to press it.

**Decision.** The Swift helper `mic-watch` reads CoreAudio to see which process is capturing from the mic (no permission needed, doesn't open
the mic). A listed call app holds the mic ≥ 3 s → popup "Record / Dismiss"; it releases the mic → "Stop recording / Keep recording". A browser holding
the mic → read the tab URL (AppleScript, Automation permission) to recognize Google Meet / Zoom web. On by default, one switch.

**Consequences.**
- The popup only asks; after 10 s it picks the safe button. No Notification (unsigned apps get no buttons). No sound.
- No calendar. Teams web not supported yet (the URL doesn't reveal a meeting in progress). Firefox has no AppleScript tab access.
- Missing permission only loses the browser part; call apps are still detected.
