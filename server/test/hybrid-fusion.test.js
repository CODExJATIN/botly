import { expect, it } from "vitest";
import { fuse, lexicalText } from "../src/modules/hybrid/fusion.js";
const h = (id, hash = id) => ({ id, hash, score: 1 });
it("preserves identifier boundaries and normalizes document and query text consistently", () => {
  expect(lexicalText("Ｅ４０２, SKU-12A; v2.4.1")).toBe("e402 sku-12a v2.4.1");
  expect(lexicalText("CAFÉ e\u0301")).toBe("café é");
  expect(lexicalText("ERR-12A ERR-12AX")).toBe("err-12a err-12ax");
});
it("fuses reciprocal ranks with stable ties and ignores repeated hits", () => {
  expect(
    fuse([
      [h("b"), h("b"), h("a")],
      [h("a"), h("b")],
    ]).map((row) => row.id),
  ).toEqual(["a", "b"]);
  expect(fuse([[h("b"), h("b"), h("a")]])[1].score).toBe(1 / 62);
  expect(fuse([[], []])).toEqual([]);
  expect(
    fuse([Array.from({ length: 25 }, (_, i) => h(String(i)))]).length,
  ).toBe(15);
  expect(() => fuse([[h("a")], [h("a", "other")]])).toThrow();
});
