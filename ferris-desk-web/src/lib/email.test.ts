import { describe, expect, it } from "vitest";

import { attachmentFileId, parseRecipients } from "./email";

describe("email dialog parsing", () => {
  it("accepts comma, semicolon and whitespace separated recipients", () => {
    expect(parseRecipients("ada@example.com, grace@example.com")).toEqual([
      "ada@example.com",
      "grace@example.com",
    ]);
    expect(parseRecipients(" ada@example.com;  grace@example.com \n")).toEqual([
      "ada@example.com",
      "grace@example.com",
    ]);
    expect(parseRecipients("  , ; ")).toEqual([]);
  });

  it("reads the file id out of the attachment URL the sidebar stores", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(attachmentFileId(`/api/files/${id}`)).toBe(id);
    expect(attachmentFileId(`/api/files/${id}?download=1`)).toBe(id);
    expect(attachmentFileId(id)).toBe(id);
  });
});
