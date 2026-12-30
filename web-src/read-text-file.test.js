import { describe, expect, it } from "vitest";
import { readTextFile } from "./read-text-file.js";

const file = (...bytes) => new Blob([new Uint8Array(bytes)]);

describe("readTextFile", () => {
  it("keeps the accents of a Latin-1 PGN", async () => {
    expect(await readTextFile(file(...[..."Müller {Grünfeld: Weiß} Nuñez"].map((char) => char.charCodeAt(0)))))
      .toBe("Müller {Grünfeld: Weiß} Nuñez");
  });
  it("reads UTF-8, with or without its mark, as before", async () => {
    const bytes = new TextEncoder().encode("1. e4 {先控制中心} Müller");
    expect(await readTextFile(file(...bytes))).toBe("1. e4 {先控制中心} Müller");
    expect(await readTextFile(file(0xef, 0xbb, 0xbf, ...bytes))).toBe("1. e4 {先控制中心} Müller");
    expect(await readTextFile(file())).toBe("");
  });
  it("reads UTF-16 by its mark", async () => {
    expect(await readTextFile(file(0xff, 0xfe, 0x65, 0, 0x34, 0))).toBe("e4");
    expect(await readTextFile(file(0xfe, 0xff, 0, 0x65, 0, 0x34))).toBe("e4");
  });
});
