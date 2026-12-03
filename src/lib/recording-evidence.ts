export interface StepResult {
  step: number;
  passed: boolean | null;
  atSec?: number;
  note?: string;
}

export interface RecordingFacts {
  city?: string;
  device?: string;
  timeZone?: string;
}

export const MAX_STEP_NOTE_LENGTH = 160;

export function checklistSteps(checklist: string) {
  return checklist.split("\n").map((line) => line.trim()).filter(Boolean);
}
