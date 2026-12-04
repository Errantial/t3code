import { beforeEach, describe, expect, it } from "vite-plus/test";

import { selectedInstructionIds, useInstructionPickerStore } from "./instructionPickerStore";

describe("instruction picker store", () => {
  beforeEach(() => {
    useInstructionPickerStore.setState({ byDraft: {} });
  });

  it("keeps selections per draft and clears only that draft", () => {
    useInstructionPickerStore.getState().setSelected("draft-a", ["one", "two"]);
    useInstructionPickerStore.getState().setSelected("draft-b", ["three"]);
    expect(selectedInstructionIds("draft-a")).toEqual(["one", "two"]);
    expect(selectedInstructionIds("draft-b")).toEqual(["three"]);

    useInstructionPickerStore.getState().clear("draft-a");
    expect(selectedInstructionIds("draft-a")).toEqual([]);
    expect(selectedInstructionIds("draft-b")).toEqual(["three"]);
  });

  it("treats a missing draft as no selection", () => {
    expect(selectedInstructionIds(null)).toEqual([]);
    expect(selectedInstructionIds(undefined)).toEqual([]);
    expect(selectedInstructionIds("unknown")).toEqual([]);
  });
});
