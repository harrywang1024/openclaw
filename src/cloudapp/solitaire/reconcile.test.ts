import { describe, expect, it } from "vitest";
import { extractSeqLinesFromSnapshot, reconcileSeqLines } from "./reconcile.js";

describe("solitaire reconcile", () => {
  it("extracts seq lines from full snapshot text", () => {
    const snapshot = `【黑鱼片】-【2603L00001003】
⏰ 截单时间：03-21 04:00

🍎 黑鱼片-【P0000005】
📦 规格：1份(5包)($20.00)

👉 接龙[2603L00001003]开始：
1. 记得写好数量单位！
2. Harry 2
3.Scott 2
4.Belinda 4`;

    const lines = extractSeqLinesFromSnapshot(snapshot);
    expect(lines.map((line) => line.rawLine)).toEqual(["2. Harry 2", "3. Scott 2", "4. Belinda 4"]);
  });

  it("classifies added/changed/removed lines", () => {
    const previous = extractSeqLinesFromSnapshot(`2. Harry 1\n3. Scott 2\n4. Belinda 4`);
    const current = extractSeqLinesFromSnapshot(`2. Harry 2\n3. Scott 2\n5. Cindy 1`);
    const diff = reconcileSeqLines(previous, current);

    expect(diff.unchanged.map((line) => line.rawLine)).toEqual(["3. Scott 2"]);
    expect(diff.changed.map((line) => line.rawLine)).toEqual(["2. Harry 2"]);
    expect(diff.removed.map((line) => line.rawLine)).toEqual(["4. Belinda 4"]);
    expect(diff.added.map((line) => line.rawLine)).toEqual(["5. Cindy 1"]);
  });

  it("ignores system cutoff annotations when extracting seq lines", () => {
    const snapshot = `【中国水果大甩卖】-【2603L00001004】
👉 接龙[2603L00001004]开始：
2. Harry 香梨 2
11. will 102
（库存不足，锁定89，玉露香梨截单）
🛑 玉露香梨 库存不足，当前商品暂停继续接单；恢复后会优先补之前欠单。
12. dudu 20`;

    const lines = extractSeqLinesFromSnapshot(snapshot);
    expect(lines.map((line) => line.rawLine)).toEqual([
      "2. Harry 香梨 2",
      "11. will 102",
      "12. dudu 20",
    ]);
  });
});
