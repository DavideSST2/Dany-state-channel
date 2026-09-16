import { expect } from "chai";
import { toCsv } from "../../eval/csv";

/** Minimal RFC4180-ish parser, just enough to round-trip what toCsv produces. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        inQuotes = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  row.push(field);
  rows.push(row);
  return rows;
}

describe("eval/csv", () => {
  it("returns an empty string for no rows", () => {
    expect(toCsv([])).to.equal("");
  });

  it("writes a header row followed by one row per input, in insertion-order columns", () => {
    const csv = toCsv([
      { a: 1, b: "x" },
      { a: 2, b: "y" },
    ]);
    expect(csv).to.equal("a,b\n1,x\n2,y");
  });

  it("round-trips values containing commas, quotes, and newlines", () => {
    const rows = [
      { name: "plain" },
      { name: "has,comma" },
      { name: 'has"quote' },
      { name: "has\nnewline" },
      // an actual error message the eval suite produces, containing a comma
      { name: "round 3: every participant crashed simultaneously -- nobody remains to submit a view, open a dispute, or resolve it" },
    ];
    const csv = toCsv(rows);
    const parsed = parseCsv(csv);
    expect(parsed[0]).to.deep.equal(["name"]);
    for (let i = 0; i < rows.length; i++) {
      expect(parsed[i + 1][0]).to.equal(rows[i].name);
    }
  });

  it("leaves numeric and empty-string fields exactly as given", () => {
    const csv = toCsv([{ n: 42, err: "" }]);
    expect(csv).to.equal("n,err\n42,");
  });
});
