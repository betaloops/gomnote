/**
 * A meeting holds its own terms: editing the library later does not change meetings that already have them.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { meetingTerms, MEETING_TERM_PRIORITY, orderTerms, type Glossary } from "../../src/domain/lang/glossary.js";
import { getMeeting } from "../../src/app/meetings.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { readSession, writeSession } from "../../src/adapters/storage/sessions.js";

const g: Glossary = {
  promptTemplate: "Cuộc họp về {terms}.",
  tags: [],
  terms: [
    { term: "KPI", tags: ["core"], priority: 60 },
    { term: "project", tags: ["du-an"], priority: 95 },
    { term: "go live", tags: ["du-an"], priority: 90 },
    { term: "team building", tags: ["ky-thuat", "du-an"], priority: 85 },
  ],
};

describe("meeting term lists", () => {
  it("orderTerms: dedupes ignoring case (first spelling wins), typed terms first, then by priority, stable", () => {
    expect(orderTerms(["KPI", " SkyTalk ", "project", "skytalk", "Nova  Mobile", ""], g)).toEqual([
      "SkyTalk",
      "Nova Mobile",
      "project",
      "KPI",
    ]);
    expect(MEETING_TERM_PRIORITY).toBeGreaterThan(90); // above terms added to groups in the app
  });

  it("meetingTerms: own terms as they are, else the 'core' terms", () => {
    expect(meetingTerms({ terms: ["x"] }, g)).toEqual(["x"]);
    expect(meetingTerms({ terms: [] }, g)).toEqual([]);
    expect(meetingTerms({}, g)).toEqual(["KPI"]);
  });
});

describe("meetings hold their terms", () => {
  let tmp: string;
  beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), "meeting-terms-"))));
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const meeting = (minute: number) => {
    const rec = RecordingSession.create(tmp, { terms: [], now: Date.UTC(2026, 11, 1, 9, minute), fsync: false });
    rec.stop(Date.UTC(2026, 11, 1, 9, minute, 1));
    return rec;
  };

  it("getMeeting shows the meeting's own terms", () => {
    const rec = meeting(0);
    writeSession(rec.dir, { ...readSession(rec.dir), terms: ["SkyTalk"] });
    expect(getMeeting(tmp, rec.id)!.terms).toEqual(["SkyTalk"]);
  });
});
