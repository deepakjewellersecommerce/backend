const { escapeRegex } = require("../utility/escape-regex");

describe("escapeRegex", () => {
  it("escapes every RegExp metacharacter so the text matches literally", () => {
    const input = ".*+?^${}()|[]\\";
    const re = new RegExp(escapeRegex(input));
    expect(re.test(input)).toBe(true);
    expect(re.test("x")).toBe(false);
  });

  it("does not let a dot match an arbitrary character", () => {
    const re = new RegExp(escapeRegex("a.c"), "i");
    expect(re.test("a.c")).toBe(true);
    expect(re.test("abc")).toBe(false);
  });

  it("coerces non-string input to text", () => {
    expect(escapeRegex(9000000001)).toBe("9000000001");
    expect(escapeRegex(["a.c", "b"])).toBe("a\\.c,b");
  });
});
